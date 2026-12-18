import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RESULT_LIFETIME_MS, type ResultControl, type ResultOffer, type ResultProgress } from "../remote-worker/src/result-wire.js";
import type { AppConfig } from "./config.js";
import type { AppDatabase, JobFinalizationPayload } from "./db.js";
import { isHostRootUser } from "./host-root-user.js";
import { prepareJobFinalization, cleanupFinalizationDirectory, rollbackUncommittedFinalization } from "./job-finalization.js";
import { cleanupOwnedStagingDirectory, ownedStagingDirectory, sweepOwnedStagingDirectories } from "./owned-staging.js";
import { remoteExecutorId, type RemoteArtifact } from "./remote-worker-protocol.js";
import { RemoteTransferError } from "./remote-transfer.js";
import type { RemoteUploadReservation } from "./remote-worker-gateway.js";
import { retrySqliteWrite } from "./sqlite-job-events.js";

type DeliveryState = "waiting" | "uncertain" | "sending" | "retrying" | "offline" | "paused" | "requested" | "blocked" | "missing" | "verifying" | "cancelled" | "expired";
type Delivery = {
  job_id: string; worker_id: string; delivery_id: string; message_id: string; state: DeliveryState;
  generation: number; total: number; received: number; attempt: number; retry_at: number; expires_at: number;
  diagnostic: string | null;
};
type Slot = {
  slot: number; file_id: string | null; name: string; size: number; mime_type: string; sha256: string; received: number;
};
type Hooks = {
  send: (workerId: string, command: ResultControl) => boolean;
  late: (workerId: string, offer: ResultOffer, messageId: string) => void;
  changed: (jobId: string, event?: "delivery" | "done", messageId?: string) => void;
  track: (task: Promise<void>) => void;
};
const COLUMNS = "job_id,worker_id,delivery_id,message_id,state,generation,total,received,attempt,retry_at,expires_at,diagnostic";

