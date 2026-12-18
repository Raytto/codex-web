import type { ResultOffer } from "../remote-worker/src/result-wire.js";
import { prepareTenantSandbox } from "./upload-permissions.js";
import { finalChoiceInstructions, readFinalChoiceBinding } from "./final-choice-binding.js";
import { streamTrialForTurn, type StreamTrial } from "./job-event-stream.js";
import { GeminiUsageMirror } from "./gemini-usage-mirror.js";
import { garbageCollectConversationRecords } from "./conversation-cold-storage.js";
import { taskMemoryError, taskMemoryErrorCode, TASK_MEMORY_POLL_MS } from "./task-memory.js";
import { recoverJobCallbacks, type DurableJobCallback } from "./job-callback-recovery.js";
import { StorageCatalog } from './storage-catalog.js';
import type { ClaudeAccountRequest, ClaudeAccountResult } from './claude-account-types.js';
import { retrySqliteBusy, shortSqliteAttempt } from './sqlite-contention.js';
import { autoResetPreference } from "./codex-reset-auto-use.js";
import { ExecutionUncertainError } from "./execution-ownership.js";
import { engineForModel } from "./agent-engine.js";
import { bindEngineSession, recordEngineNativeId, engineHandoffContext } from "./agent-engine-sessions.js";
import type { GeminiAccountRequest, GeminiAccountResult, GeminiAccountsState } from "../remote-worker/src/gemini-account-types.js";
import { paraJobPrompt } from "./para-schema.js";
import fs from "node:fs";
import path from "node:path";
import type { ThreadEvent } from "@openai/codex-sdk";
import type { AppConfig } from "./config.js";
import { AppDatabase, type FileRow, type JobFinalizationPayload, type JobAttemptState } from "./db.js";
import { codexThreadRolloutBytes, ensureTenant, ensureTenantWorkspace, isPersistedDeliverablePath, newId, normalizeStoredRelativePath, resolveGeneratedImage, resolveInside, snapshotDeliverables, snapshotGeneratedImages } from "./paths.js";
import { cleanupJobRuntime, jobRuntimeRoot, prepareJobRuntime, resolvePythonRuntime, type JobRuntimeCleanupTarget } from "./python-runtime.js";
import { assessTaskPolicy } from "./task-policy.js";
import { sanitizeAgentMarkdown } from "../src/agent-content.js";
import type { AgentSelection, ExecutorRuntimeStatus } from "./model-options.js";
import { startTenantTurn } from "./tenant-worker-execution.js";
import { TenantWorkerClient } from "./tenant-worker-client.js";
import type { TenantWorkerEvent, TenantWorkerRunRequest } from "./tenant-worker-protocol.js";
import type { AppServerTurnExecution } from "./app-server-turn.js";
import type { CodexQuotaUsage, ContextTokenUsage } from "./app-server-turn.js";
import { modelCapacityRetryDelayMs, isConnectionInterruptionError, isModelCapacityError, isRetryableUpstreamError, isUpstreamRoutingError, runWithTransientRetries } from "./retry-policy.js";
import { isHostRootUser } from "./host-root-user.js";
import { HostRootWorkerClient } from "./host-root-worker-client.js";
import type { HostRootRunRequest } from "./host-root-protocol.js";
import type { CodexAccountLoginView, CodexAccountView } from "./codex-account-manager.js";
import { loadAccountSkillBundle } from "./account-skills.js";
import { appendPersonalContextToUserPrompt, buildAgentSteerPrompt, buildAgentTurnPrompt, decideImageInput, isSupportedImageAttachment, type AgentAttachmentContext } from "./agent-context.js";
import { containsPersonalContext, loadPersonalContextForTurn, stripPersonalContext } from "./personal-context.js";
import { buildOptionalCapabilityRoutingHint, resolveProjectTextCapabilities } from "./optional-capabilities.js";
import { RemoteWorkerGateway, RemoteReceiptPending, type StoredArtifact } from "./remote-worker-gateway.js";
import { remoteWorkerHasCapacity } from "./remote-worker-capacity.js";
import { HOST_EXECUTOR_ID, workerIdFromExecutor } from "./remote-worker-protocol.js";
import { TENANT_LOCAL_EXECUTOR_ID, assertTenantProjectRoot, createTenantProjectDirectory, initializeTenantProjectDirectory, listTenantProjectDirectories, validateTenantProjectDirectory } from "./tenant-projects.js";
import { CODEX_EGRESS_FALLBACK_NOTICE, selectCodexEgress } from "./codex-egress.js";
import { appendWaitAutomationInstructions, createJobAutomationToken } from "./wake-automation.js";
import { cleanupFinalizationDirectory, prepareJobFinalization, recoverPreparedFinalization, rollbackUncommittedFinalization, sweepFinalizationOrphans, type FinalizationFileSource } from "./job-finalization.js";
import { cleanupOwnedStagingDirectory } from "./owned-staging.js";
import { MODEL_CAPACITY_CONTINUATION_PROMPT, UPSTREAM_ROUTING_CONTINUATION_PROMPT } from "./internal-messages.js";
import { withTaskRecoveryPrompt } from "./task-recovery.js";
import { SqliteJobEventQueue, retrySqliteWrite } from "./sqlite-job-events.js";
import { activeJobSelection, rememberRunSelection } from "./reply-selection.js";
import { createAntigravityStageFeedback } from "./antigravity-progress.js";

export { MODEL_CAPACITY_CONTINUATION_PROMPT, isModelCapacityContinuationPrompt } from "./internal-messages.js";

type Publish = (jobId: string, eventType: string, payload: unknown, trial?: StreamTrial) => void;

type AutoTitleEnvelope = { answer: string; title: string };

export function isMeaningfulExecutionProgress(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return true;
  const record = payload as { kind?: unknown; status?: unknown };
  if (record.kind === "status" || record.kind === "error" || typeof record.status === "string") return false;
  return typeof record.kind === "string";
}

export function isModelCapacityProgress(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const record = payload as { kind?: unknown; label?: unknown; detail?: unknown; message?: unknown };
  if (record.kind !== "error") return false;
  return [record.label, record.detail, record.message].some((value) => typeof value === "string" && isModelCapacityError(value));
}

export function retryDelayLabel(delayMs: number): string {
  if (delayMs < 60_000) return `${delayMs / 1_000} 秒`;
  return `${delayMs / 60_000} 分钟`;
}

export function capacityRetryPrompt(originalPrompt: string, continuationRequired: boolean, kind?: JobAttemptState["retryKind"]): string {
  return continuationRequired
    ? kind === "routing" ? UPSTREAM_ROUTING_CONTINUATION_PROMPT : MODEL_CAPACITY_CONTINUATION_PROMPT
    : originalPrompt;
}

export function isAlreadyAbsentRemoteThread(error: unknown, threadId: string): boolean {
  return error instanceof Error
    && error.message.trim().toLowerCase() === `no rollout found for thread id ${threadId}`.toLowerCase();
}

function parseAutoTitleEnvelope(raw: string): AutoTitleEnvelope | null {
  const trimmed = raw.trim();
  const json = trimmed.startsWith("```")
    ? trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
    : trimmed;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== 2 || !keys.includes("answer") || !keys.includes("title")) return null;
    if (typeof record.answer !== "string" || typeof record.title !== "string") return null;
    return { answer: record.answer, title: record.title };
  } catch {
    return null;
  }
}

export function extractLeakedAutoTitleAnswer(raw: string, tolerateSchemaTitleOverflow = false): string | null {
  const envelope = parseAutoTitleEnvelope(raw);
  if (!envelope) return null;
  const title = envelope.title.trim();
  const maxTitleLength = tolerateSchemaTitleOverflow ? 80 : 10;
  if (!title || Array.from(title).length > maxTitleLength || /[\r\n]/.test(title)) return null;
  return envelope.answer;
}

export class CodexRunner {
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly directExecutions = new Map<string, AppServerTurnExecution>();
  private readonly workerClient: TenantWorkerClient | undefined;
  private readonly hostWorkerClient: HostRootWorkerClient;

  constructor(private readonly config: AppConfig, private readonly db: AppDatabase, private readonly publish: Publish, private readonly remoteWorkers: RemoteWorkerGateway) {
    this.workerClient = config.tenantWorkerIsolation ? new TenantWorkerClient() : undefined;
    this.hostWorkerClient = new HostRootWorkerClient(config.hostRootSocketPath);
  }

  extractPersonalMemory(userId: string, prompt: string, timeoutMs: number, signal: AbortSignal): Promise<string> {
    if (isHostRootUser(userId)) return this.hostWorkerClient.extractPersonalMemory(userId, prompt, timeoutMs, signal);
    if (!this.workerClient) return Promise.reject(new Error("personal_memory_executor_offline"));
    return this.workerClient.extractPersonalMemory(userId, prompt, timeoutMs, signal);
  }

  reviewVoiceLexicon(userId: string, prompt: string, timeoutMs: number): Promise<string> {
    if (isHostRootUser(userId)) return this.hostWorkerClient.reviewVoiceLexicon(userId, prompt, timeoutMs);
    if (!this.workerClient) return Promise.reject(new Error("Tenant worker isolation is required for Codex voice review"));
    return this.workerClient.reviewVoiceLexicon(userId, prompt, timeoutMs);
  }

  generateConversationTitle(userId: string, executorId: string, prompt: string, timeoutMs: number, engineId: import("./agent-engine.js").AgentEngineId = "codex"): Promise<string> {
    const remoteWorkerId = workerIdFromExecutor(executorId);
    if (remoteWorkerId) return this.remoteWorkers.generateConversationTitle(executorId, prompt, timeoutMs, engineId);
    if (executorId === HOST_EXECUTOR_ID) {
      if (!isHostRootUser(userId)) return Promise.reject(new Error("Host title executor is not available to this account"));
      return this.hostWorkerClient.generateConversationTitle(userId, prompt, timeoutMs, engineId);
    }
    if (engineId === "antigravity") return Promise.reject(new Error("当前租户执行器未配置 Gemini 账号"));
    if (!this.workerClient) return Promise.reject(new Error("Tenant worker isolation is required for Codex title generation"));
    if (executorId !== TENANT_LOCAL_EXECUTOR_ID) return Promise.reject(new Error("Conversation title executor is invalid"));
    return this.workerClient.generateConversationTitle(userId, prompt, timeoutMs);
  }

  cancel(jobId: string): boolean {
    const controller = this.abortControllers.get(jobId);
    if (!controller) return false;
    controller.abort();
    this.directExecutions.get(jobId)?.interrupt();
    this.workerClient?.cancel(jobId);
    this.hostWorkerClient.cancel(jobId);
    this.remoteWorkers.cancel(jobId);
    return true;
  }

