import { prepareContextTokens } from './context-tokens.js';
import { AppDatabase } from './db.js';
import { retrySqliteBusy } from './sqlite-contention.js';
import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import { createApp } from "./app.js";
import { REMOTE_TRANSFER_TIMEOUT_MS } from "./remote-transfer.js";
import { loadProductionConfig } from "./config.js";

// Configuration must fail closed before createApp creates directories, opens
// SQLite, performs migrations, or starts any background refresh.
const startupConfig = loadProductionConfig();
prepareContextTokens();
const initializedDatabase = await retrySqliteBusy(() => new AppDatabase(startupConfig.dataRoot, { username: startupConfig.username, passwordHash: startupConfig.passwordHash, displayName: "Codex" }), { label: "database_startup", maxMs: 60_000, attempts: 10 });
const { app, db, config, dotLive, remoteWorkers, nodeTransfers, runner, resumableUploads, personalMemory, beginShutdown, waitForBackgroundTasks } = (() => {
  try { return createApp(startupConfig, initializedDatabase); }
  catch (error) { initializedDatabase.close(); throw error; }
})();
fs.mkdirSync(path.join(config.dataRoot, "logs"), { recursive: true });
const logger = pino(pino.destination({ dest: path.join(config.dataRoot, "logs", "app.log"), sync: false }));

const finalizationRecovery = await runner.recoverJobFinalizations();
if (finalizationRecovery.resumed || finalizationRecovery.rolledBack || finalizationRecovery.published || finalizationRecovery.orphaned || finalizationRecovery.errors.length) {
  logger[finalizationRecovery.errors.length ? "warn" : "info"](finalizationRecovery, "Job finalization startup recovery finished");
}
const uploadRecovery = await resumableUploads.recover();
if (uploadRecovery.finalized || uploadRecovery.reconciled || uploadRecovery.cancelled) {
  logger.info(uploadRecovery, "Resumable upload startup recovery finished");
}
const remoteJobRecovery = runner.recoverRemoteJobs();
void remoteJobRecovery.catch((error) => logger.error({ error }, "Remote job startup recovery failed"));

const server = app.listen(config.port, config.host, () => {
  logger.info({ host: config.host, port: config.port, basePath: config.basePath }, "Codex Web started");
  void cleanupTerminalRuntimes();
});
// The default five-minute request deadline is too short for large uploads.
server.requestTimeout = REMOTE_TRANSFER_TIMEOUT_MS;
dotLive.attach(server);
remoteWorkers.attach(server);
nodeTransfers.attach(server);

// Child attempts do not own runtime cleanup. Retryable Jobs remain protected
// by their queued state; terminal leftovers (including root-owned files) are retried.
let runtimeCleanupBusy = false;
async function cleanupTerminalRuntimes(): Promise<void> {
  if (runtimeCleanupBusy) return;
  runtimeCleanupBusy = true;
  try {
    const result = await runner.cleanupTerminalJobRuntimes();
    if (result.removed || result.failed.length) logger.info(result, "Terminal Job runtime cleanup");
  } catch (error) { logger.error({ error }, "Terminal Job runtime cleanup failed"); }
  finally { runtimeCleanupBusy = false; }
}
const runtimeCleanupTimer = setInterval(() => void cleanupTerminalRuntimes(), 5 * 60_000);
runtimeCleanupTimer.unref();

const SHUTDOWN_DRAIN_TIMEOUT_MS = 29 * 60_000;
let stopping = false;
let publicationRecovery: Promise<void> | undefined;
const publicationRecoveryTimer = setInterval(() => {
  if (stopping || publicationRecovery) return;
  // The journal is a persistence queue only; never re-run a failed model turn.
  try { runner.recoverDurableCallbacks(); } catch { logger.warn("Durable progress recovery deferred"); }
  publicationRecovery = runner.recoverJobFinalizations({ committedOnly: true }).then(report => {
    if (report.published || report.errors.length) logger[report.errors.length ? "warn" : "info"](report, "Committed Job publication recovery");
  }).catch(error => logger.error({ error }, "Committed Job publication recovery failed"))
    .finally(() => { publicationRecovery = undefined; });
}, 30_000);
publicationRecoveryTimer.unref();

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  clearInterval(runtimeCleanupTimer);
  clearInterval(publicationRecoveryTimer);
  beginShutdown();
  logger.info({ signal }, "Codex Web stopping");
  const deadline = Date.now() + SHUTDOWN_DRAIN_TIMEOUT_MS;
  while ((db.listRunningJobSummaries().length > 0 || runner.activeJobCount > 0) && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
  }
  const remainingJobs = db.listRunningJobSummaries().length;
  if (remainingJobs > 0 || runner.activeJobCount > 0) {
    logger.error({ remainingJobs, activeExecutions: runner.activeJobCount }, "Shutdown drain timed out");
    process.exit(1);
  }
  await personalMemory.waitForIdle();
  await waitForBackgroundTasks();
  await publicationRecovery;
  logger.info("Running jobs drained; closing network services");
  await dotLive.close();
  remoteWorkers.close();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  server.closeAllConnections();
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