function preview(content: string): string {
  const body = content.replace(/^\uFEFF?\s*/, "").replace(/^\s*(?:\[[^\]\r\n]{1,12}\]\(#pp-status-(?:success|pending|failure)\)[ \t]*){1,8}/, "");
  return "[处理中](#pp-status-pending) " + (body === "任务已完成。" ? "执行已结束，正在等待文件交付。" : body);
}

function status(progress: ResultProgress): DeliveryState {
  return progress.state === "ready" ? "sending" : progress.state;
}

function receipt(slot: Slot): RemoteArtifact {
  return { id: slot.file_id!, name: slot.name, mimeType: slot.mime_type, size: slot.size, sha256: slot.sha256 };
}

/**
 * Only a completed, server-owned execution can register a manifest. From that
 * point on no delivery method has an execution/steering callback. The SQLite
 * ledger is authoritative, the HTTP grants live only in memory, and staging
 * paths use server IDs. A disconnect costs at most the unacknowledged file.
 */
export class RemoteResults {
  private readonly grants = new Map<string, { token: string; credentialId: string; expiresAt: number }>();
  private readonly uploads = new Map<string, RemoteUploadReservation>();
  private readonly verifying = new Set<string>();
  private readonly sql;
  constructor(private readonly db: AppDatabase, private readonly config: AppConfig, private readonly hooks: Hooks) {
    this.sql = db.sqlite;
    this.sql.exec("UPDATE remote_result_deliveries SET state='offline' WHERE state IN ('sending','retrying')");
    sweepOwnedStagingDirectories(config.dataRoot, "remote-result-staging", id =>
      Boolean(this.sql.prepare("SELECT 1 FROM remote_result_deliveries WHERE job_id=? AND payload IS NOT NULL").get(id)));
    for (const entry of this.sql.prepare("SELECT " + COLUMNS + " FROM remote_result_deliveries WHERE payload IS NOT NULL").all() as Delivery[]) {
      // A request may have died before rename. No request is active at startup.
      const dir = this.dir(entry.job_id);
      try {
        if (fs.lstatSync(dir).isDirectory()) for (const name of fs.readdirSync(dir)) {
          if (/^[0-9a-f-]{36}\.part$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
        }
      } catch { /* A lost staging directory is reconciled against the ledger below. */ }
      this.recheck(entry);
    }
  }
  private dir(id: string): string { return ownedStagingDirectory(this.config.dataRoot, "remote-result-staging", id); }
  private get(id: string): Delivery | undefined {
    return this.sql.prepare("SELECT " + COLUMNS + " FROM remote_result_deliveries WHERE job_id=?").get(id) as Delivery | undefined;
  }
  private slots(id: string): Slot[] {
    return this.sql.prepare("SELECT * FROM remote_result_slots WHERE job_id=? ORDER BY slot").all(id) as Slot[];
  }
  private recheck(row: Delivery): void {
    if (!row.received || this.uploads.has(row.job_id) || this.verifying.has(row.job_id)) return;
    const dir = this.dir(row.job_id);
    const missing = this.slots(row.job_id).filter(slot => {
      if (!slot.file_id || !slot.received) return false;
      try {
        const stat = fs.lstatSync(path.join(dir, slot.file_id));
        return !stat.isFile() || stat.size !== slot.size;
      } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
    });
    if (!missing.length) return;
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      const reset = this.sql.prepare("UPDATE remote_result_slots SET received=0 WHERE job_id=? AND slot=? AND received=1");
      for (const slot of missing) reset.run(row.job_id, slot.slot);
      row.received -= missing.length;
      if (row.state === "verifying") row.state = "offline";
      this.sql.prepare("UPDATE remote_result_deliveries SET received=?,state=? WHERE job_id=?").run(row.received, row.state, row.job_id);
      this.sql.exec("COMMIT");
    } catch (error) { this.sql.exec("ROLLBACK"); throw error; }
  }

  private credential(workerId: string): string | undefined {
    return this.sql.prepare(`SELECT credential_id FROM remote_worker_credentials WHERE worker_id=? AND state='active'
      AND (expires_at IS NULL OR expires_at>?)`).get(workerId, new Date().toISOString())?.credential_id as string | undefined;
  }

  private authorized(row: Delivery): boolean {
    return Boolean(this.sql.prepare(`SELECT 1 FROM jobs j JOIN conversations c ON c.id=j.conversation_id
      JOIN projects p ON p.id=c.project_id AND p.user_id=c.user_id JOIN remote_workers w ON w.id=?
      JOIN users u ON u.id=c.user_id
      JOIN remote_result_deliveries d ON d.job_id=j.id AND d.user_id=c.user_id AND d.project_id=p.id
      WHERE j.id=? AND j.status='delivering' AND c.deleted_at IS NULL AND c.deletion_state='active'
      AND p.executor_id=? AND w.status<>'disabled' AND u.status='active'
      AND EXISTS(SELECT 1 FROM remote_worker_credentials k WHERE k.worker_id=w.id AND k.state='active'
        AND (k.expires_at IS NULL OR k.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))`).get(row.worker_id, row.job_id, remoteExecutorId(row.worker_id)));
  }

  // A disconnected execution is not a successful execution. Keep its original
  // ownership fence and server-issued nonce until an authenticated receipt arrives.
  waitForReceipt(workerId: string, jobId: string, deliveryId: string): boolean {
    const job = this.db.getJob(jobId);
    if (job?.status !== "running") return false;
    const message = { id: crypto.randomUUID(), conversation_id: job.conversation_id, role: "assistant" as const,
      created_at: new Date().toISOString(), content: "[待验证](#pp-status-pending) 远端节点断开，正在等待原执行回执。不会自动重新执行。" };
    this.stage(workerId, jobId, deliveryId, { message, files: [] }, []);
    return true;
  }

  register(workerId: string, offer: ResultOffer, payload: JobFinalizationPayload, selected: Array<string | null>): void {
    if (!offer.manifest || selected.length !== offer.manifest.files.length) throw new Error("Invalid result manifest");
    this.stage(workerId, offer.jobId, offer.deliveryId, payload, selected, offer);
    this.offer(workerId, offer);
  }

  private stage(workerId: string, jobId: string, deliveryId: string, payload: JobFinalizationPayload, selected: Array<string | null>, offer?: ResultOffer): void {
    const message = payload.message;
    const initial = offer ? status(offer.progress) : "waiting";
    const diagnostic = offer?.progress.diagnostic ? JSON.stringify(offer.progress.diagnostic) : null;
    const content = offer ? preview(message.content) : message.content;
    const previous = this.get(jobId);
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      if (previous) {
        if (!offer || !this.canReceiveLate(previous) || previous.delivery_id !== deliveryId || previous.worker_id !== workerId
          || previous.message_id !== message.id) throw new Error("Remote receipt is no longer current");
        this.sql.prepare("UPDATE messages SET content=? WHERE id=? AND conversation_id=? AND role='assistant'")
          .run(content, message.id, message.conversation_id);
        this.sql.prepare("UPDATE remote_result_deliveries SET state=?,total=?,diagnostic=?,payload=? WHERE job_id=?")
          .run(initial, payload.files.length, diagnostic, JSON.stringify(payload), jobId);
      } else {
        const changed = this.sql.prepare(`UPDATE jobs SET status='delivering',updated_at=?
          WHERE id=? AND conversation_id=? AND status='running' AND finalization_state='staging'
          AND EXISTS (SELECT 1 FROM conversations c JOIN projects p ON p.id=c.project_id AND p.user_id=c.user_id
            WHERE c.id=jobs.conversation_id AND c.deleted_at IS NULL AND p.executor_id=?)`)
          .run(message.created_at, jobId, message.conversation_id, remoteExecutorId(workerId));
        if (!changed.changes) throw new Error("Remote job ownership changed");
        this.sql.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES(?,?,'assistant',?,?)")
          .run(message.id, message.conversation_id, content, message.created_at);
        this.sql.prepare(`INSERT INTO remote_result_deliveries(job_id,worker_id,delivery_id,message_id,state,total,diagnostic,payload,expires_at,user_id,project_id)
          SELECT ?,?,?,?,?,?,?,?,?,user_id,project_id FROM conversations WHERE id=?`)
          .run(jobId, workerId, deliveryId, message.id, initial, payload.files.length, diagnostic, JSON.stringify(payload), Date.now() + RESULT_LIFETIME_MS, message.conversation_id);
        this.sql.prepare(`UPDATE conversations SET status='idle',has_unread_result=1,
          latest_reply_status='pending',latest_reply_message_id=?,latest_reply_created_at=?,
          unread_anchor_message_id=COALESCE(unread_anchor_message_id,?),updated_at=? WHERE id=?`)
          .run(message.id, message.created_at, message.id, message.created_at, message.conversation_id);
      }
      const slot = this.sql.prepare(`INSERT INTO remote_result_slots(job_id,slot,file_id,name,mime_type,size,sha256,received)
        VALUES(?,?,?,?,?,?,?,?)`);
      for (const [index, file] of offer?.manifest?.files.entries() ?? []) {
        slot.run(jobId, index, selected[index], file.name, file.mimeType, file.size, file.sha256, selected[index] ? 0 : 1);
      }
      this.sql.exec("COMMIT");
    } catch (error) { this.sql.exec("ROLLBACK"); throw error; }
    if (previous) this.db.workflows.settled(jobId);
    this.hooks.changed(jobId, "delivery", message.id);
  }

  private canReceiveLate(row: Delivery): boolean {
    if (row.state !== "waiting" || row.expires_at <= Date.now() || !this.authorized(row)) return false;
    return Boolean(this.sql.prepare(`SELECT 1 FROM jobs j JOIN workflow_runs r ON r.job_id=j.id AND r.settled=0
      JOIN workflows w ON w.id=r.workflow_id AND w.epoch=r.epoch AND w.state IN ('active','closing')
      WHERE j.id=? AND j.finalization_state='staging' AND j.finalization_payload IS NULL
      AND NOT EXISTS(SELECT 1 FROM jobs newer WHERE newer.conversation_id=j.conversation_id AND newer.queue_seq>j.queue_seq)
      AND NOT EXISTS(SELECT 1 FROM workflow_entities e WHERE e.kind='unsettled' AND e.entity_id=j.id)`).get(row.job_id));
  }

  private uncertain(row: Delivery): void {
    this.db.workflows.executionUncertain(row.job_id, "未收到原远端执行的有效回执，需核验节点上的执行状态");
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      this.sql.prepare("UPDATE remote_result_deliveries SET state='uncertain',payload=NULL WHERE job_id=? AND state='waiting'").run(row.job_id);
      this.sql.prepare("UPDATE jobs SET status='interrupted',error=?,finalization_state='published' WHERE id=? AND status='delivering'")
        .run("原远端执行状态待核验，未自动重试。", row.job_id);
      this.sql.prepare("UPDATE messages SET content=? WHERE id=?")
        .run("[待验证](#pp-status-pending) 无法安全确认原执行结果，请核验执行电脑。本次不会自动发布或重新执行。", row.message_id);
      this.sql.exec("COMMIT");
    } catch (error) { this.sql.exec("ROLLBACK"); throw error; }
    this.hooks.changed(row.job_id);
  }

  recordTextReceipt(workerId: string, jobId: string, deliveryId: string): void {
    // A text-only reply uses the normal fast finalization path. Remember only
    // the original nonce so a lost release can be replayed without trusting a
    // subsequent offer's claim that it belongs to the completed execution.
    this.sql.prepare(`INSERT OR IGNORE INTO remote_result_receipts(job_id,worker_id,delivery_id,expires_at)
      SELECT id,?,?,? FROM jobs WHERE id=? AND status IN ('completed','cancelled')`)
      .run(workerId, deliveryId, Date.now() + RESULT_LIFETIME_MS, jobId);
  }

  // Return false only for an initial offer, which must go through the running
  // gateway lease. Duplicate offers cannot amend any manifest field.
  offer(workerId: string, offer: ResultOffer): boolean {
    const { jobId, deliveryId, progress } = offer;
    const row = this.get(jobId);
    if (!row) {
      const previous = this.sql.prepare("SELECT worker_id,delivery_id FROM remote_result_receipts WHERE job_id=?").get(jobId);
      if (!previous) return false;
      if (previous.worker_id === workerId && previous.delivery_id === deliveryId)
        this.hooks.send(workerId, { type: "result_release", jobId, deliveryId });
      return true;
    }
    if (row.worker_id !== workerId || row.delivery_id !== deliveryId) return true;
    if (row.state === "uncertain") return true;
    if (row.state === "waiting") {
      if (!this.canReceiveLate(row) || progress.state === "missing" && !offer.manifest) this.uncertain(row);
      else if (offer.manifest) this.hooks.late(workerId, offer, row.message_id);
      return true;
    }
    if (row.state === "expired" || row.state === "cancelled") { this.release(row); return true; }
    if (!this.authorized(row)) return true;
    if (row.expires_at <= Date.now()) { this.stop(jobId, "expired"); return true; }
    if (row.state === "offline") this.recheck(row);
    if (row.state === "verifying" || this.verifying.has(jobId)) { this.finish(row); return true; }
    if (row.received === row.total && !["missing", "blocked", "paused"].includes(row.state)) { this.finish(row); return true; }
    if (progress.generation > row.generation || (progress.generation < row.generation && row.state !== "requested")) return true;
    if (progress.state === "missing") { this.setState(row, "missing", progress); return true; }
    if (row.state === "missing" || row.state === "blocked") return true;
    if (progress.generation === row.generation) {
      if (row.state === "paused" || progress.attempt < row.attempt) return true;
      const state = status(progress);
      this.setState(row, state, progress);
      if (state === "blocked" || state === "paused" || state === "missing" || progress.retryAt > Date.now()) return true;
    } else if (row.state !== "requested") return true;
    if (this.uploads.has(jobId)) return true;
    const current = this.grants.get(jobId);
    const credentialId = this.credential(workerId);
    if (!credentialId) return true;
    const grant = current && current.credentialId === credentialId && current.expiresAt > Date.now() ? current
      : { token: crypto.randomBytes(32).toString("base64url"), credentialId, expiresAt: Date.now() + 2 * 60 * 60_000 };
    this.grants.set(jobId, grant);
    const confirmed = this.slots(jobId).filter(s => s.received).map(s => s.slot);
    if (!this.hooks.send(workerId, { type: "result_grant", jobId, deliveryId, token: grant.token, confirmed, generation: row.generation })) {
      if (row.state !== "requested") this.setState(row, "offline");
    }
    return true;
  }

  private setState(row: Delivery, state: DeliveryState, progress?: ResultProgress): void {
    const attempt = progress?.attempt ?? row.attempt;
    const retryAt = progress?.retryAt ?? row.retry_at;
    const diagnostic = progress?.diagnostic ? JSON.stringify(progress.diagnostic) : row.diagnostic;
    if (row.state === state && row.attempt === attempt && row.retry_at === retryAt && row.diagnostic === diagnostic) return;
    this.sql.prepare("UPDATE remote_result_deliveries SET state=?,attempt=?,retry_at=?,diagnostic=? WHERE job_id=?")
      .run(state, attempt, retryAt, diagnostic, row.job_id);
    if (diagnostic && diagnostic !== row.diagnostic) {
      console.info(JSON.stringify({ event: "remote_result_transfer", jobId: row.job_id, generation: row.generation, attempt, ...JSON.parse(diagnostic) }));
    }
    this.hooks.changed(row.job_id);
  }

  busy(workerId: string): boolean {
    return Boolean(this.sql.prepare("SELECT 1 FROM remote_result_deliveries WHERE worker_id=? AND state IN ('sending','verifying') LIMIT 1").get(workerId));
  }

  revoke(workerId: string): void {
    const rows = this.sql.prepare("SELECT job_id FROM remote_result_deliveries WHERE worker_id=? AND payload IS NOT NULL").all(workerId);
    for (const row of rows) {
      this.grants.delete(String(row.job_id)); this.uploads.delete(String(row.job_id));
    }
    this.disconnected(workerId);
  }

  disconnected(workerId: string): void {
    const rows = this.sql.prepare("SELECT " + COLUMNS + " FROM remote_result_deliveries WHERE worker_id=? AND state IN ('sending','retrying')").all(workerId) as Delivery[];
    for (const row of rows) this.setState(row, "offline");
  }

  connected(workerId: string, announced?: ReadonlySet<string>): void {
    const rows = this.sql.prepare("SELECT " + COLUMNS + " FROM remote_result_deliveries WHERE worker_id=? AND payload IS NOT NULL").all(workerId) as Delivery[];
    for (const row of rows) {
      if (!announced?.has(row.delivery_id) && this.authorized(row))
        this.hooks.send(workerId, { type: "result_request", jobId: row.job_id, deliveryId: row.delivery_id });
    }
  }

  private manualRetry(row: Delivery): boolean {
    if (row.state === "paused" || row.state === "offline") return true;
    if (row.state !== "blocked" || !row.diagnostic || row.received >= row.total) return false;
    const { stage, code } = JSON.parse(row.diagnostic);
    // The operator can repair a quota or credential and then explicitly
    // request a fresh grant. An incomplete snapshot can never be published.
    return stage !== "snapshot" && ["CAPACITY", "HTTP_401", "HTTP_403", "HTTP_404", "HTTP_409", "HTTP_413", "HTTP_507"].includes(code);
  }

  retry(jobId: string, expectedGeneration?: number): boolean {
    const row = this.get(jobId);
    if (!row || !this.authorized(row) || row.expires_at <= Date.now() || ["waiting", "uncertain", "missing", "expired", "cancelled"].includes(row.state)
      || row.state === "blocked" && !this.manualRetry(row)) return false;
    if ((expectedGeneration !== undefined && expectedGeneration !== row.generation)
      || !this.manualRetry(row) || this.uploads.has(jobId)) return true;
    this.recheck(row);
    if (row.received === row.total) { this.finish(row); return true; }
    if (!this.sql.prepare(`UPDATE remote_result_deliveries SET state='requested',generation=generation+1,attempt=0,retry_at=0
      WHERE job_id=? AND state IN ('paused','offline','blocked') AND generation=?`).run(jobId, row.generation).changes) return true;
    this.grants.delete(jobId);
    this.hooks.send(row.worker_id, { type: "result_request", jobId, deliveryId: row.delivery_id });
    this.hooks.changed(jobId);
    return true;
  }

  stop(jobId: string, state: "cancelled" | "expired" = "cancelled", expectedGeneration?: number): boolean {
    const row = this.get(jobId);
    if (!row || ["waiting", "uncertain"].includes(row.state) || this.verifying.has(jobId)
      || expectedGeneration !== undefined && expectedGeneration !== row.generation) return false;
    if (["cancelled", "expired"].includes(row.state)) return true;
    const now = new Date().toISOString();
    const job = this.db.getJob(jobId);
    const pending = job?.status === "delivering" && job.finalization_payload
      ? JSON.parse(job.finalization_payload) as JobFinalizationPayload : undefined;
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      this.sql.prepare("UPDATE remote_result_deliveries SET state=?,payload=NULL WHERE job_id=?").run(state, jobId);
      this.sql.prepare("DELETE FROM remote_result_slots WHERE job_id=?").run(jobId);
      this.sql.prepare(`UPDATE jobs SET status=?,updated_at=?,finalization_state='published',finalization_payload=NULL
        WHERE id=? AND status='delivering'`).run(state === "expired" ? "interrupted" : "cancelled", now, jobId);
      const pendingPrefix = "[处理中](#pp-status-pending)";
      this.sql.prepare("UPDATE messages SET content=? || substr(content,length(?)+1) WHERE id=? AND substr(content,1,length(?))=?")
        .run("[部分完成](#pp-status-pending)", pendingPrefix, row.message_id, pendingPrefix, pendingPrefix);
      this.sql.exec("COMMIT");
    } catch (error) { this.sql.exec("ROLLBACK"); throw error; }
    if (pending?.message.id === row.message_id && pending.files.every(file => !this.db.getFile(file.id)))
      this.hooks.track(rollbackUncommittedFinalization(this.config.dataRoot, jobId, pending));
    this.db.workflows.settled(jobId);
    this.release(row);
    this.hooks.changed(jobId, "done", row.message_id);
    return true;
  }

  authorize(jobId: string, token: string): boolean {
    const grant = this.grants.get(jobId);
    if (!grant || grant.expiresAt <= Date.now() || !token) return false;
    const a = Buffer.from(grant.token), b = Buffer.from(token);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const row = this.get(jobId);
    return Boolean(row && row.expires_at > Date.now() && this.authorized(row) && this.credential(row.worker_id) === grant.credentialId
      && ["sending", "retrying", "requested", "offline"].includes(row.state));
  }

  begin(jobId: string, token: string, index: string | undefined, name: string, mimeType: string, size: number): RemoteUploadReservation | RemoteArtifact | undefined {
    if (!this.authorize(jobId, token) || !index || !/^(0|[1-9][0-9]{0,2})$/.test(index)) return undefined;
    const slot = this.sql.prepare("SELECT * FROM remote_result_slots WHERE job_id=? AND slot=?").get(jobId, Number(index)) as Slot | undefined;
    if (!slot?.file_id || slot.name !== name || slot.mime_type !== mimeType || slot.size !== size) throw new RemoteTransferError("文件与已保存的回传清单不一致。", 422, "REMOTE_FILE_MISMATCH");
    if (slot.received) return receipt(slot);
    if (this.uploads.has(jobId)) throw new RemoteTransferError("原文件仍在接收。", 429, "REMOTE_UPLOAD_CONCURRENCY_LIMIT");
    const conversation = this.db.getConversation(this.db.getJob(jobId)!.conversation_id)!;
    if (!isHostRootUser(conversation.user_id)) {
      const expected = this.slots(jobId).reduce((n, s) => n + (s.file_id ? s.size : 0), 0);
      if (this.db.sumStoredFileBytesForUser(conversation.user_id) + this.db.sumActiveResumableBytesForUser(conversation.user_id) + expected > this.config.maxStoredBytesPerUser)
        throw new RemoteTransferError("结果文件超过账号存储配额。", 413, "STORAGE_QUOTA_EXCEEDED");
    }
    const dir = this.dir(jobId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(path.dirname(dir)).isDirectory())
      throw new RemoteTransferError("回传暂存目录不可用。", 409, "REMOTE_TRANSFER_STALE");
    const upload: RemoteUploadReservation = {
      kind: "result", ownerId: jobId, id: slot.file_id, name, mimeType, expectedSize: size,
      temporaryPath: path.join(dir, crypto.randomUUID() + ".part"), finalPath: path.join(dir, slot.file_id),
    };
    const row = this.get(jobId)!;
    if (row.state !== "sending") this.setState(row, "sending");
    this.uploads.set(jobId, upload);
    return upload;
  }

  async complete(upload: RemoteUploadReservation, size: number, sha256: string): Promise<RemoteArtifact | undefined> {
    const id = upload.ownerId;
    const row = this.get(id);
    const grant = this.grants.get(id);
    if (!row || row.expires_at <= Date.now() || !grant || !this.authorized(row) || this.uploads.get(id) !== upload
      || this.credential(row.worker_id) !== grant.credentialId) return undefined;
    const slot = this.sql.prepare("SELECT * FROM remote_result_slots WHERE job_id=? AND file_id=?").get(id, upload.id) as Slot | undefined;
    if (!slot || slot.received || size !== slot.size || sha256 !== slot.sha256) throw new RemoteTransferError("回传文件校验未通过。", 422, "REMOTE_FILE_MISMATCH");
    await fs.promises.rename(upload.temporaryPath, upload.finalPath);
    if (this.uploads.get(id) !== upload || !this.authorized(row) || this.credential(row.worker_id) !== grant.credentialId
      || this.grants.get(id) !== grant || row.expires_at <= Date.now()) return undefined;
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      this.sql.prepare("UPDATE remote_result_slots SET received=1 WHERE job_id=? AND slot=?").run(id, slot.slot);
      this.sql.prepare("UPDATE remote_result_deliveries SET received=received+1,state='sending',retry_at=0 WHERE job_id=?").run(id);
      this.sql.exec("COMMIT");
    } catch (error) { this.sql.exec("ROLLBACK"); throw error; }
    this.uploads.delete(id);
    grant.expiresAt = Date.now() + 2 * 60 * 60_000;
    this.hooks.changed(id);
    if (row.received + 1 === row.total) this.finish(row);
    return receipt(slot);
  }

  abort(upload: RemoteUploadReservation): void {
    if (this.uploads.get(upload.ownerId) === upload) this.uploads.delete(upload.ownerId);
  }

  sweep(): void {
    const now = Date.now();
    if (this.sql.prepare("SELECT 1 FROM remote_result_receipts WHERE expires_at<=? LIMIT 1").get(now))
      this.sql.prepare("DELETE FROM remote_result_receipts WHERE expires_at<=?").run(now);
    for (const [jobId, grant] of this.grants) if (grant.expiresAt <= Date.now()) this.grants.delete(jobId);
    const rows = this.sql.prepare("SELECT " + COLUMNS + " FROM remote_result_deliveries WHERE payload IS NOT NULL AND (expires_at<=? OR received=total)").all(Date.now()) as Delivery[];
    for (const row of rows) {
      if (row.state === "waiting") { if (row.expires_at <= Date.now()) this.uncertain(row); continue; }
      if (row.expires_at <= Date.now()) this.stop(row.job_id, "expired");
      else if (row.received === row.total && !["paused", "blocked", "missing"].includes(row.state)) this.finish(row);
    }
  }

  private finish(row: Delivery): void {
    if (this.verifying.has(row.job_id) || !this.authorized(row)) return;
    this.verifying.add(row.job_id);
    this.hooks.track(this.commit(row).finally(() => this.verifying.delete(row.job_id)));
  }

  private async commit(row: Delivery): Promise<void> {
    const id = row.job_id;
    try {
      const record = this.sql.prepare("SELECT payload FROM remote_result_deliveries WHERE job_id=? AND received=total").get(id);
      if (!record?.payload) return;
      const payload = JSON.parse(String(record.payload)) as JobFinalizationPayload;
      const sources = payload.files.map(file => ({ row: file, sourcePath: path.join(this.dir(id), file.id), expectedSha256: file.sha256 ?? undefined }));
      this.setState(row, "verifying");
      if (this.db.getJob(id)?.finalization_state !== "files_ready") {
        await retrySqliteWrite(this.sql, () => this.db.stageJobFinalization(id, payload));
      }
      const ready = { ...payload, ...await prepareJobFinalization(this.config.dataRoot, id, payload.message, sources) };
      await retrySqliteWrite(this.sql, () => {
        if (!this.authorized(row) || row.expires_at <= Date.now()) throw new Error("Remote result ownership changed");
        this.db.markJobFilesReady(id, ready);
        this.db.finalizeJob(id, payload.message.conversation_id, ready, this.config.maxStoredBytesPerUser);
      });
      this.db.workflows.settled(id);
      this.hooks.changed(id, "done", payload.message.id);
      this.db.publishJobFinalization(id);
      this.release(row);
      await cleanupFinalizationDirectory(this.config.dataRoot, id);
    } catch (error) {
      if (this.db.getJob(id)?.status === "completed") { this.release(row); return; }
      this.setState(row, "paused", { state: "paused", generation: row.generation, attempt: row.attempt, retryAt: 0,
        diagnostic: { stage: "response", code: "FINALIZATION_FAILED", bytes: 0, elapsedMs: 0, requestId: crypto.randomUUID() } });
      console.warn(JSON.stringify({ event: "remote_result_finalization_failed", jobId: id, kind: error instanceof Error ? error.name : "unknown" }));
    }
  }

  private release(row: Delivery): void {
    this.grants.delete(row.job_id);
    this.uploads.delete(row.job_id);
    this.hooks.send(row.worker_id, { type: "result_release", jobId: row.job_id, deliveryId: row.delivery_id });
    try { cleanupOwnedStagingDirectory(this.config.dataRoot, "remote-result-staging", row.job_id); }
    catch { /* The owned staging sweep retries only this Job's leftovers. */ }
  }

  view(messageId: string) { return this.views([messageId]).get(messageId); }

  views(messageIds: string[]) {
    const views = new Map<string, ReturnType<typeof this.present>>();
    if (!messageIds.length) return views;
    const rows = this.sql.prepare("SELECT " + COLUMNS + " FROM remote_result_deliveries WHERE message_id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(messageIds)) as Delivery[];
    for (const row of rows) views.set(row.message_id, this.present(row));
    return views;
  }

  private present(row: Delivery) {
    const code: string = row.diagnostic ? JSON.parse(row.diagnostic).code : "";
    const reason = !code ? undefined
      : code === "CAPACITY" || code === "HTTP_413" || code === "HTTP_507" ? "存储空间或配额不足，请先处理容量限制。"
      : ["SOURCE_MISSING", "SOURCE_CHANGED", "HTTP_422", "SNAPSHOT_INTERRUPTED"].includes(code) ? "原件缺失、已变化或未能完整保全，请检查执行电脑上的原文件。"
      : ["HTTP_401", "HTTP_403", "HTTP_404", "HTTP_409"].includes(code) ? "回传授权失效或任务已结束，请检查节点授权。"
      : code === "FINALIZATION_FAILED" ? "文件已收到，登记暂未完成。重试只会重新校验和登记。"
      : code === "HTTP_429" ? "上传触发限流，稍后可继续回传。"
      : code.startsWith("HTTP_5") ? "服务器暂时繁忙。"
      : code.includes("TIMEOUT") ? "连接或等待回执超时。"
      : row.state === "blocked" ? "回传被拒绝，请检查执行电脑上的原件及权限。" : "传输连接中断。";
    return { jobId: row.job_id, state: row.state, retryAllowed: this.manualRetry(row), generation: row.generation, attempt: row.attempt, received: row.received, total: row.total, expiresAt: row.expires_at, reason };
  }
}