  get activeJobCount(): number {
    return this.abortControllers.size;
  }

  private async publishJobResult(jobId: string, messageId: string, recovered = false): Promise<void> {
    await retrySqliteWrite(this.db.sqlite, () => {
      if (!this.db.hasJobEvent(jobId, "done")) {
        this.publish(jobId, "done", { status: "completed", messageId, ...(recovered ? { recovered: true } : {}) });
      }
    });
    await retrySqliteWrite(this.db.sqlite, () => this.db.publishJobFinalization(jobId));
  }

  async recoverJobFinalizations(options: { committedOnly?: boolean } = {}): Promise<{ resumed: number; rolledBack: number; published: number; orphaned: number; errors: string[] }> {
    const report = { resumed: 0, rolledBack: 0, published: 0, orphaned: 0, errors: [] as string[] };
    const recoverable = this.db.listRecoverableJobFinalizations();
    for (const job of recoverable) {
      // RemoteResults owns staged receipt reconciliation, including quota and
      // authorization checks. Committed publications use this normal journal.
      if (this.abortControllers.has(job.id) || job.status === "delivering") continue;
      if (options.committedOnly && (job.status !== "completed" || job.finalization_state !== "db_committed")) continue;
      try {
        const payload = parseFinalizationPayload(job.finalization_payload);
        if (!payload || payload.message.conversation_id !== job.conversation_id) throw new Error("Invalid persisted finalization payload");
        let ready = payload;
        if (job.finalization_state === "staging") {
          const recovered = await recoverPreparedFinalization(this.config.dataRoot, job.id, payload);
          if (!recovered) {
            await rollbackUncommittedFinalization(this.config.dataRoot, job.id, payload);
            await retrySqliteWrite(this.db.sqlite, () => this.db.abandonJobFinalization(job.id, "Incomplete staging was rolled back during startup recovery"));
            report.rolledBack += 1;
            continue;
          }
          ready = recovered;
          await retrySqliteWrite(this.db.sqlite, () => this.db.markJobFilesReady(job.id, ready));
        }
        if (["staging", "files_ready"].includes(job.finalization_state)) {
          await retrySqliteWrite(this.db.sqlite, () => this.db.finalizeJob(job.id, job.conversation_id, ready));
          report.resumed += 1;
        }
        await this.publishJobResult(job.id, ready.message.id, true);
        await cleanupFinalizationDirectory(this.config.dataRoot, job.id);
        report.published += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await retrySqliteWrite(this.db.sqlite, () => this.db.failJobFinalization(job.id, message)).catch(() => undefined);
        report.errors.push(`${job.id}: ${message}`);
      }
    }
    if (options.committedOnly) return report;
    const protectedIds = new Set([
      ...this.db.listRecoverableJobFinalizations().map((job) => job.id),
      ...this.db.listRunningJobSummaries().map((job) => job.id),
    ]);
    report.orphaned = (await sweepFinalizationOrphans(this.config.dataRoot, protectedIds)).length;
    return report;
  }

  async cleanupTerminalJobRuntimes(): Promise<{
    removed: number;
    absent: number;
    failed: Array<{ jobId: string; message: string }>;
  }> {
    const targets = this.db.listTerminalJobRuntimes()
      .map<JobRuntimeCleanupTarget>((job) => ({
        userId: job.user_id,
        conversationId: job.conversation_id,
        jobId: job.job_id,
      }))
      .filter((target) => {
        try { return fs.existsSync(jobRuntimeRoot(this.config.tenantRoot, target)); }
        catch { return false; }
      });
    const hostTargets = targets.filter((target) => isHostRootUser(target.userId));
    const tenantTargets = targets.filter((target) => !isHostRootUser(target.userId));
    const report = {
      removed: 0,
      absent: 0,
      failed: [] as Array<{ jobId: string; message: string }>,
    };

    if (hostTargets.length > 0) {
      try {
        const result = await this.hostWorkerClient.cleanupJobRuntimes(
          hostTargets[0].userId,
          hostTargets.map(({ conversationId, jobId }) => ({ conversationId, jobId })),
        );
        report.removed += result.removed;
        report.absent += result.absent;
        report.failed.push(...result.failed);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Host runtime cleanup failed";
        report.failed.push(...hostTargets.map((target) => ({ jobId: target.jobId, message })));
      }
    }

    if (tenantTargets.length > 0) {
      if (this.workerClient) {
        try {
          const result = await this.workerClient.cleanupJobRuntimes(tenantTargets);
          report.removed += result.removed;
          report.absent += result.absent;
          report.failed.push(...result.failed);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Tenant runtime cleanup failed";
          report.failed.push(...tenantTargets.map((target) => ({ jobId: target.jobId, message })));
        }
      } else {
        for (const target of tenantTargets) {
          const result = cleanupJobRuntime(jobRuntimeRoot(this.config.tenantRoot, target));
          if (result.status === "removed") report.removed += 1;
          else if (result.status === "absent") report.absent += 1;
          else report.failed.push({ jobId: target.jobId, message: result.error?.message ?? "Runtime cleanup failed" });
        }
      }
    }
    return report;
  }

  async deleteCodexThread(userId: string, conversationId: string, threadId: string): Promise<number | null> {
    const conversation = this.db.getConversation(conversationId);
    if (!conversation || conversation.user_id !== userId) return null;
    const project = conversation?.project_id ? this.db.getProjectForUser(conversation.project_id, userId) : undefined;
    const remoteWorkerId = project ? workerIdFromExecutor(project.executor_id) : null;
    if (remoteWorkerId) {
      const segments = this.db.sqlite.prepare("SELECT native_id FROM agent_engine_sessions WHERE conversation_id=? AND engine_id='codex' AND executor_id=? AND native_id IS NOT NULL").all(conversationId, project!.executor_id) as Array<{ native_id: string }>;
      const threads = new Set([threadId, ...segments.map(segment => segment.native_id)]);
      let removed = 0;
      for (const nativeId of threads) {
        if (this.db.isCodexThreadUsedByAnotherActiveConversation(nativeId, conversationId)) continue;
        try { await this.remoteWorkers.archiveThread(remoteWorkerId, nativeId); removed += 1; }
        catch (error) {
          // Every segment is an idempotent saga step; already archived is success.
          if (!isAlreadyAbsentRemoteThread(error, nativeId)) throw error;
        }
      }
      return removed;
    }
    if (isHostRootUser(userId) || (this.workerClient && this.config.hostRootSocketPath)) {
      return this.hostWorkerClient.deleteConversationRecords(userId, conversationId);
    }
    // The low-privilege web process cannot inspect another UID's native store.
    // A configured host bridge performs the full lineage/tombstone operation.
    if (this.workerClient) return null;
    return garbageCollectConversationRecords({
      databasePath: this.db.sqlite.location()!, dataRoot: this.config.dataRoot,
      tenantRoot: this.config.tenantRoot, hostRootCodexHome: this.config.hostRootCodexHome,
      isolationRoot: path.join(path.dirname(this.config.dataRoot), "cold-storage", "isolated"),
    }, conversationId, userId);
  }

  async conversationRolloutBytes(conversationId: string): Promise<number | null> {
    const conversation = this.db.getConversation(conversationId);
    if (!conversation?.codex_thread_id) return null;
    if (conversation.cold_storage_state !== "local") return conversation.rollout_bytes;
    if (!isHostRootUser(conversation.user_id)) {
      return codexThreadRolloutBytes(ensureTenant(this.config.tenantRoot, conversation.user_id).codexHome, conversation.codex_thread_id);
    }
    const project = conversation.project_id ? this.db.getProjectForUser(conversation.project_id, conversation.user_id) : undefined;
    const remoteWorkerId = project && workerIdFromExecutor(project.executor_id);
    if (remoteWorkerId) return (await this.remoteWorkers.threadRolloutBytes(remoteWorkerId, conversation.codex_thread_id)) ?? conversation.rollout_bytes;
    return this.hostWorkerClient.threadRolloutBytes(conversation.user_id, conversation.codex_thread_id);
  }

  async restoreColdConversation(userId: string, conversationId: string,threadId?:string,engineSessionId?:string): Promise<void> {
    const restored = await this.hostWorkerClient.restoreColdConversation(userId, conversationId,threadId,engineSessionId);
    if (!restored) throw new Error("冷存储恢复未完成");
  }

  async restoreStorage(userId:string,id:string,kind:'file'|'item'|'native'='file'):Promise<void> {
    if(!await this.hostWorkerClient.restoreStorage(userId,id,kind))throw new Error('文件恢复未完成');
  }

  readStorageEvents(userId:string,input:import('./storage-event-reader.js').EventReadRequest) {
    return this.hostWorkerClient.readStorageEvents(userId,input);
  }

  async restoreReaderVersion(userId: string, versionId: string): Promise<void> {
    const restored = await this.hostWorkerClient.restoreReaderVersion(userId, versionId);
    if (!restored) throw new Error("阅读资源恢复未完成");
  }

  async removeReaderResources(userId: string, conversationId: string): Promise<void> {
    const removed = await this.hostWorkerClient.removeReaderResources(userId, conversationId);
    if (!removed) throw new Error("阅读资源清理未完成");
  }

  projectDirectories(userId: string, executorId: string, directory: string) {
    if (!isHostRootUser(userId)) {
      if (executorId !== TENANT_LOCAL_EXECUTOR_ID) throw new Error("当前账号只能使用个人受限工作区");
      return listTenantProjectDirectories(ensureTenant(this.config.tenantRoot, userId), directory);
    }
    const resolvedDirectory = executorId === HOST_EXECUTOR_ID && !directory
      ? path.dirname(this.config.hostKnowledgeRoot)
      : directory;
    return executorId === HOST_EXECUTOR_ID
      ? this.hostWorkerClient.projectDirectories(userId, resolvedDirectory)
      : this.remoteWorkers.projectFs(executorId, "list", resolvedDirectory);
  }

  validateProjectDirectory(userId: string, executorId: string, directory: string) {
    if (!isHostRootUser(userId)) {
      if (executorId !== TENANT_LOCAL_EXECUTOR_ID) throw new Error("当前账号只能使用个人受限工作区");
      return validateTenantProjectDirectory(ensureTenant(this.config.tenantRoot, userId), directory);
    }
    return executorId === HOST_EXECUTOR_ID
      ? this.hostWorkerClient.validateProjectDirectory(userId, directory)
      : this.remoteWorkers.projectFs(executorId, "validate", directory);
  }

  createProjectDirectory(userId: string, executorId: string, parent: string, name: string) {
    if (!isHostRootUser(userId)) {
      if (executorId !== TENANT_LOCAL_EXECUTOR_ID) throw new Error("当前账号只能使用个人受限工作区");
      return createTenantProjectDirectory(ensureTenant(this.config.tenantRoot, userId), parent, name);
    }
    return executorId === HOST_EXECUTOR_ID
      ? this.hostWorkerClient.createProjectDirectory(userId, parent, name)
      : this.remoteWorkers.projectFs(executorId, "create", parent, name);
  }

  initializeProjectDirectory(userId: string, executorId: string, directory: string, content: string) {
    if (!isHostRootUser(userId)) {
      if (executorId !== TENANT_LOCAL_EXECUTOR_ID) throw new Error("当前账号只能使用个人受限工作区");
      return initializeTenantProjectDirectory(ensureTenant(this.config.tenantRoot, userId), directory, content);
    }
    return executorId === HOST_EXECUTOR_ID
      ? this.hostWorkerClient.initializeProjectDirectory(userId, directory, content)
      : this.remoteWorkers.projectFs(executorId, "initialize", directory, undefined, content);
  }

  refreshExecutorRuntime(userId: string, executorId: string, checkLatest = true): Promise<ExecutorRuntimeStatus> {
    if (!isHostRootUser(userId)) throw new Error("当前账号不能管理执行机器");
    return executorId === HOST_EXECUTOR_ID
      ? this.hostWorkerClient.runtimeStatus(userId, checkLatest)
      : this.remoteWorkers.refreshRuntime(executorId, checkLatest);
  }

  async upgradeExecutorCodex(userId: string, executorId: string, version: string): Promise<ExecutorRuntimeStatus> {
    if (!isHostRootUser(userId)) throw new Error("当前账号不能管理执行机器");
    if (this.db.countRunningJobsForExecutor(executorId) > 0) throw new Error("目标机器仍有任务执行，暂不能升级 Codex");
    if (executorId === HOST_EXECUTOR_ID) {
      return this.hostWorkerClient.upgradeCodex(userId, version);
    }
    return this.remoteWorkers.upgradeCodex(executorId, version);
  }

  claudeAccounts(userId:string,request:ClaudeAccountRequest,executorId=HOST_EXECUTOR_ID):Promise<ClaudeAccountResult> {
    if(!isHostRootUser(userId)||executorId!==HOST_EXECUTOR_ID) return request.action==='list'?Promise.resolve({state:{accounts:[],activeAccountId:null,runtimeAvailable:false,loginAvailable:false,error:'此节点尚未配置 Claude Code 的严格日本出口及独立账号。'}}):Promise.reject(new Error('此节点尚不支持 Claude Code；不会借用服务器账号。'));
    return this.hostWorkerClient.claudeAccounts(userId,request);
  }

  private geminiUsageMirror?: GeminiUsageMirror;

  async geminiAccounts(userId: string, request: GeminiAccountRequest, executorId = HOST_EXECUTOR_ID): Promise<GeminiAccountResult> {
    if (!isHostRootUser(userId)) throw new Error("当前账号不能管理 Gemini 账号");
    const mirror = this.geminiUsageMirror ??= new GeminiUsageMirror(this.db);
    const mutation = ["activate", "delete", "login_code"].includes(request.action);
    if (mutation) mirror.invalidate(userId, executorId);
    const epoch = mirror.epoch(userId, executorId);
    try {
      const result = executorId === HOST_EXECUTOR_ID
        ? await this.hostWorkerClient.geminiAccounts(userId, request)
        : await this.remoteWorkers.geminiAccounts(executorId, request);
      // Also fence usage reads begun while the mutation was awaiting the node.
      // OAuth completion happens asynchronously after login_code returns.
      if (mutation || result.login?.status === "completed") mirror.invalidate(userId, executorId);
      if (request.action === "usage" && result.usage) result.usage = mirror.remember(userId, executorId, request.accountId, result.usage, epoch);
      return result;
    } catch (error) {
      if (request.action === "usage") return { usage: mirror.unavailable(userId, executorId, request.accountId) };
      throw error;
    }
  }

  async listCodexAccounts(userId: string, executorId = HOST_EXECUTOR_ID, refreshUsage = false): Promise<{ accounts: CodexAccountView[]; activeAccountId: string }> {
    if (!isHostRootUser(userId)) return Promise.reject(new Error("当前账号不能管理 Codex 账号"));
    const previousAccountId = this.db.getExecutorActiveCodexAccount(executorId);
    const state = executorId === HOST_EXECUTOR_ID
      ? await this.hostWorkerClient.listCodexAccounts(userId, refreshUsage)
      : await this.remoteWorkers.listCodexAccounts(executorId, refreshUsage);
    await retrySqliteBusy(() => shortSqliteAttempt(this.db.sqlite, () => this.db.setExecutorActiveCodexAccount(executorId, state.activeAccountId)), { label: "executor_account_persist" });
    if (previousAccountId !== state.activeAccountId) this.remoteWorkers.emit("quota_usage", { executorId });
    return this.withAccountQuotas(executorId, state);
  }

  async consumeResetCredit(userId: string, accountId: string, attemptId: string, executorId = HOST_EXECUTOR_ID, autoExpiresAt?: string, autoLowQuota?: string) {
    if (!isHostRootUser(userId)) throw new Error("当前账号不能管理 Codex 账号");
    const result = executorId === HOST_EXECUTOR_ID
      ? await this.hostWorkerClient.consumeResetCredit(userId, accountId, attemptId, autoExpiresAt, autoLowQuota)
      : await this.remoteWorkers.consumeResetCredit(executorId, accountId, attemptId, autoExpiresAt, autoLowQuota);
    if (result.outcome === "notDue") this.db.setAccountResetCredits(executorId, accountId, result.resetCredits);
    else this.db.setAccountCodexQuota(executorId, accountId, { remainingPercent: result.quota?.remainingPercent ?? null,
      resetAt: result.quota?.resetAt ?? null, resetCredits: result.resetCredits });
    this.remoteWorkers.emit("quota_usage", { executorId });
    return result;
  }

  beginCodexAccountLogin(userId: string, label: string, executorId = HOST_EXECUTOR_ID): Promise<CodexAccountLoginView> {
    if (!isHostRootUser(userId)) return Promise.reject(new Error("当前账号不能管理 Codex 账号"));
    return executorId === HOST_EXECUTOR_ID
      ? this.hostWorkerClient.beginCodexAccountLogin(userId, label)
      : this.remoteWorkers.beginCodexAccountLogin(executorId, label);
  }

  codexAccountLoginStatus(userId: string, loginId: string, executorId = HOST_EXECUTOR_ID): Promise<CodexAccountLoginView> {
    if (!isHostRootUser(userId)) return Promise.reject(new Error("当前账号不能管理 Codex 账号"));
    return executorId === HOST_EXECUTOR_ID
      ? this.hostWorkerClient.codexAccountLoginStatus(userId, loginId)
      : this.remoteWorkers.codexAccountLoginStatus(executorId, loginId);
  }

  cancelCodexAccountLogin(userId: string, loginId: string, executorId = HOST_EXECUTOR_ID): Promise<CodexAccountLoginView> {
    if (!isHostRootUser(userId)) return Promise.reject(new Error("当前账号不能管理 Codex 账号"));
    return executorId === HOST_EXECUTOR_ID
      ? this.hostWorkerClient.cancelCodexAccountLogin(userId, loginId)
      : this.remoteWorkers.cancelCodexAccountLogin(executorId, loginId);
  }

  async activateCodexAccount(userId: string, accountId: string, executorId = HOST_EXECUTOR_ID): Promise<{ accounts: CodexAccountView[]; activeAccountId: string }> {
    if (!isHostRootUser(userId)) return Promise.reject(new Error("当前账号不能管理 Codex 账号"));
    const state = executorId === HOST_EXECUTOR_ID
      ? await this.hostWorkerClient.activateCodexAccount(userId, accountId)
      : await this.remoteWorkers.activateCodexAccount(executorId, accountId);
    await retrySqliteBusy(() => shortSqliteAttempt(this.db.sqlite, () => this.db.setExecutorActiveCodexAccount(executorId, state.activeAccountId)), { label: "executor_account_persist" });
    this.remoteWorkers.emit("quota_usage", { executorId });
    return this.withAccountQuotas(executorId, state);
  }

  deleteCodexAccount(userId: string, accountId: string, executorId = HOST_EXECUTOR_ID): Promise<{ accounts: CodexAccountView[]; activeAccountId: string }> {
    if (!isHostRootUser(userId)) return Promise.reject(new Error("当前账号不能管理 Codex 账号"));
    return (executorId === HOST_EXECUTOR_ID
      ? this.hostWorkerClient.deleteCodexAccount(userId, accountId)
      : this.remoteWorkers.deleteCodexAccount(executorId, accountId)).then((state) => this.withAccountQuotas(executorId, state));
  }

  private withAccountQuotas(executorId: string, state: { accounts: CodexAccountView[]; activeAccountId: string }): { accounts: CodexAccountView[]; activeAccountId: string } {
    return {
      ...state,
      accounts: state.accounts.map((account) => {
        const previous = this.db.getExecutorCodexQuota(executorId, account.id);
        if (typeof account.quotaRemainingPercent === "number" && account.quotaUpdatedAt
          && (!previous || Date.parse(account.quotaUpdatedAt) > Date.parse(previous.updatedAt))) {
          this.db.setAccountCodexQuota(executorId, account.id, { remainingPercent: account.quotaRemainingPercent,
            resetAt: account.quotaResetAt ?? null }, account.quotaUpdatedAt);
        }
        const quota = this.db.getExecutorCodexQuota(executorId, account.id);
        if (account.resetCredits) this.db.setAccountResetCredits(executorId, account.id, account.resetCredits);
        return {
          ...account,
          autoResetEnabled: autoResetPreference(this.db.sqlite, executorId, account.id, account.resetAccountKey),
          quotaRemainingPercent: quota?.remainingPercent ?? null,
          quotaResetAt: quota?.resetAt ?? null,
          quotaUpdatedAt: quota?.updatedAt ?? null,
          resetCredits: this.db.getAccountResetCredits(executorId, account.id),
        };
      }),
    };
  }

  canDispatchConversation(conversationId: string): boolean {
    const conversation = this.db.getConversation(conversationId);
    if (!conversation?.project_id) return true;
    const project = this.db.getProjectForUser(conversation.project_id, conversation.user_id);
    if (!project) return true;
    const executor = this.remoteWorkers.executor(project.executor_id);
    if (!workerIdFromExecutor(project.executor_id)) return true;
    return Boolean(executor?.status === "online"
      && this.remoteWorkers.supportsCompleteWorkflows(project.executor_id)
      && this.remoteWorkers.canRun(project.executor_id)
      && remoteWorkerHasCapacity(this.db.countRunningJobsForExecutor(project.executor_id), executor.capacity));
  }

  async renameRemoteThread(conversationId: string, name: string): Promise<void> {
    const conversation = this.db.getConversation(conversationId);
    if (!conversation?.project_id || !conversation.codex_thread_id) return;
    const project = this.db.getProjectForUser(conversation.project_id, conversation.user_id);
    const workerId = project ? workerIdFromExecutor(project.executor_id) : null;
    if (workerId) await this.remoteWorkers.renameThread(workerId, conversation.codex_thread_id, name);
  }

  async steer(jobId: string, prompt: string, uploads: FileRow[]): Promise<string> {
    const job = this.db.getJob(jobId);
    if (!job || job.status !== "running") throw new Error("当前任务已经结束，无法引导");
    const conversation = this.db.getConversation(job.conversation_id);
    if (!conversation) throw new Error("会话不存在");
    const workspace = ensureTenantWorkspace(this.config.tenantRoot, conversation.user_id, conversation.id);
    const hostRoot = isHostRootUser(conversation.user_id);
    const project = conversation.project_id ? this.db.getProjectForUser(conversation.project_id, conversation.user_id) : undefined;
    const remoteWorkerId = project ? workerIdFromExecutor(project.executor_id) : null;
    if (engineForModel(job.agent_model) === "antigravity" && remoteWorkerId && !this.remoteWorkers.executor(project!.executor_id)?.geminiSteeringCapable) throw new Error("目标节点需要升级 Worker 和 Gemini 运行时后才能实时引导；补充内容已保留。");
    const currentCapabilities = this.db.getConversationOptionalCapabilities(conversation.id);
    if (project && this.db.projectTextToolsEnabled(project) && currentCapabilities) {
      const next = resolveProjectTextCapabilities(currentCapabilities, [...this.db.listUserMessageContents(conversation.id), prompt], true);
      if (next.apps !== currentCapabilities.apps || next.remotePlugin !== currentCapabilities.remotePlugin) {
        // The pending prompt remains queued. Never restart/replay an accepted turn
        // to change its tool inventory: it may already have committed a write.
        throw new Error("文本能力开关将在下一轮生效；本条消息保留在待发送队列，请等待当前任务结束。");
      }
    }
    const agentWorkspace = hostRoot ? this.hostWorkspace(conversation.user_id, conversation.id) : workspace;
    const attachmentContext = this.attachmentContext(uploads, workspace, agentWorkspace, hostRoot);
    const imageInputDecision = engineForModel(job.agent_model) === "antigravity" ? { ...decideImageInput(attachmentContext), preload: false } : decideImageInput(attachmentContext);
    const statusPrompt = prompt;
    const effectivePrompt = buildAgentSteerPrompt(statusPrompt, attachmentContext, imageInputDecision);
    const selectedImages = imageInputDecision.preload
      ? uploads.filter((file) => isSupportedImageAttachment(file.original_name, file.mime_type))
      : [];
    const imagePaths = selectedImages
      .map((file) => resolveInside(workspace, file.relative_path));
    const imageRelativePaths = selectedImages
      .map((file) => file.relative_path);
    const remoteTurnContext = remoteWorkerId && project && this.remoteWorkers.supportsAgentTurnContext(project.executor_id)
      ? {
          version: 1 as const,
          userPrompt: statusPrompt,
          imageInput: imageInputDecision.preload ? "preload" as const : engineForModel(job.agent_model) === "antigravity" ? "path_only" as const : "none" as const,
        }
      : undefined;
    const turnId = remoteWorkerId
      ? await this.remoteWorkers.steer(jobId, statusPrompt, uploads.map((row) => ({ row, absolutePath: resolveInside(workspace, row.relative_path) })), remoteTurnContext)
      : hostRoot
      ? await this.hostWorkerClient.steer(jobId, effectivePrompt, imageRelativePaths)
      : this.workerClient
      ? await this.workerClient.steer(jobId, effectivePrompt, imagePaths)
      : await this.directExecutions.get(jobId)?.steer(effectivePrompt, imagePaths);
    if (!turnId) throw new Error("当前任务尚未进入可引导状态，请稍后重试");
    if (engineForModel(job.agent_model) !== "claude") this.publish(jobId, "progress", { kind: "status", label: "已收到实时引导，正在调整当前任务" });
    return turnId;
  }

  async run(jobId: string, conversationId: string, prompt: string, uploads: FileRow[], selection: AgentSelection, options: { resumeRemote?: boolean } = {}): Promise<void> {
    // Direct/recovery callers must use the same atomic admission as pumpQueue.
    if (this.db.getJob(jobId)?.status === "queued") this.db.updateJob(jobId, "running");
    this.db.workflows.assertJob(jobId);
    const engine = engineForModel(selection.model);
    const controller = new AbortController();
    let executionExitUncertain = false;
    const callbackOwner = this.db.getConversation(conversationId);
    const eventQueue = new SqliteJobEventQueue(this.db.sqlite, {
      journal: callbackOwner ? { directory: path.join(this.config.dataRoot, 'job-event-spool'), jobId, userId: callbackOwner.user_id } : undefined,
      onFailure: (error) => {
      executionExitUncertain = true;
      const cause = error.cause as { code?: unknown; errcode?: unknown } | undefined;
      console.error("Job callback persistence failed", { jobId, name: error.name, code: cause?.code, errcode: cause?.errcode });
      // Stop only this execution. Do not mark this as a user cancellation or
      // transparently start the turn again after commands have already run.
      for (const stop of [
        () => this.directExecutions.get(jobId)?.interrupt(),
        () => this.workerClient?.cancel(jobId),
        () => this.hostWorkerClient.cancel(jobId),
        () => this.remoteWorkers.cancel(jobId),
      ]) {
        try { stop(); } catch { /* Keep trying the execution's other transports. */ }
      }
    } });
    controller.signal.addEventListener("abort", () => eventQueue.close(), { once: true });
    let runtimeRoot: string | undefined;
    let remoteArtifacts: StoredArtifact[] = [];
    let remoteDelivery: ResultOffer | undefined;
    let remoteOmittedArtifacts: NonNullable<Extract<TenantWorkerEvent, { type: "completed" }>["omittedArtifacts"]> = [];
    let executionObserved = false;
    let capacityAttemptHadProgress = false;
    const reportedErrors = new Set<string>();
    let attemptState: JobAttemptState | undefined = this.db.getJobAttemptState(jobId);
    let capacityContinuationRequired = attemptState?.continuation ?? false;
    this.abortControllers.set(jobId, controller);
    try {
      this.db.workflows.assertJob(jobId);
      const conversation = this.db.getConversation(conversationId);
      if (!conversation) throw new Error("会话不存在");
      if (!options.resumeRemote) await retrySqliteWrite(this.db.sqlite, () => rememberRunSelection(this.db.sqlite, jobId, conversationId, selection));
      const tenant = ensureTenant(this.config.tenantRoot, conversation.user_id);
      const accountSkills = loadAccountSkillBundle(tenant.library);
      const workspace = ensureTenantWorkspace(this.config.tenantRoot, conversation.user_id, conversationId);
      const hostRoot = isHostRootUser(conversation.user_id);
      const project = conversation.project_id ? this.db.getProjectForUser(conversation.project_id, conversation.user_id) : undefined;
      const remoteWorkerId = project ? workerIdFromExecutor(project.executor_id) : null;
      if(this.config.storageLifecycleEnabled && !remoteWorkerId){
        // Resume only the native unit and this job's explicit attachments.
        // Other originals remain independently addressable cold objects.
        for(const file of uploads)await this.restoreStorage(conversation.user_id,file.id);
      }
      if (engine === "antigravity" && !hostRoot) throw new Error("当前账号尚未配置 Gemini 执行权限。");
      const executorId = project?.executor_id ?? (hostRoot ? HOST_EXECUTOR_ID : TENANT_LOCAL_EXECUTOR_ID);
      if(engine==='claude'&&(!hostRoot||executorId!==HOST_EXECUTOR_ID))throw new Error('此节点尚未配置 Claude Code 的严格日本出口及独立账号。');
      // Keep Codex's existing account-switch/resume behavior; Gemini profiles are separately bound.
      let engineAccountId = "codex-default";
      const recoveringSession = options.resumeRemote ? this.db.sqlite.prepare("SELECT s.account_id FROM agent_job_sessions j JOIN agent_engine_sessions s ON s.id=j.session_id WHERE j.job_id=? AND s.engine_id!='codex'").get(jobId) as { account_id: string } | undefined : undefined;
      if (recoveringSession) engineAccountId = recoveringSession.account_id;
      if (engine !== "codex" && !recoveringSession) {
        const result = engine === "claude" ? await this.claudeAccounts(conversation.user_id, { action: "list" }, executorId) : await this.geminiAccounts(conversation.user_id, { action: "list" }, executorId);
        const state = result.state;
        if (!state?.activeAccountId || !state.accounts.some((account) => account.id === state.activeAccountId && account.authenticated)) throw new Error("当前节点没有已登录的所选引擎账号，请在账号管理中登录后重试。");
        engineAccountId = state.activeAccountId;
      }
      const dotSession = this.db.sqlite.prepare('SELECT reset_pending FROM dot_sessions WHERE conversation_id=?').get(conversationId) as {reset_pending:number}|undefined;
      // A forgotten memory starts a fresh native segment on the NEXT admitted job.
      // The currently running writer is never interrupted or rebound.
      if (dotSession?.reset_pending && !this.db.sqlite.prepare('SELECT 1 FROM agent_job_sessions WHERE job_id=?').get(jobId)) {
        this.db.sqlite.prepare('INSERT INTO agent_engine_sessions VALUES(?,?,?,?,?,?,?)').run(crypto.randomUUID(), conversationId, engine, executorId, engineAccountId, null, new Date().toISOString());
        this.db.sqlite.prepare('UPDATE dot_sessions SET reset_pending=0 WHERE conversation_id=?').run(conversationId);
        this.db.sqlite.prepare('UPDATE conversations SET codex_thread_id=NULL WHERE id=?').run(conversationId);
      }
      const binding = bindEngineSession(this.db.sqlite, { conversationId, jobId, engine, executorId, accountId: engineAccountId, legacyCodexThreadId: conversation.codex_thread_id });
      const nativeThreadId = binding.session.native_id;
      if(this.config.storageLifecycleEnabled && !remoteWorkerId && engine==='antigravity' && nativeThreadId)await this.restoreColdConversation(conversation.user_id,conversationId,undefined,binding.session.id);
      if(this.config.storageLifecycleEnabled && !remoteWorkerId && engine==='codex' && nativeThreadId)await this.restoreColdConversation(conversation.user_id,conversationId,nativeThreadId);
      if (binding.handoff && !nativeThreadId) this.db.sqlite.prepare("UPDATE conversations SET context_input_tokens=NULL,context_window_tokens=NULL,context_usage_updated_at=NULL WHERE id=?").run(conversationId);
      const handoff = binding.handoff && !dotSession ? engineHandoffContext(this.db.sqlite, conversationId, jobId) : "";
      const contextReceipt = nativeThreadId && !binding.handoff && !dotSession ? this.db.personalContextReceipt(binding.session.id) : undefined;
      const personalContextSnapshot = dotSession ? null : attemptState?.contextRevision !== null && attemptState?.contextRevision !== undefined ? null : loadPersonalContextForTurn(
        tenant.library, nativeThreadId, contextReceipt?.revision,
        this.db.getPersonalMemoryState(conversation.user_id).revision, prompt, contextReceipt?.fingerprint ?? null,
      );
      const personalContext = personalContextSnapshot?.content;
      const localCodexHome = hostRoot ? this.config.hostRootCodexHome : tenant.codexHome;
      const generatedImagesBeforeThreadId = engine === "codex" ? (attemptState ? attemptState.imageThreadId : nativeThreadId) : null;
      const generatedImagesBefore = attemptState ? new Map(attemptState.images) : !remoteWorkerId && generatedImagesBeforeThreadId
        ? await snapshotGeneratedImages(localCodexHome, generatedImagesBeforeThreadId)
        : new Map<string, string>();
      const agentWorkspace = hostRoot ? this.hostWorkspace(conversation.user_id, conversationId) : workspace;
      const waitAutomationSupported = !remoteWorkerId || Boolean(project && this.remoteWorkers.supportsWaitAutomation(project.executor_id));
      const automation = waitAutomationSupported ? {
        baseUrl: this.config.publicBaseUrl.replace(/\/$/, "") || `http://127.0.0.1:${this.config.port}${this.config.basePath}`,
        token: createJobAutomationToken(this.config.sessionSecret, jobId, conversationId, Date.now(), 24 * 60 * 60_000, this.db.workflows.assertJob(jobId).epoch),
        receiptDirectory: path.join(agentWorkspace, ".automation", "wake-receipts"),
      } : undefined;
      const before = attemptState ? new Map(attemptState.outputs) : await snapshotDeliverables(workspace);
      attemptState ??= { retries: 0, capacityStartedAt: null, nextAttemptAt: null, continuation: false,
        acceptedTurnId: null, contextRevision: null, outputs: [...before], images: [...generatedImagesBefore], imageThreadId: generatedImagesBeforeThreadId };
      attemptState.nextAttemptAt = null;
      delete attemptState.resourceWait;
      this.db.saveJobAttemptState(jobId, attemptState);
      if (!hostRoot && !remoteWorkerId) await prepareTenantSandbox(this.config.tenantRoot, conversation.user_id, conversationId);
      runtimeRoot = prepareJobRuntime(workspace, jobId);
      const pythonRuntime = resolvePythonRuntime(this.config);
      const taskPolicy = assessTaskPolicy(prompt, uploads);
      const recoveryCheckpoint = this.db.getTaskRecoveryForTurn(conversationId, jobId);
      if(this.config.storageLifecycleEnabled && !remoteWorkerId && recoveryCheckpoint){
        for(const link of this.db.sqlite.prepare("SELECT item_id FROM storage_item_links WHERE user_id=? AND kind='checkpoint' AND subject_id=?").all(conversation.user_id,recoveryCheckpoint.jobId))await this.restoreStorage(conversation.user_id,String(link.item_id),'item');
      }
      const recoveredPrompt = handoff + withTaskRecoveryPrompt(prompt, recoveryCheckpoint) + this.db.workflows.instructions(jobId);
      const storedCapabilities = this.db.getConversationOptionalCapabilities(conversationId);
      const projectTextTools = Boolean(project && this.db.projectTextToolsEnabled(project));
      const optionalCapabilities = resolveProjectTextCapabilities(storedCapabilities,
        projectTextTools || !storedCapabilities ? [...this.db.listUserMessageContents(conversationId), prompt] : [prompt], projectTextTools);
      this.db.setConversationOptionalCapabilities(conversationId, optionalCapabilities);
      this.db.updateJob(jobId, "running");
      this.db.updateConversation(conversationId, { status: "running" });
      const executionBoundaryLabel = engine === "claude" ? "正在 Claude Code 隔离环境中处理（严格日本出口）" : remoteWorkerId
        ? "正在远程电脑上以本机用户高权限处理（非隔离）"
        : hostRoot
        ? "正在 CODEX_WEB 服务器上以 root 高权限处理（非隔离）"
        : taskPolicy.isolated
        ? "正在受限容器的离线隔离模式中处理"
        : "正在受限容器工作区中处理";
      this.publish(jobId, "status", { status: "running", label: executionBoundaryLabel });

      const attachments = this.attachmentContext(uploads, workspace, agentWorkspace, hostRoot);
      const imageInputDecision = engine !== "codex" ? { ...decideImageInput(attachments), preload: false } : decideImageInput(attachments);
      const choiceInstructions = engine === "codex" ? finalChoiceInstructions(jobId) : "";
      const baseEffectivePrompt = buildAgentTurnPrompt({
        managedWebDelivery: Boolean(remoteWorkerId),
        storageLifecycleEnabled: Boolean(this.config.storageLifecycleEnabled && !remoteWorkerId),
        userPrompt: recoveredPrompt + paraJobPrompt(this.db.sqlite, jobId) + choiceInstructions,
        attachments,
        personalContext,
        runtimeWarning: !hostRoot && !pythonRuntime.ready
          ? "共享 Python 尚未初始化；如本轮需要 Python 或第三方包，请说明需要管理员先初始化，勿修改系统 Python。"
          : undefined,
        capabilityRoutingHint: optionalCapabilities.remotePlugin ? buildOptionalCapabilityRoutingHint(prompt) : undefined,
        isolationReason: !hostRoot && !remoteWorkerId && taskPolicy.isolated ? taskPolicy.reason : undefined,
        imageInputDecision,
      });
      const remoteUnifiedContext = Boolean(remoteWorkerId && project && this.remoteWorkers.supportsAgentTurnContext(project.executor_id));
      const remoteDynamicWait = Boolean(remoteWorkerId && project && this.remoteWorkers.supportsDynamicWaitTool(project.executor_id));
      const legacyWaitInstructions = Boolean(automation && remoteWorkerId && !remoteDynamicWait && !conversation.codex_thread_id);
      const effectivePrompt = appendWaitAutomationInstructions(baseEffectivePrompt, legacyWaitInstructions);
      const continuationEffectivePrompt = buildAgentTurnPrompt({
        managedWebDelivery: Boolean(remoteWorkerId),
        storageLifecycleEnabled: Boolean(this.config.storageLifecycleEnabled && !remoteWorkerId),
        userPrompt: withTaskRecoveryPrompt(capacityRetryPrompt(prompt, true, attemptState.retryKind), recoveryCheckpoint, true) + this.db.workflows.instructions(jobId) + choiceInstructions,
        attachments: [],
        personalContext,
        runtimeWarning: !hostRoot && !pythonRuntime.ready
          ? "共享 Python 尚未初始化；如本轮需要 Python 或第三方包，请说明需要管理员先初始化，勿修改系统 Python。"
          : undefined,
        capabilityRoutingHint: optionalCapabilities.remotePlugin ? buildOptionalCapabilityRoutingHint(prompt) : undefined,
        isolationReason: !hostRoot && !remoteWorkerId && taskPolicy.isolated ? taskPolicy.reason : undefined,
      });
      const selectedImagePaths = imageInputDecision.preload
        ? uploads.filter((file) => isSupportedImageAttachment(file.original_name, file.mime_type))
        : [];
      const request: TenantWorkerRunRequest = {
        jobId,
        userId: conversation.user_id,
        conversationId,
        projectRoot: this.config.projectRoot,
        projectDirectory: project && !hostRoot
          ? assertTenantProjectRoot(tenant, project.root_path)
          : tenant.library,
        pythonRuntimeRoot: this.config.pythonRuntimeRoot,
        tenantRoot: tenant.root,
        workspace,
        runtimeRoot,
        codexHome: tenant.codexHome,
        codexThreadId: engine === "codex" ? nativeThreadId : null,
        effectivePrompt,
        imagePaths: selectedImagePaths
          .map((file) => resolveInside(workspace, file.relative_path)),
        selection,
        networkAccessEnabled: taskPolicy.networkAccessEnabled,
        webSearchMode: taskPolicy.isolated ? "cached" : "live",
        codexWindowsSandbox: this.config.codexWindowsSandbox,
        optionalCapabilities,
        automation,
      };
      const hostRequest: HostRootRunRequest = {
        jobId,
        workflowEpoch: this.db.workflows.assertJob(jobId).epoch,
        userId: conversation.user_id,
        conversationId,
        projectRoot: conversation.project_id
          ? this.db.getProjectForUser(conversation.project_id, conversation.user_id)?.root_path ?? this.config.hostKnowledgeRoot
          : this.config.hostKnowledgeRoot,
        codexThreadId: engine === "codex" ? nativeThreadId : null,
        agentSessionId: engine !== "codex" ? nativeThreadId : undefined,
        agentAccountId: engine !== "codex" ? engineAccountId : undefined,
        effectivePrompt,
        imageRelativePaths: selectedImagePaths
          .map((file) => file.relative_path),
        selection,
        optionalCapabilities,
        accountSkills,
        automation,
      };
      let remoteThreadId = nativeThreadId;
      const stageFeedback = engine === "antigravity" ? createAntigravityStageFeedback() : null;
      const streamTrial = streamTrialForTurn(this.db.sqlite, conversation.user_id, conversationId);
      const persistenceCallbacks = {
        onThreadStarted: (threadId: string) => {
          // Synchronizing the thread prevents accidental duplicate thread creation. It does
          // not make a started turn or its external side effects safe to replay.
          executionObserved = true;
          recordEngineNativeId(this.db.sqlite, binding.session.id, threadId);
          if (engine === "codex") { request.codexThreadId = threadId; hostRequest.codexThreadId = threadId; }
          else hostRequest.agentSessionId = threadId;
          remoteThreadId = threadId;
          // The read-only Remote observer can publish a brand-new thread a few
          // milliseconds before this controlled run reports thread_started.
          // Claiming atomically merges that observer placeholder and prevents a
          // second visible conversation for the same project/thread.
          if (engine === "codex") this.db.claimCodexThreadForConversation(conversationId, threadId);
          const latest = this.db.getConversation(conversationId);
          if (engine === "codex" && remoteWorkerId && latest && latest.title_source !== "default") {
            void this.remoteWorkers.renameThread(remoteWorkerId, threadId, latest.title).catch(() => undefined);
          }
        },
        onContextUsage: (usage: ContextTokenUsage) => {
          executionObserved = true;
          this.db.setConversationContextUsage(conversationId, usage);
        },
        onQuotaUsage: (usage: CodexQuotaUsage, observedAt?: string) => {
          executionObserved = true;
          this.db.setConversationCodexQuota(conversationId, usage, observedAt);
          if (!remoteWorkerId && project) this.remoteWorkers.emit("quota_usage", { executorId: project.executor_id });
        },
        onProgress: (payload: unknown, callbackFeedback?: unknown) => {
          executionObserved = true;
          if (isMeaningfulExecutionProgress(payload)) capacityAttemptHadProgress = true;
          if (containsPersonalContext(payload)) return;
          const feedback = callbackFeedback;
          if (feedback) this.publish(jobId, "progress", feedback);
          if (payload && typeof payload === "object" && "kind" in payload && payload.kind === "input_accepted") {
            const accepted = payload as { threadId?: string; turnId?: string };
            if (attemptState && accepted.threadId === remoteThreadId && typeof accepted.turnId === "string") {
              if (remoteWorkerId && project && engine === "codex") {
                if (this.db.recordRemoteControlledTurn(jobId, project.executor_id, accepted.threadId, accepted.turnId)) {
                  this.remoteWorkers.emit("thread_lifecycle", { conversationId });
                }
              }
              attemptState.acceptedTurnId = accepted.turnId;
              attemptState.continuation = true;
              if (personalContextSnapshot) {
                attemptState.contextRevision = personalContextSnapshot.revision;
                this.db.setConversationPersonalContextRevision(conversationId, personalContextSnapshot.revision);
                this.db.recordPersonalContextReceipt(jobId, personalContextSnapshot.revision, personalContextSnapshot.fingerprint);
              }
              this.db.saveJobAttemptState(jobId, attemptState);
              if (this.db.sqlite.prepare("SELECT 1 FROM jobs j JOIN messages m ON m.id=j.message_id WHERE j.id=? AND m.voice_delivery IS NOT NULL").get(jobId)) this.publish(jobId, "status", { status: "running", inputAccepted: true, label: "线程已接收，正在执行" });
            }
            return;
          }
          if (payload && typeof payload === "object" && "kind" in payload && payload.kind === "error") {
            const event = payload as { label?: string; detail?: string; message?: string };
            for (const value of [event.label, event.detail, event.message]) if (value) reportedErrors.add(value);
          }
          this.publish(jobId, "progress", payload, streamTrial);
        },
      };
      const durable = (kind: DurableJobCallback['kind'], data: unknown, feedback?: unknown): DurableJobCallback => ({
        kind, data, feedback, observedAt: new Date().toISOString(), sessionId: binding.session.id, engine, executorId,
        contextRevision: personalContextSnapshot?.revision, contextFingerprint: personalContextSnapshot?.fingerprint,
      });
      const callbacks = {
        onThreadStarted: (threadId: string) => {
          executionObserved = true;
          eventQueue.enqueue(() => persistenceCallbacks.onThreadStarted(threadId), durable("thread", threadId));
        },
        onContextUsage: (usage: ContextTokenUsage) => {
          executionObserved = true;
          eventQueue.enqueue(() => persistenceCallbacks.onContextUsage(usage), durable("context", usage));
        },
        onQuotaUsage: (usage: CodexQuotaUsage) => {
          executionObserved = true;
          const event = durable("quota", usage);
          eventQueue.enqueue(() => persistenceCallbacks.onQuotaUsage(usage, event.observedAt), event);
        },
        onProgress: (payload: unknown) => {
          executionObserved = true;
          if (containsPersonalContext(payload)) return;
          if (isMeaningfulExecutionProgress(payload)) capacityAttemptHadProgress = true;
          const feedback = stageFeedback?.(payload);
          eventQueue.enqueue(() => persistenceCallbacks.onProgress(payload, feedback), durable("progress", payload, feedback));
        },
      };
      if (!remoteWorkerId && engine === "codex") {
        const codexEgress = await selectCodexEgress({ signal: controller.signal });
        request.codexEgressKind = codexEgress.kind;
        hostRequest.codexEgressKind = codexEgress.kind;
        if (codexEgress.kind === "backup") {
          this.publish(jobId, "progress", {
            kind: "status",
            status: "warning",
            label: CODEX_EGRESS_FALLBACK_NOTICE,
          });
        }
      }
      const rawFinalResponse = await runWithTransientRetries(async (retryAttempt) => {
        capacityAttemptHadProgress = false;
        const continuationAttempt = capacityContinuationRequired;
        const attemptUserPrompt = withTaskRecoveryPrompt(capacityRetryPrompt(prompt, continuationAttempt, attemptState?.retryKind), recoveryCheckpoint, continuationAttempt);
        const attemptEffectivePrompt = continuationAttempt ? continuationEffectivePrompt : effectivePrompt;
        const attemptRemotePrompt = appendPersonalContextToUserPrompt((continuationAttempt ? "" : handoff) + attemptUserPrompt + (continuationAttempt ? "" : paraJobPrompt(this.db.sqlite, jobId)) + this.db.workflows.instructions(jobId), personalContext) + choiceInstructions;
        const attemptUploads = continuationAttempt ? [] : uploads;
        request.effectivePrompt = attemptEffectivePrompt;
        request.imagePaths = continuationAttempt ? [] : selectedImagePaths
          .map((file) => resolveInside(workspace, file.relative_path));
        hostRequest.effectivePrompt = attemptEffectivePrompt;
        hostRequest.imageRelativePaths = continuationAttempt ? [] : selectedImagePaths
          .map((file) => file.relative_path);
        if (retryAttempt > 0) {
          this.publish(jobId, "progress", { kind: "retry", label: `正在进行第 ${retryAttempt} 次连接重试` });
        }
        if (remoteWorkerId && project) {
          if (!options.resumeRemote && engine === "codex") {
            this.db.registerRemoteExecutionInput(jobId, attemptRemotePrompt);
            this.db.registerRemoteExecutionInput(jobId, appendWaitAutomationInstructions(attemptRemotePrompt, continuationAttempt ? false : legacyWaitInstructions));
          }
          const result = await eventQueue.waitFor(options.resumeRemote
            ? this.remoteWorkers.resume(jobId, remoteWorkerId, callbacks)
            : this.remoteWorkers.run(remoteWorkerId, {
            jobId,
            conversationId,
            projectRoot: project.root_path,
            codexThreadId: engine === "codex" ? remoteThreadId : null,
            ...(engine !== "codex" ? { agentSessionId: remoteThreadId, agentAccountId: engineAccountId } : {}),
            prompt: appendWaitAutomationInstructions(attemptRemotePrompt, continuationAttempt ? false : legacyWaitInstructions),
            selection,
            optionalCapabilities,
            ...(this.remoteWorkers.supportsAccountSkills(project.executor_id) ? { accountSkills } : {}),
            automation: automation ? {
              token: automation.token,
              ...(remoteDynamicWait ? { dynamicTool: true as const } : {}),
            } : undefined,
            ...(remoteUnifiedContext ? {
              turnContext: {
                version: 1 as const,
                userPrompt: attemptRemotePrompt,
                imageInput: !continuationAttempt && imageInputDecision.preload ? "preload" as const : "none" as const,
              },
            } : {}),
          }, attemptUploads.map((row) => ({ row, absolutePath: resolveInside(workspace, row.relative_path) })), callbacks));
          remoteDelivery = result.delivery;
          if (result.delivery) executionObserved = true;
          remoteArtifacts = result.delivery?.manifest?.files.map(f => ({ ...f, id: "", tempPath: "" })) ?? result.artifacts;
          remoteOmittedArtifacts = result.omittedArtifacts;
          return result.finalResponse;
        }
        if (hostRoot) return eventQueue.waitFor(this.hostWorkerClient.run(hostRequest, callbacks));
        if (this.workerClient) return eventQueue.waitFor(this.workerClient.run(request, callbacks));
        if (this.config.taskMemoryGuard) throw taskMemoryError("MEMORY_GUARD_UNAVAILABLE");
        const execution = startTenantTurn(request, { signal: controller.signal, ...callbacks });
        this.directExecutions.set(jobId, execution);
        try { return await eventQueue.waitFor(execution.result); }
        finally { if (this.directExecutions.get(jobId) === execution) this.directExecutions.delete(jobId); }
      }, {
        signal: controller.signal,
        // Capacity waits are persisted and release the worker. Only pre-execution
        // transport failures may retry inside this invocation.
        canRetry: (error) => engine === "codex" && !isModelCapacityError(error) && !executionObserved && !isUpstreamRoutingError(error) && !taskMemoryErrorCode(error) && !(error instanceof ExecutionUncertainError),
        onRetry: ({ attempt, maxAttempts, delayMs }) => {
          this.publish(jobId, "status", { status: "retrying", label: "上游连接短暂中断，正在自动重试",
            retryAttempt: attempt, retryMaxAttempts: maxAttempts, retryDelaySeconds: delayMs / 1000,
            retryAt: new Date(Date.now() + delayMs).toISOString() });
        },
      });

      controller.signal.throwIfAborted();
      await retrySqliteWrite(this.db.sqlite, () => this.publish(jobId, "status", { status: "running", label: "正在校验并原子登记结果" }));
      const messageId = newId();
      const createdAt = new Date().toISOString();
      const { message, finalChoice, fileSources, selectedSlots } = this.prepareAnswer(
        conversationId, jobId, engine === "codex", messageId, createdAt, rawFinalResponse, remoteArtifacts, remoteOmittedArtifacts);
      if (!remoteWorkerId) {
        const after = await snapshotDeliverables(workspace);
        let hasExplicitImageOutput = false;
        for (const [relativePath, fingerprint] of after) {
          if (before.get(relativePath) === fingerprint) continue;
          const portablePath = normalizeStoredRelativePath(relativePath);
          const absolute = resolveInside(workspace, portablePath);
          const stat = await fs.promises.stat(absolute);
          const mimeType = guessMime(relativePath);
          if (mimeType.startsWith("image/")) hasExplicitImageOutput = true;
          const fileId = newId();
          const storedPath = path.posix.join("deliverables", fileId, path.basename(portablePath));
          const file: FileRow = {
            id: fileId, conversation_id: conversationId, message_id: messageId,
            original_name: path.basename(portablePath), relative_path: storedPath,
            mime_type: mimeType, size: stat.size, kind: "output", created_at: createdAt,
          };
          fileSources.push({ row: file, sourcePath: absolute });
        }
        // The built-in image generator writes to CODEX_HOME/generated_images and tells
        // the model that the image is already visible. Codex Web messages are persisted
        // from text plus registered files, so collect thread-owned images when the agent
        // did not explicitly copy an image into outputs/ itself.
        const generatedImageThreadId = request.codexThreadId;
        if (engine === "codex" && !hasExplicitImageOutput && generatedImageThreadId) {
          const baseline = generatedImagesBeforeThreadId === generatedImageThreadId
            ? generatedImagesBefore
            : new Map<string, string>();
          const generatedImagesAfter = await snapshotGeneratedImages(localCodexHome, generatedImageThreadId);
          const newGeneratedImages = [...generatedImagesAfter]
            .filter(([fileName, fingerprint]) => baseline.get(fileName) !== fingerprint);
          for (const [index, [fileName]] of newGeneratedImages.entries()) {
            const absolute = resolveGeneratedImage(localCodexHome, generatedImageThreadId, fileName);
            const stat = await fs.promises.lstat(absolute);
            if (!stat.isFile() || stat.isSymbolicLink()) continue;
            const extension = path.extname(fileName).toLowerCase();
            const originalName = newGeneratedImages.length === 1
              ? `AI生成图片${extension}`
              : `AI生成图片-${index + 1}${extension}`;
            const fileId = newId();
            const storedPath = path.posix.join("deliverables", fileId, originalName);
            fileSources.push({ row: {
              id: fileId, conversation_id: conversationId, message_id: messageId,
              original_name: originalName, relative_path: storedPath,
              mime_type: guessMime(fileName), size: stat.size, kind: "output", created_at: createdAt,
            }, sourcePath: absolute });
          }
        }
      }
      const stagedPayload: JobFinalizationPayload = { message, finalChoice: finalChoice.binding, files: fileSources.map(({ row }) => row),
        ...(personalContextSnapshot ? { personalContextRevision: personalContextSnapshot.revision, personalContextFingerprint: personalContextSnapshot.fingerprint } : {}) };
      const delivery = remoteDelivery;
      if (remoteWorkerId && delivery?.manifest && (selectedSlots.length || delivery.progress.state !== "ready")) {
        controller.signal.throwIfAborted();
        await retrySqliteWrite(this.db.sqlite, () => this.remoteWorkers.results.register(remoteWorkerId, delivery, stagedPayload, selectedSlots));
        this.remoteWorkers.release(jobId);
        return;
      }
      await retrySqliteWrite(this.db.sqlite, () => this.db.stageJobFinalization(jobId, stagedPayload));
      const readyPayload = { ...await prepareJobFinalization(this.config.dataRoot, jobId, message, fileSources), finalChoice: finalChoice.binding,
        ...(personalContextSnapshot ? { personalContextRevision: personalContextSnapshot.revision, personalContextFingerprint: personalContextSnapshot.fingerprint } : {}) };
      await retrySqliteWrite(this.db.sqlite, () => this.db.markJobFilesReady(jobId, readyPayload));
      await retrySqliteWrite(this.db.sqlite, () => this.db.finalizeJob(jobId, conversationId, readyPayload));
      await this.publishJobResult(jobId, messageId);
      if (remoteWorkerId) this.remoteWorkers.release(jobId);
      await cleanupFinalizationDirectory(this.config.dataRoot, jobId).catch((error) => {
        console.warn("Finalization staging cleanup failed", error instanceof Error ? error.message : error);
      });
    } catch (error) {
      if (error instanceof RemoteReceiptPending && !controller.signal.aborted
        && await retrySqliteWrite(this.db.sqlite, () => this.remoteWorkers.results.waitForReceipt(error.workerId, jobId, error.deliveryId))) {
        this.remoteWorkers.release(jobId);
        return;
      }
      if(error instanceof ExecutionUncertainError)this.db.workflows.executionUncertain(jobId,error.message);
      const errorMessage = error instanceof Error ? error.message : "Agent 任务失败";
      const committed = this.db.getJob(jobId);
      if (committed?.status === "delivering") {
        this.remoteWorkers.release(jobId);
        return;
      }
      if (committed?.status === "completed" && ["db_committed", "published"].includes(committed.finalization_state)) {
        // The message/files are already durable. Keep the recovery journal and
        // retry only publication in the background, never the model or tools.
        await retrySqliteWrite(this.db.sqlite, () => this.db.failJobFinalization(jobId, errorMessage)).catch(() => undefined);
        console.warn("Committed Job publication deferred", { jobId, error: errorMessage });
        this.remoteWorkers.release(jobId);
        return;
      }
      const resourceCode = taskMemoryErrorCode(error);
      if (!controller.signal.aborted && !executionObserved && attemptState
        && (resourceCode === "MEMORY_WAIT" || resourceCode === "MEMORY_GUARD_UNAVAILABLE")) {
        attemptState.resourceWait = resourceCode;
        attemptState.nextAttemptAt = new Date(Date.now() + TASK_MEMORY_POLL_MS).toISOString();
        if (this.db.deferJobForMemory(jobId, attemptState)) {
          this.publish(jobId, "status", { status: "queued", label: errorMessage, resourceCode });
          return;
        }
      }
      const routingFailure = isUpstreamRoutingError(error);
      if (!routingFailure && !controller.signal.aborted && !reportedErrors.has(errorMessage)) {
        try { this.publish(jobId, "progress", { kind: "error", label: errorMessage }); }
        catch { /* Preserve terminal handling if the event store is unavailable. */ }
      }
      const continuationRequired = Boolean(attemptState?.continuation || attemptState?.acceptedTurnId || capacityAttemptHadProgress);
      const canContinueRouting = !continuationRequired || Boolean(this.db.getConversation(conversationId)?.codex_thread_id);
      if (engine === "codex" && !controller.signal.aborted && !resourceCode && attemptState
        && (isModelCapacityError(error) || (routingFailure && canContinueRouting))) {
        const now = Date.now();
        attemptState.retryKind = routingFailure ? "routing" : "capacity";
        attemptState.capacityStartedAt ??= now;
        const delayMs = modelCapacityRetryDelayMs(attemptState.retries, now - attemptState.capacityStartedAt);
        attemptState.retries += 1;
        attemptState.nextAttemptAt = new Date(now + delayMs).toISOString();
        capacityContinuationRequired = continuationRequired;
        attemptState.continuation = capacityContinuationRequired;
        if (await retrySqliteWrite(this.db.sqlite, () => routingFailure
          ? this.db.deferJobForRetry(jobId, attemptState!) : this.db.deferJobForCapacity(jobId, attemptState!))) {
          this.remoteWorkers.release(jobId);
          this.publish(jobId, "progress", { kind: "retry", label: `${routingFailure ? "上游路由连接暂时不可用" : "容量不足"}，已保存进度，将在 ${retryDelayLabel(delayMs)} 后继续`,
            retryAttempt: attemptState.retries, retryAt: attemptState.nextAttemptAt });
          return;
        }
      }
      if (routingFailure && !controller.signal.aborted && !reportedErrors.has(errorMessage)) {
        try { this.publish(jobId, "progress", { kind: "error", label: errorMessage }); }
        catch { /* Preserve terminal handling if the event store is unavailable. */ }
      }
      const cancelled = controller.signal.aborted;
      const interrupted = !cancelled && error instanceof Error && (
        error.name === "TurnInterruptedError"
        || (executionObserved && isConnectionInterruptionError(error))
      );
      const message = cancelled
        ? "任务已停止"
        : interrupted
        ? "连接在本轮开始后中断。为避免重复执行命令或外部副作用，系统没有整轮重试；请确认现场状态后再继续。"
        : error instanceof Error ? error.message : "Agent 任务失败";
      try {
        await retrySqliteWrite(this.db.sqlite, () => this.db.finishJob(jobId, conversationId, cancelled ? "cancelled" : interrupted ? "interrupted" : "failed", message,
          interrupted ? `本轮已经开始执行，但随后连接中断。为避免重复产生副作用，系统没有自动重放。\n\n${message}` : undefined));
      } catch (terminalError) {
        console.error("Job terminal state could not be persisted", { jobId, error: terminalError instanceof Error ? terminalError.message : "unknown" });
      }
      this.remoteWorkers.release(jobId);
      try {
        this.publish(jobId, cancelled ? "done" : "failed", { status: cancelled ? "cancelled" : interrupted ? "interrupted" : "failed", message, ...(resourceCode ? { resourceCode } : {}) });
      } catch {
        // The database may already be unavailable; the service must stay alive for recovery and diagnostics.
      }
    } finally {
      if(engine==='antigravity' && executionObserved && this.config.storageLifecycleEnabled){
        await retrySqliteWrite(this.db.sqlite,()=>{
          const s=this.db.sqlite.prepare("SELECT s.*,c.user_id FROM agent_job_sessions a JOIN agent_engine_sessions s ON s.id=a.session_id JOIN conversations c ON c.id=s.conversation_id WHERE a.job_id=? AND s.executor_id='local-host'").get(jobId);
          if(s?.native_id){const catalog=new StorageCatalog(this.db.sqlite);for(const item of catalog.linked(String(s.user_id),'agy-native',`${s.account_id}:${s.native_id}`))catalog.touch(item.user_id,item.id,'resume');}
        }).catch(()=>console.warn("AGY storage usage recording deferred", {jobId}));
      }
      eventQueue.close();
      this.abortControllers.delete(jobId);
      this.directExecutions.delete(jobId);
      if (runtimeRoot && this.db.getJob(jobId)?.status !== "queued") cleanupJobRuntime(runtimeRoot);
      try { cleanupOwnedStagingDirectory(this.config.dataRoot, "remote-worker-staging", jobId); }
      catch { /* Staging cleanup must not mask the job result. */ }
      if(executionExitUncertain)await retrySqliteWrite(this.db.sqlite, () => this.db.workflows.executionUncertain(jobId,"执行事件持久化失败，需核验实际执行退出"));
      await retrySqliteWrite(this.db.sqlite, () => this.db.workflows.settled(jobId));
    }
  }

  recoverDurableCallbacks(): { recovered: number; retained: number } {
    return recoverJobCallbacks(this.db, this.config.dataRoot, jobId => this.abortControllers.has(jobId));
  }

  recoverRemoteJobs(): Promise<void> {
    const recoveries: Promise<void>[] = [];
    for (const job of this.db.listRunningJobs()) {
      const conversation = this.db.getConversation(job.conversation_id);
      const project = conversation?.project_id ? this.db.getProjectForUser(conversation.project_id, conversation.user_id) : undefined;
      if (!conversation || !project || !workerIdFromExecutor(project.executor_id) || !job.message_id) continue;
      const message = this.db.getMessage(job.message_id);
      if (!message) continue;
      const running = activeJobSelection(this.db.sqlite, job);
      const selection: AgentSelection = {
        model: running.agent_model ?? "gpt-5.6-sol",
        reasoningEffort: (running.reasoning_effort ?? "high") as AgentSelection["reasoningEffort"],
      };
      recoveries.push(this.run(job.id, conversation.id, message.content, this.db.listFilesForMessage(message.id), selection, { resumeRemote: true }));
    }
    return Promise.allSettled(recoveries).then(() => undefined);
  }

  // A delayed, authenticated execution receipt may populate only its own
  // waiting message. This path never creates an execution or a model session.
  receiveLateResult(workerId: string, offer: ResultOffer, messageId: string): void {
    const job = this.db.getJob(offer.jobId);
    const previous = this.db.getMessage(messageId);
    if (!offer.manifest || !job || job.status !== "delivering" || !previous || previous.conversation_id !== job.conversation_id) return;
    const { message, finalChoice, fileSources, selectedSlots } = this.prepareAnswer(job.conversation_id, job.id,
      engineForModel(job.agent_model ?? "") === "codex", messageId, previous.created_at, offer.manifest.finalResponse,
      offer.manifest.files.map(f => ({ ...f, id: "", tempPath: "" })), offer.manifest.omittedArtifacts);
    this.remoteWorkers.results.register(workerId, offer,
      { message, finalChoice: finalChoice.binding, files: fileSources.map(source => source.row) }, selectedSlots);
  }

  private prepareAnswer(conversationId: string, jobId: string, isCodex: boolean, messageId: string, createdAt: string,
    rawFinalResponse: string, remoteArtifacts: StoredArtifact[], remoteOmittedArtifacts: NonNullable<Extract<TenantWorkerEvent, { type: "completed" }>["omittedArtifacts"]>) {
    const conversation = this.db.getConversation(conversationId);
    if (!conversation) throw new Error("会话不存在");
    const finalResponse = stripPersonalContext(
      (conversation.title_source === "ai" ? extractLeakedAutoTitleAnswer(rawFinalResponse, true) : null)
        ?? rawFinalResponse,
    );
    const finalChoice = isCodex ? readFinalChoiceBinding(this.db, jobId, conversationId, finalResponse) : { content: finalResponse };
    const remoteArtifactCandidates = remoteArtifacts.map((artifact) => ({
      artifact,
      deliveryName: remoteArtifactDeliveryName(artifact.name),
    }));
    const rejectedRemoteArtifacts = remoteArtifactCandidates.filter((item) => !item.deliveryName);
    const omissionItems = [
      ...remoteOmittedArtifacts.map((item) => `${item.path}（${remoteOmissionReason(item.reason)}）`),
      ...rejectedRemoteArtifacts.map(({ artifact }) => `${remoteArtifactDisplayName(artifact.name)}（隐藏或异常文件名不允许交付）`),
    ];
    const omissionNotice = omissionItems.length > 0
      ? `\n\n> Remote Worker 结果文件提示：${omissionItems.join("；")}`
      : "";
    const answer = omissionItems.length
      ? finalChoice.content.replace(/^\s*\[[^\]]+\]\(#pp-status-success\)/, "[部分完成](#pp-status-pending)") : finalChoice.content;
    const safeFinalResponse = sanitizeAgentMarkdown(`${answer}${omissionNotice}`, this.db.listFiles(conversationId));
    const message = {
      id: messageId,
      conversation_id: conversationId,
      role: "assistant" as const,
      content: safeFinalResponse || "任务已完成。",
      created_at: createdAt,
    };
    const fileSources: FinalizationFileSource[] = [];
    const selectedSlots: Array<string | null> = [];
    for (const { artifact, deliveryName } of remoteArtifactCandidates) {
      if (!deliveryName) { selectedSlots.push(null); continue; }
      const fileId = newId();
      selectedSlots.push(fileId);
      const storedPath = path.posix.join("deliverables", fileId, deliveryName);
      fileSources.push({ row: {
        id: fileId, conversation_id: conversationId, message_id: messageId,
        original_name: deliveryName, relative_path: storedPath, mime_type: artifact.mimeType,
        size: artifact.size, sha256: artifact.sha256, kind: "output", created_at: createdAt,
      }, sourcePath: artifact.tempPath, expectedSha256: artifact.sha256 });
    }
    return { message, finalChoice, fileSources, selectedSlots };
  }

  private hostWorkspace(userId: string, conversationId: string): string {
    return path.join(this.config.hostTenantRoot, userId, "conversations", conversationId);
  }

  private attachmentContext(uploads: FileRow[], workspace: string, agentWorkspace: string, hostRoot: boolean): AgentAttachmentContext[] {
    return uploads.map((file) => ({
      name: file.original_name,
      mimeType: file.mime_type,
      path: hostRoot
        ? resolveInside(agentWorkspace, file.relative_path)
        : resolveInside(workspace, file.relative_path),
    }));
  }
}

function parseFinalizationPayload(value: string | null): JobFinalizationPayload | null {
  if (!value) return null;
  try {
    const payload = JSON.parse(value) as JobFinalizationPayload;
    if (!payload || typeof payload !== "object" || !payload.message || !Array.isArray(payload.files)) return null;
    if (typeof payload.message.id !== "string" || typeof payload.message.conversation_id !== "string" || payload.message.role !== "assistant") return null;
    if (payload.personalContextRevision !== undefined && (!Number.isSafeInteger(payload.personalContextRevision) || payload.personalContextRevision < 0)) return null;
    if (payload.files.some((file) => !file || typeof file.id !== "string" || typeof file.relative_path !== "string" || file.kind !== "output")) return null;
    return payload;
  } catch { return null; }
}

export function summarizeEvent(event: ThreadEvent): unknown | null {
  if (event.type === "error") return isModelCapacityError(event.message)
    ? { kind: "error", label: event.message }
    : isRetryableUpstreamError(event.message)
    ? { kind: "status", status: "retrying", label: "上游连接短暂中断，正在自动重试" }
    : { kind: "error", label: event.message };
  if (event.type === "turn.started") return { kind: "status", label: "已开始分析" };
  if (event.type === "turn.completed") return { kind: "status", label: "工作已完成，正在整理结果" };
  if (event.type !== "item.started" && event.type !== "item.updated" && event.type !== "item.completed") return null;
  const item = event.item;
  if (item.type === "reasoning") {
    const summary = sanitizeAgentMarkdown(item.text).trim();
    return summary ? { kind: "reasoning", label: "模型思路摘要", detail: summary } : null;
  }
  if (item.type === "command_execution") {
    const detail = item.command;
    return {
      kind: "command",
      label: commandProgressLabel(item.command, item.status),
      detail,
    };
  }
  if (item.type === "file_change") return { kind: "file", label: "已更新文件", files: item.changes.map((change) => change.path) };
  if (item.type === "web_search") return { kind: "search", label: "正在搜索资料", detail: item.query };
  if (item.type === "mcp_tool_call") return { kind: "tool", label: `正在使用 ${item.server}`, detail: item.tool };
  if (item.type === "todo_list") return { kind: "todo", label: "任务计划已更新", items: item.items };
  if (item.type === "error") return isModelCapacityError(item.message)
    ? { kind: "error", label: item.message }
    : isRetryableUpstreamError(item.message)
    ? { kind: "status", status: "retrying", label: "上游连接短暂中断，正在自动重试" }
    : { kind: "error", label: item.message };
  if (item.type === "agent_message" && event.type === "item.completed") {
    const detail = sanitizeAgentMarkdown(item.text).trim();
    return detail ? { kind: "update", label: "阶段反馈", detail } : null;
  }
  return null;
}

function commandProgressLabel(command: string, status: "in_progress" | "completed" | "failed"): string {
  const running = status === "in_progress";
  if (status === "failed") return "本机步骤执行失败，正在调整";
  const presentationQa = /&\s+[^;\r\n]*(?:slides_test|create_montage|render_slides)\.(?:py|mjs)/i.test(command)
    || /run-python-task\.(?:ps1|sh)[^;\r\n]*(?:-Script|--script)\s+[^;\r\n]*(?:slides_test|create_montage|render_slides)\.(?:py|mjs)/i.test(command);
  if (presentationQa) return running ? "正在检查演示文稿质量" : "演示文稿质量检查完成";
  if (/\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|lint)|\bpytest\b|\bnode\s+--test\b|\bslides_test\b/i.test(command)) {
    return running ? "正在运行质量验证" : "质量验证完成";
  }
  if (/\b(?:npm|pnpm|yarn)\s+(?:run\s+)?build\b|\btsc\b|build[_-]?(?:ppt|doc|report)|render/i.test(command)) {
    return running ? "正在生成或渲染结果" : "结果生成或渲染完成";
  }
  if (/\b(?:rg|Select-String|Get-Content|type)\b/i.test(command)) {
    return running ? "正在读取并核对资料" : "资料读取与核对完成";
  }
  if (/\b(?:npm|pnpm|yarn|pip|uv)\s+(?:install|add|sync)\b/i.test(command)) {
    return running ? "正在准备所需工具" : "所需工具准备完成";
  }
  if (/\b(?:python|node)(?:\.exe)?\b|\.py\b|\.mjs\b/i.test(command)) {
    return running ? "正在处理数据或生成内容" : "数据与内容处理完成";
  }
  if (/\b(?:Get-ChildItem|Test-Path|git\s+(?:status|diff))\b/i.test(command)) {
    return running ? "正在检查文件与工作区" : "文件与工作区检查完成";
  }
  return running ? "正在执行本机处理步骤" : "本机处理步骤完成";
}

function remoteOmissionReason(reason: NonNullable<Extract<TenantWorkerEvent, { type: "completed" }>["omittedArtifacts"]>[number]["reason"]): string {
  return ({
    count_limit: "超过本轮自动回传数量上限，不限制本机生成或保存文件",
    outside_project: "路径不在项目根目录内",
    missing: "完成时文件已不存在",
    not_file: "目标不是普通文件",
    too_large: "超过单文件 2 GiB 上限",
    total_size_limit: "超过单轮结果累计 8 GiB 上限，可点击文件链接按需取回",
    manifest_limit: "其余省略项已合并计数",
  })[reason];
}

export function remoteArtifactDeliveryName(name: string): string | null {
  const normalized = normalizeStoredRelativePath(name);
  const deliveryName = path.posix.basename(normalized);
  if (!deliveryName || deliveryName.startsWith(".") || /[\u0000-\u001f\u007f]/.test(deliveryName)) return null;
  const probeId = "00000000-0000-4000-8000-000000000000";
  return isPersistedDeliverablePath(path.posix.join("deliverables", probeId, deliveryName)) ? deliveryName : null;
}

function remoteArtifactDisplayName(name: string): string {
  return normalizeStoredRelativePath(name).replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 200) || "未命名文件";
}

function guessMime(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  return ({
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
    ".gif": "image/gif", ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".markdown": "text/markdown",
    ".csv": "text/csv", ".json": "application/json", ".html": "text/html", ".htm": "text/html",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  } as Record<string, string>)[extension] ?? "application/octet-stream";
}
