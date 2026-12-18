import { conversationInputReceipt } from "./conversation-input-receipt.js";
import { ExpiredSteerTarget, matchesSteerReceipt, pendingOwnerMatches, pendingSteerDestination } from "./pending-steer-target.js";
import {matchesDraftReceipt} from "../src/draft-submit.js";
import { clientDocument } from './client-revision.js';
import { currentFinalChoices, sendFinalChoice, FinalChoiceExpired } from "./final-choices.js";
import { publicStreamEvent, type StreamTrial } from "./job-event-stream.js";
import { geminiSteerReceipt } from "./gemini-steering-delivery.js";
import { personalMemoryConfigured } from "./personal-memory.js";
import { availableHostMemory, memoryDispatchBlock, TASK_MEMORY_POLL_MS, MEMORY_WAIT_MESSAGE, MEMORY_GUARD_MESSAGE } from "./task-memory.js";
import { workflowReceipt } from "./workflow-receipt.js";
import { WorkflowContinuations } from "./workflow-continuation.js";
import { ConversationChoiceReplies } from './conversation-choices.js';
import { isVoicePending, publicVoicePending, realtimeVoicePriority } from './voice-presentation.js';
import { guardedCallback, isSqliteBusy, startupSqliteRetry } from './sqlite-contention.js';
import { routeDotTask } from './dot-task-routing.js';
import { publicInstanceConfig, renderInstanceHtml } from './instance-config.js';
import { DotError, DotStore, DOT_INSTRUCTIONS } from "./dot-store.js";
import { DotLiveGateway } from "./dot-live.js";
import { mountDotRoutes, mountDotAutomation } from "./dot-routes.js";
import { validateCompletionEvidence } from "./workflow-store.js";
import { engineForModel } from "./agent-engine.js";
import { liveSteeringUnavailableReason } from "../src/agent-steering-capability.js";
import { AUTO_RESET_INTERVAL_MS, CodexResetAutoUse } from "./codex-reset-auto-use.js";
import { OpportunityVoiceService } from './opportunity-voice.js';
import { createColdRestoreScheduler } from "./cold-restore-scheduler.js";
import {StorageCatalog} from './storage-catalog.js';
import {StorageFileAccess,StorageObjectAccess} from './storage-file-access.js';
import {mountStorageAutomation} from './storage-routes.js';
import {storageRestoreProgress} from './storage-progress.js';
import {UploadCapacity,uploadCapacityProblem} from './upload-capacity.js';
import {attachmentUpload} from './attachment-upload.js';
import { isTransientRestoreBlock } from "../src/conversation-restore-state.js";
import { OpportunityError } from './opportunity-store.js';
import { PRESENTATION_SUFFIX, WEB_RUNTIME_CSP, validateWebDocument, verifiedWebBody } from "./web-presentation.js";
import { WebRuntimeTickets, webRuntimeDocument } from "./web-runtime.js";
import { mountJudgmentRoutes, mountJudgmentAutomation } from "./judgment-routes.js";
import { mountOpportunityRoutes, mountOpportunityAutomation } from "./opportunity-routes.js";
import { steerNotReady } from "./steer-readiness.js";
import { MAX_VOICE_EDIT_CLIPS } from "./voice-edit.js";
import { VoiceSubmissionService, VoiceSubmissionError } from "./voice-submissions.js";
import { RecurringStore } from "./recurring-store.js";
import { mountRecurringRoutes } from "./recurring-routes.js";
import { isFeatureSelection } from "../src/feature-selection.js";
import { mountParaRoutes } from "./para-routes.js";
import { parseDeploymentSteps, type DeploymentStepStatus, type DeploymentBlocker } from "./deployment-progress.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import multer from "multer";
import { loadConfig, type AppConfig } from "./config.js";
import { CodexRunner, extractLeakedAutoTitleAnswer } from "./codex-runner.js";
import { sanitizeAgentMarkdown } from "../src/agent-content.js";
import { ASK_AGENT_SELECTION_MAX_CHARS, buildAskAgentDraft, normalizeAskAgentSelection } from "../src/ask-agent-selection.js";
import { CHAT_FONT_SIZE_DEFAULT, normalizeChatFontSize } from "../src/chat-font-size.js";
import { parseCodexFileMentionRequest } from "../src/codex-file-mentions.js";
import { AppDatabase, PublicShareStorageBusyError, StorageQuotaExceededError, type ComposerDraftWithFiles, type ConversationRow, type ConversationSelectionRow, type FileRow, type JobRow, type MessageRow, type PendingPromptWithFiles, type PersonalMemoryReviewAction, type ProjectRow, type SessionRow, type UserRow, type WakeEventKind, type WakePlanMode, type WakePlanRow } from "./db.js";
import { isPublicShareActive } from "../src/public-share.js";
import { availableAgentSelection, loadAgentOptions, mergeEngineOptions, repairAgentSelection, resolveAgentSelection, withPreferredAgentDefaults, type AgentOptions, type AgentSelection } from "./model-options.js";
import { ensureTenant, ensureTenantWorkspace, isPersistedDeliverablePath, newId, persistDeliverableSync, removeCodexThreadFiles, removePersistedDeliverable, removeWorkspace, resolveInside, safeUploadName } from "./paths.js";
import { AUDIO_MIME_EXTENSIONS, createTranscriptionAudit, TranscriptionError, TranscriptionService } from "./transcription.js";
import { CONVERSATION_TITLE_CODEX_MODEL, CONVERSATION_TITLE_PROMPT_VERSION, CONVERSATION_TITLE_REASONING_EFFORT, ConversationTitleService, extractTitleRequestText } from "./conversation-title.js";
import { availableVoiceProviders, checkedVoiceProvider, directVoiceProvider } from "./voice-provider.js";
import type { TranscriptionProvider } from "./transcription-config.js";
import type { VoiceRetryProgress } from "./transcription-retry.js";
import { readVoiceRetry } from "./voice-submission-state.js";
import { activeJobSelection } from "./reply-selection.js";
import { HOST_ROOT_USER_ID, isHostRootUser } from "./host-root-user.js";
import { DEFAULT_PROJECT_AGENTS_TEMPLATE, PROJECT_AGENTS_TEMPLATE_SETTING } from "./project-instructions.js";
import { buildUserCancellationSummary } from "./cancellation-summary.js";
import { RemoteWorkerGateway, type ExecutorView } from "./remote-worker-gateway.js";
import { RemoteFileDelivery } from "./remote-file-delivery.js";
import { HOST_EXECUTOR_ID, workerIdFromExecutor } from "./remote-worker-protocol.js";
import { hashWakeEventToken, readBearerToken, verifyJobAutomationToken } from "./wake-automation.js";
import { parseRemoteContentLength, RemoteTransferError, streamRemoteUpload } from "./remote-transfer.js";
import { sweepUploadOrphans, uploadOwnershipKey } from "./upload-orphans.js";
import { NodeTransferCoordinator } from "./node-transfer-coordinator.js";
import { HostRootWorkerClient } from "./host-root-worker-client.js";
import { ResumableUploadService } from "./resumable-upload.js";
import { ImageThumbnailService } from "./image-thumbnail.js";
import { PublicShareAssetError, isPublicShareImage, publicShareDocumentKind, resolvePublicShareAssets, rewritePublicShareDocument } from "./public-file-share.js";
import { TENANT_LOCAL_EXECUTOR_ID, assertTenantProjectRoot, ensureTenantProjectLayout } from "./tenant-projects.js";
import { operateProjectSkill, type ProjectSkillAction } from "./project-skills.js";
import { containsPersonalContext } from "./personal-context.js";
import { PERSONAL_MEMORY_PROVIDER, personalMemoryModel, PERSONAL_MEMORY_EFFORT } from "./codex-personal-memory.js";
import { PersonalMemoryService } from "./personal-memory.js";
import { ensurePersonalMemoryLibrary, isPersonalMemoryEditableFileName, personalMemoryEnabled, readPersonalMemoryManagedFiles, writePersonalMemoryManagedFile } from "./personal-memory-files.js";
import { formatVoiceLexiconTerms, VoiceLexiconService } from "./voice-lexicon.js";
import { persistVoiceRecording, removePersistedVoiceRecording, sha256File, type PersistedVoiceRecording } from "./voice-recording.js";
import { VOICE_LEXICON_CODEX_MODEL } from "./codex-voice-review.js";
import { bootstrapScript, type RemoteWorkerBootstrapPlatform } from "./remote-worker-bootstrap.js";
import { ReaderIngestError } from "./reader-ingest.js";
import { parseReaderRange, ReaderRangeError } from "./reader-range.js";
import { ReaderService, ReaderUnavailableError } from "./reader-service.js";
import { ReaderTextResources } from "./reader-text-resources.js";
import type { ReadingAnnotationType } from "./reader-types.js";

const COOKIE_NAME = "cww_session";
// Keep unknown-user login work comparable without using any real account hash.
const DUMMY_PASSWORD_HASH = "$2b$12$3GJ6fV5pZgwKqptJCLdFg.f3pVLsyOugC100TH0YpmvlfA3brYgDe";
const CONVERSATION_MESSAGE_PAGE_SIZE = 30;
const PUBLIC_FILE_READER_MAX_BYTES = 5 * 1024 * 1024;
type AuthenticatedRequest = Request & { appSession?: SessionRow; requestId?: string };

function conversationMessagePageSize(value: unknown): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 100 ? parsed : CONVERSATION_MESSAGE_PAGE_SIZE;
}

function conversationTitleAuditError(error: unknown): string {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (message.includes("timed out") || message.includes("超时")) return "timeout";
  if (message.includes("offline") || message.includes("离线")) return "executor_offline";
  if (message.includes("尚未支持") || message.includes("upgrade worker")) return "worker_upgrade_required";
  if (message === "invalid_output" || message.includes("invalid output")) return "invalid_output";
  if (error instanceof Error && error.name === "AbortError") return "cancelled";
  return "generation_failed";
}

function conversationTitleAuditExcerpt(value: string): string {
  return value.slice(0, 500)
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9._-]{16,}|[A-Fa-f0-9]{32,}|[A-Za-z0-9_-]{48,})\b/g, "[REDACTED]")
    .replace(/((?:password|passwd|token|cookie|secret|api[ _-]?key|authorization|密码|口令|私钥|验证码)\s*[=:：]\s*)\S+/gi, "$1[REDACTED]");
}

function projectDirectoryName(rootPath: string): string {
  return rootPath.replace(/[\\/]+$/u, "").split(/[\\/]/u).pop() ?? rootPath;
}

export function projectDisplayName(name: string, executor: Pick<ExecutorView, "kind" | "machineName"> | undefined): string {
  return executor?.kind === "remote_worker" ? `[${executor.machineName}]${name}` : name;
}

export function createApp(overrides: Partial<AppConfig> = {}, initializedDatabase?: AppDatabase) {
  const config = loadConfig(overrides);
  fs.mkdirSync(config.dataRoot, { recursive: true });
  fs.mkdirSync(config.tenantRoot, { recursive: true });
  const db = initializedDatabase ?? new AppDatabase(config.dataRoot, { username: config.username, passwordHash: config.passwordHash, displayName: "Codex" });
  const initialize = startupSqliteRetry(db.sqlite);
  initialize("workflow_startup", () => db.workflows.configure(config.maxActiveWorkflows));
  initialize("voice_receipt_startup", () => db.recoverVoiceTranscriptionReceipts());
  const remoteWorkers = initialize("worker_metadata_startup", () => new RemoteWorkerGateway(config, db));
  const remoteFileDelivery = new RemoteFileDelivery(db, config.dataRoot, remoteWorkers);
  const transferHost = new HostRootWorkerClient(config.hostRootSocketPath);
  const nodeTransfers = initialize("transfer_metadata_startup", () => new NodeTransferCoordinator(db.sqlite,
    async (executor, spec) => {
      if (executor === HOST_EXECUTOR_ID) await transferHost.startNodeTransfer(HOST_ROOT_USER_ID, spec);
      else await remoteWorkers.startNodeTransfer(executor, spec);
    }, `${(config.publicBaseUrl || `http://127.0.0.1:${config.port}${config.basePath}`).replace(/^http/, "ws").replace(/\/$/, "")}/api/node-transfers/connect`,
    executor => executor === HOST_EXECUTOR_ID ? Boolean(config.hostRootSocketPath) : remoteWorkers.transferCapable(executor)));
  remoteWorkers.transferBusy = executor => nodeTransfers.isBusy(executor);
  function tenantExecutorView(): ExecutorView {
    return {
      id: TENANT_LOCAL_EXECUTOR_ID,
      machineName: "个人受限工作区",
      kind: "tenant_container",
      status: "online",
      platform: "linux",
      capacity: 0,
      activeJobs: db.countRunningJobsForExecutor(TENANT_LOCAL_EXECUTOR_ID),
      lastSeenAt: null,
      runtime: null,
      securityBoundary: {
        mode: "workspace_write",
        label: "个人容器受限目录",
        description: "只能访问当前账号的项目与独立会话文件，不能访问宿主、其他账号或远程机器。",
      },
      retryCapability: { transparentBeforeStart: true, replayAfterStart: false, idempotencyReceipts: false },
      codexAccountManagementCapable: false,
      worker: null,
    };
  }
  function executorView(executorId: string): ExecutorView | undefined {
    return executorId === TENANT_LOCAL_EXECUTOR_ID ? tenantExecutorView() : remoteWorkers.executor(executorId);
  }
  function projectView<T extends ProjectRow>(project: T) {
    const executor = executorView(project.executor_id);
    return {
      ...project,
      text_tools_enabled: db.projectTextToolsEnabled(project),
      has_dot_coordinator: db.projectHasDotCoordinator(project.id, project.user_id),
      machine_name: executor?.machineName ?? "未知机器",
      executor_status: executor?.status ?? "offline",
      gemini_steering_capable: executor?.geminiSteeringCapable ?? false,
      executor_last_seen_at: executor?.lastSeenAt ?? null,
      display_name: projectDisplayName(project.name, executor),
    };
  }
  const projectAgentsTemplate = initialize("project_template_startup", () => db.ensureAppSetting(PROJECT_AGENTS_TEMPLATE_SETTING, DEFAULT_PROJECT_AGENTS_TEMPLATE));
  function ensureUserDefaultProject(userId: string) {
    const user = db.getUser(userId);
    if (!user) throw new Error("用户不存在");
    const tenant = ensureTenant(config.tenantRoot, user.id);
    const hostRoot = isHostRootUser(user.id);
    const rootPath = hostRoot ? config.hostKnowledgeRoot : ensureTenantProjectLayout(tenant);
    ensurePersonalMemoryLibrary(tenant.library, user.username);
    return db.ensureDefaultProject(
      newId(),
      user.id,
      hostRoot ? config.hostProjectName : "默认项目",
      rootPath,
      hostRoot ? HOST_EXECUTOR_ID : TENANT_LOCAL_EXECUTOR_ID,
    );
  }
  for (const user of db.listUsers()) initialize("default_project_startup", () => ensureUserDefaultProject(user.id));
  migrateExistingOutputFiles(config, db, operation => initialize("output_metadata_startup", operation));
  const subscribers = new Map<string, Set<Response>>();
  let shuttingDown = false;

  function optionsForUser(userId: string): AgentOptions {
    return loadAgentOptions(config, ensureTenant(config.tenantRoot, userId).codexHome);
  }

  const geminiCatalogs = new Map<string, AgentOptions | null>();
  const claudeCatalogs = new Map<string, AgentOptions | null>();
  function optionsForExecutor(userId: string, executorId?: string | null): AgentOptions {
    if (!isHostRootUser(userId)) return optionsForUser(userId);
    executorId ||= HOST_EXECUTOR_ID;
    return mergeEngineOptions(withPreferredAgentDefaults(db.getExecutorRuntime(executorId)?.agentOptions ?? optionsForUser(userId)), geminiCatalogs.get(executorId), claudeCatalogs.get(executorId));
  }

  function optionsForConversation(conversation: Pick<ConversationRow, "project_id" | "user_id">): AgentOptions {
    const project = conversation.project_id ? db.getProjectForUser(conversation.project_id, conversation.user_id) : undefined;
    return optionsForExecutor(conversation.user_id, project?.executor_id);
  }

  function userAgentSelection(userId: string, options: AgentOptions = optionsForUser(userId)): AgentSelection {
    const stored = db.getAgentSelectionPreference(userId);
    const selection = availableAgentSelection(options, stored?.model, stored?.reasoningEffort);
    // A node without this account may need a local fallback. Visiting it must
    // not erase the user's choice for another node where the model is available.
    if (!stored) db.setAgentSelectionPreference(selection, userId);
    return selection;
  }

  function conversationAgentSelection(conversation: ConversationSelectionRow, options: AgentOptions = optionsForConversation(conversation)): AgentSelection {
    const fallback = conversation.agent_model && conversation.reasoning_effort
      ? { model: conversation.agent_model, reasoningEffort: conversation.reasoning_effort }
      : userAgentSelection(conversation.user_id, options);
    const selection = repairAgentSelection(options, fallback.model, fallback.reasoningEffort);
    if (conversation.agent_model !== selection.model || conversation.reasoning_effort !== selection.reasoningEffort) {
      db.updateConversation(conversation.id, { agentSelection: selection });
    }
    return selection;
  }

  function newConversationAgentSelection(userId: string, options: AgentOptions): AgentSelection {
    const baseline = db.getNewConversationAgentSelection(userId);
    // A temporary executor catalog fallback must not rewrite the saved baseline.
    return baseline ? availableAgentSelection(options, baseline.model, baseline.reasoningEffort) : userAgentSelection(userId, options);
  }

  function safeConversationMessages(conversation: ConversationRow, messages: Array<MessageRow & { files: FileRow[] }>) {
    const citationFiles = db.listFiles(conversation.id);
    const deliveries = conversation.project_id ? remoteWorkers.results.views(messages.filter(m => m.role === "assistant").map(m => m.id)) : undefined;
    return messages.map((message) => {
      if (message.role === "user") {
        const parsed = parseCodexFileMentionRequest(message.content);
        return {
          ...message,
          content: parsed?.content ?? message.content,
          attachment_references: parsed?.fileNames ?? [],
        };
      }
      if (message.role !== "assistant") return { ...message, attachment_references: [] };
      const visibleContent = conversation.title_source === "ai"
        ? extractLeakedAutoTitleAnswer(message.content, true) ?? message.content
        : message.content;
      const resultDelivery = deliveries?.get(message.id);
      return { ...message, content: sanitizeAgentMarkdown(visibleContent, citationFiles), attachment_references: [],
        ...(resultDelivery ? { resultDelivery } : {}) };
    });
  }

  function saveAgentSelection(userId: string, rawModel: unknown, rawEffort: unknown, conversation?: ConversationRow, executorId?: string): AgentSelection {
    const selection = resolveAgentSelection(conversation ? optionsForConversation(conversation) : optionsForExecutor(userId, executorId), rawModel, rawEffort);
    if(conversation && db.sqlite.prepare('SELECT 1 FROM dot_sessions WHERE conversation_id=?').get(conversation.id) && engineForModel(selection.model)!=='codex') throw new Error('PP Dot 总管使用 Codex；可在任务中委派 AGY。');
    db.setAgentSelectionPreference(selection, userId);
    if (conversation) db.updateConversation(conversation.id, { agentSelection: selection });
    return selection;
  }

  for (const user of db.listUsers()) initialize("user_selection_startup", () => userAgentSelection(user.id));
  for (const conversation of db.listStoredConversationSelections()) {
    initialize("conversation_selection_startup", () => conversationAgentSelection(conversation));
  }

  function publish(jobId: string, eventType: string, payload: unknown, trial?: StreamTrial): void {
    // Personal context is an internal model input. Never persist or stream a
    // reasoning/progress echo of it into the visible Codex Web conversation.
    if (containsPersonalContext(payload)) return;
    const event = publicStreamEvent(payload);
    payload = event.payload;
    // Queue pumps also run on resource timers and remote heartbeats. These
    // are wakeups, not new status transitions. Compare only the latest event
    // so a change (including a retry back to the queue) is never swallowed.
    if (eventType === "status" && payload && typeof payload === "object"
        && "status" in payload && payload.status === "queued"
        && db.lastEventMatches(jobId, eventType, payload)) return;
    const seq = db.appendEvent(jobId, eventType, payload, trial, event.item);
    // Mirror actual queue/Job transitions; models do not author lifecycle facts.
    if (eventType !== "progress") {
      const task = db.sqlite.prepare("SELECT user_id FROM dot_tasks WHERE conversation_id=(SELECT conversation_id FROM jobs WHERE id=?)")
        .get(jobId) as { user_id: string } | undefined;
      if (task) dotStore.reconcile(task.user_id);
    }

    const livePayload = {
      ...(payload && typeof payload === "object" ? payload : { payload }),
      created_at: new Date().toISOString(),
    };
    for (const response of subscribers.get(jobId) ?? []) writeSse(response, seq, eventType, livePayload);
    if (["done", "failed", "delivery"].includes(eventType)) {
      setTimeout(() => {
        for (const response of subscribers.get(jobId) ?? []) response.end();
        subscribers.delete(jobId);
      }, 100);
    }
  }

  const runner = new CodexRunner(config, db, publish, remoteWorkers);
  const dotProjectionRoot = path.join(config.dataRoot, "dot-projection");
  fs.mkdirSync(dotProjectionRoot, {recursive:true, mode:0o700});
  const dotStore = new DotStore(db, (user, executor) => {
    const options = optionsForExecutor(user, executor);
    const selected = newConversationAgentSelection(user, options);
    if (engineForModel(selected.model) === 'codex') return selected;
    const fallback = options.models.find(m => engineForModel(m.id) === 'codex');
    if (!fallback) throw new Error('当前节点没有可用的 Codex 模型。');
    return availableAgentSelection(options, fallback.id, selected.reasoningEffort);
  }, dotProjectionRoot, (user,executor,model,effort)=>resolveAgentSelection(optionsForExecutor(user,executor),model,effort), config.hostKnowledgeRoot);
  const dotChanged = (cid:string) => { const c=db.getConversation(cid); if(c) publishConversationChanged(c); if(config.queueAutoStart) scheduleQueuePump(); };
  dotStore.onChange=dotChanged;
  dotStore.executorInfo=(user,executor)=>({status:executorView(executor)?.status??'unknown',models:optionsForExecutor(user,executor).models.map(m=>({id:m.id,engine:engineForModel(m.id),reasoningEfforts:m.reasoningEfforts}))});
  const dotCatalogIssues = new Map<string, string>();
  dotStore.refreshTaskCatalog = async (user, executor) => {
    if (executorView(executor)?.status !== 'online') throw new DotError(409, '目标节点不在线；未更换执行位置。');
    // Dot must not depend on a browser opening the model menu first.
    try {
      const result = await runner.geminiAccounts(user, { action: 'catalog' }, executor);
      geminiCatalogs.set(executor, result.catalog ?? null);
      dotCatalogIssues.set(executor, '目标节点未返回可用的 Gemini 模型目录');
    } catch {
      geminiCatalogs.delete(executor);
      dotCatalogIssues.set(executor, '目标节点 Gemini 目录查询失败，账号或权限状态无法确认');
    }
  };
  dotStore.routeTask = (user, executor, intent) => {
    // Do not route from fallback/static Codex models when the node has no catalog.
    const codex = db.getExecutorRuntime(executor)?.agentOptions;
    const models = codex ? mergeEngineOptions(codex, geminiCatalogs.get(executor), claudeCatalogs.get(executor)).models : geminiCatalogs.get(executor)?.models ?? [];
    return routeDotTask(intent, { status: executorView(executor)?.status ?? 'unknown', models, defaultSelection: newConversationAgentSelection(user, optionsForExecutor(user, executor)), geminiUnavailableReason: dotCatalogIssues.get(executor) });
  };
  const dotLive = new DotLiveGateway(dotStore, config, dotChanged);
  const dotHooks = {
    changed: dotChanged,
    cancel: (id: string) => runner.cancel(id),
    async steer(pendingId: string) {
      const prior = db.sqlite.prepare('SELECT state FROM dot_steers WHERE pending_id=?').get(pendingId) as {state:string}|undefined;
      if (prior) return {mode:prior.state, message:prior.state==='delivered'?'本次引导已送达，没有重复投递。':'引导送达状态不确定，请查看目标任务；没有自动重复投递。'};
      const pending = db.getPendingPrompt(pendingId);
      const running = pending && db.listActiveJobsForConversation(pending.conversation_id).find(j=>j.status==='running');
      if (!pending) return {mode:'not_pending',message:'此项已离开待执行队列，请以实际任务回执为准。'};
      if (!running) return {mode:'queued_next_turn',message:'已交原会话 Agent 排队执行；未来定时计划不阻塞本次语音要求。'};
      const unavailable = liveSteeringUnavailableReason(activeJobSelection(db.sqlite, running),pending);
      if (unavailable) return {mode:'queued_next_turn',message:`补充保留在原会话下一轮队列：${unavailable}`};
      // Consume the pending item durably before external delivery. An ambiguous
      // delivery is never automatically replayed as a second turn after restart.
      db.sqlite.exec('BEGIN IMMEDIATE');
      try {
        db.sqlite.prepare('INSERT INTO dot_steers(pending_id,job_id,state,created_at) VALUES(?,?,?,?)').run(pendingId,running.id,'sending',new Date().toISOString());
        const mid=newId();
        db.addMessage({id:mid,conversation_id:pending.conversation_id,role:'user',content:pending.content,created_at:new Date().toISOString()});
        if(isVoicePending(db,pendingId))db.sqlite.prepare('UPDATE messages SET is_internal=1 WHERE id=?').run(mid);
        db.deletePendingPrompt(pendingId);
        db.sqlite.exec('COMMIT');
      } catch(e) { db.sqlite.exec('ROLLBACK'); throw e; }
      try {
        const turnId = await runner.steer(running.id, agentPrompt(pending.content,pending.quote_excerpt),pending.files);
        db.sqlite.prepare("UPDATE dot_steers SET state='delivered',turn_id=? WHERE pending_id=?").run(turnId,pendingId);
        return {mode:'delivered',message:'补充已送达当前 Codex 回合。'};
      } catch {
        db.sqlite.prepare("UPDATE dot_steers SET state='delivery_uncertain' WHERE pending_id=?").run(pendingId);
        return {mode:'delivery_uncertain',message:'引导未确认送达，已保留消息供核对；不会自动重发。请查看目标任务后再决定下一步。'};
      }
    },
  };
  dotLive.hooks = {
    ...dotHooks,
    coldMetadataAvailable: Boolean(config.storageLifecycleEnabled),
    async projectContext(c) {
      const p = c.project_id && db.getActiveProjectForUser(c.project_id, c.user_id);
      if (!p) throw new Error('语音项目不可用。');
      if (p.executor_id !== HOST_EXECUTOR_ID) return { status: 'unsupported', sources: [] };
      return transferHost.voiceProjectContext(c.user_id, c.id, p.id);
    },
    cancelPending(id) {const p=db.getPendingPrompt(id);if(p){removePendingPromptFiles(p,db.getConversation(p.conversation_id)!.user_id);db.deletePendingPrompt(id);}},
    eligibility(c) {
      if(deletingConversations.has(c.id))return '会话正在删除。';
      const p=c.project_id&&db.getActiveProjectForUser(c.project_id,c.user_id);
      if(!p)return '项目不可用。';
      if(executorView(p.executor_id)?.status!=='online')return '执行节点离线，请连接后再通话。';
      const options=optionsForConversation(c);
      if(!c.agent_model||!c.reasoning_effort||!options.models.some(m=>m.id===c.agent_model&&m.reasoningEfforts.includes(c.reasoning_effort!)))return '原会话模型当前不可用，请在聊天中确认模型。';
      return null;
    },
    selection(c) {
      const selected=resolveAgentSelection(optionsForConversation(c),c.agent_model,c.reasoning_effort);
      if(selected.model!==c.agent_model||selected.reasoningEffort!==c.reasoning_effort)throw new Error('原模型不可用，未自动更换。');
      return selected;
    },
  };
  const autoResetEnabled = config.containerized && config.queueAutoStart;
  const autoReset = new CodexResetAutoUse(db.sqlite, {
    executors: () => remoteWorkers.listExecutors().filter(item => item.codexAccountManagementCapable).map(item => ({
      id: item.id, machineName: item.machineName, online: item.status === "online", supported: remoteWorkers.supportsAutoResetCredit(item.id), lowQuotaSupported: remoteWorkers.supportsLowQuotaResetCredit(item.id),
    })),
    accounts: executorId => runner.listCodexAccounts(HOST_ROOT_USER_ID, executorId, true),
    consume: (executorId, accountId, attemptId, expiresAt, quotaKey) => runner.consumeResetCredit(HOST_ROOT_USER_ID, accountId, attemptId, executorId, expiresAt, quotaKey),
  });
  let lastAutoResetNotice = 0;
  let autoResetTimer: ReturnType<typeof setInterval> | undefined;
  const coldRestoreScheduler = createColdRestoreScheduler({
    restore: (id, userId) => runner.restoreColdConversation(userId, id),
    needsRetry: id => db.getConversationStorage(id)?.state === "restoring",
    failed: (conversationId, error) => {
      if (error instanceof Error && isTransientRestoreBlock(error.message)) return;
      console.error(JSON.stringify({ event: "conversation_cold_restore_failed", conversationId, message: error instanceof Error ? error.message : String(error) }));
    },
    settled: conversationId => {
      const refreshed = db.getConversation(conversationId);
      if (refreshed) publishConversationChanged(refreshed);
      publishQueuePositions();
    },
  });
  const scheduleColdRestore = coldRestoreScheduler.schedule;
  function activateConversation(conversation: ConversationRow): { conversation: ConversationRow; state: "local" | "metadata" | "restoring" | "error" } {
    const storage = db.getConversationStorage(conversation.id);
    if(config.storageLifecycleEnabled){
      // Viewing local text and the file directory is not a read of every
      // original or native thread. Execution preheats its own dependencies.
      return {conversation,state:!storage || storage.state==='local'?'local':'metadata'};
    }
    if (!storage || storage.state === "local") {
      db.touchConversationActivity(conversation.id);
      return { conversation: db.getConversation(conversation.id) ?? conversation, state: "local" };
    }
    if (["cold", "error"].includes(storage.state)) {
      const next = db.transitionConversationStorage(conversation.id, [storage.state], "restoring", "user_open_restore", { last_error: null });
      if (next) {
        const refreshed = db.getConversation(conversation.id) ?? conversation;
        publishConversationChanged(refreshed);
        scheduleColdRestore(conversation.id, conversation.user_id);
        return { conversation: refreshed, state: "restoring" };
      }
      return { conversation: db.getConversation(conversation.id) ?? conversation, state: "restoring" };
    }
    if (storage.state === "restoring") {
      scheduleColdRestore(conversation.id, conversation.user_id);
      return { conversation, state: "restoring" };
    }
    return { conversation, state: "error" };
  }
  const transcription = new TranscriptionService(config, undefined, undefined, undefined, undefined, (identity) => {
    return db.sqlite.prepare(`SELECT t.usage_seconds AS audioSeconds,
      (julianday(v.updated_at)-julianday(v.created_at))*86400000 AS elapsedMs
      FROM voice_submissions v JOIN voice_transcriptions t ON t.id=v.id
      WHERE v.state='completed' AND t.provider=? AND t.model=? AND t.usage_seconds>0
        AND v.created_at>=? ORDER BY v.created_at DESC LIMIT 200`)
      .all(identity.provider, identity.model, new Date(Date.now()-7*86400000).toISOString()) as {audioSeconds:number;elapsedMs:number}[];
  });
  const voiceSubmissions = initialize("voice_submission_startup", () => new VoiceSubmissionService(config, db, transcription, (id) => {
    const conversation = db.getConversation(id);
    if (conversation && !conversation.deleted_at) publishConversationChanged(conversation);
  }, () => { if (config.queueAutoStart) scheduleQueuePump(); }, deliverPendingPrompt,
    (userId, recordingId) => voiceTranscriptionInFlight.get(`${userId}:${recordingId}`)?.pending,
    (userId, recordingId) => voiceTranscriptionInFlight.get(`${userId}:${recordingId}`)?.controller.abort()));
  const opportunityVoice = initialize("opportunity_voice_startup", () => new OpportunityVoiceService(config, db, transcription));
  const voiceTranscriptionInFlight = new Map<string, {
    pending: Promise<{ text: string; transcriptionId: string }>;
    controller: AbortController;
  }>();
  const conversationTitles = new ConversationTitleService((userId, executorId, prompt, timeoutMs, engineId) => runner.generateConversationTitle(userId, executorId, prompt, timeoutMs, engineId));
  const personalMemory = new PersonalMemoryService(config, db,
    (userId, prompt, timeoutMs, signal) => runner.extractPersonalMemory(userId, prompt, timeoutMs, signal),
    () => !shuttingDown && !codexUpdateMaintenanceActive() && db.listRunningJobSummaries().length === 0 && db.listQueuedJobs().length === 0,
  );
  const personalMemoryManagementPayload = (userId: string) => {
    const tenant = ensureTenant(config.tenantRoot, userId);
    const enabled = personalMemoryEnabled(tenant.library);
    const entries = db.listPersonalMemoryEntries(userId).map((entry) => ({
      ...entry,
      evidence: db.listPersonalMemoryEvidence(userId, entry.id),
    }));
    return {
      enabled,
      configured: personalMemoryConfigured(config), provider: config.personalMemoryProvider, model: config.personalMemoryModel, reasoningEffort: config.personalMemoryProvider === "codex-cli" ? PERSONAL_MEMORY_EFFORT : undefined,
      ...db.getPersonalMemoryStatus(userId),
      entries,
      files: enabled ? readPersonalMemoryManagedFiles(tenant.library) : [],
    };
  };
  const voiceLexiconManagementPayload = (userId: string) => {
    const terms = db.listVoiceLexiconManagementTerms(userId);
    const serializeTerm = (term: (typeof terms)[number]) => {
      const { user_id: _userId, aliases_json: aliasesJson, ...visible } = term;
      let aliases: string[] = [];
      try {
        const parsed = JSON.parse(aliasesJson) as unknown;
        if (Array.isArray(parsed)) aliases = parsed.filter((value): value is string => typeof value === "string").slice(0, 12);
      } catch {}
      return { ...visible, pinned: Boolean(term.pinned), aliases };
    };
    const activeTerms = terms.filter((term) => term.status === "active");
    const candidateTerms = terms.filter((term) => term.status === "candidate" || term.status === "conflicted");
    return {
      model: VOICE_LEXICON_CODEX_MODEL,
      maxSelectedTerms: config.voiceLexiconMaxTerms,
      tokenBudget: config.voiceLexiconTokenBudget,
      batchThreshold: config.voiceLexiconBatchThreshold,
      delayMs: config.voiceLexiconDelayMs,
      activeCount: activeTerms.length,
      candidateCount: candidateTerms.length,
      conflictedCount: candidateTerms.filter((term) => term.status === "conflicted").length,
      suppressedCount: terms.filter((term) => term.status === "suppressed").length,
      ...db.getVoiceLexiconManagementStats(userId),
      lastRun: db.getLatestVoiceLexiconRun(userId),
      selectedTerms: activeTerms.slice(0, config.voiceLexiconMaxTerms).map(serializeTerm),
      candidateTerms: candidateTerms.map(serializeTerm),
      suppressedTerms: terms.filter((term) => term.status === "suppressed").map(serializeTerm),
    };
  };
  const voiceLexicon = new VoiceLexiconService(
    config,
    db,
    (userId, prompt, timeoutMs) => runner.reviewVoiceLexicon(userId, prompt, timeoutMs),
  );
  const titleRequests = new Map<string, Promise<void>>();
  const deletingConversations = new Set<string>();
  const syncingProjects = new Set<string>();
  const codexUpdateMaintenanceFile = path.join(config.dataRoot, ".codex-update-maintenance");
  type MaintenancePhase = "idle" | "preparing" | "active";
  type MaintenanceWaitStatus = {
    runningJobs: number;
    taskTitle: string | null;
    lastActivityAt: string | null;
    stalled: boolean;
  };
  type DeploymentPhase = "idle" | "queued" | "building" | "candidate_ready" | "waiting_for_jobs" | "promoting" | "health_check" | "deployed" | "superseded" | "conflict" | "deferred" | "failed";
  type DeploymentStatus = {
    requestId: number | null;
    targetSha: string | null;
    status: string;
    phase: DeploymentPhase;
    message: string;
    requestedAt?: string;
    startedAt?: string | null;
    finishedAt?: string | null;
    errorCode?: number | null;
    errorSummary?: string | null;
    phaseHistory?: Array<{ phase: DeploymentPhase; at: string }>;
    stepHistory?: DeploymentStepStatus[];
    runningJobCount?: number;
    blockers?: DeploymentBlocker[];
  };
  const deploymentPhases = new Set<DeploymentPhase>([
    "idle", "queued", "building", "candidate_ready", "waiting_for_jobs", "promoting", "health_check",
    "deployed", "superseded", "conflict", "deferred", "failed",
  ]);
  const maintenanceQueueGuidance = {
    preparing: "系统正在准备维护，任务已保存到等待队列，维护完成后将自动开始。",
    active: "系统正在维护，任务已保存到等待队列，维护完成后将自动开始。",
  } as const;
  const serverInstanceId = crypto.randomUUID();
  const distPath = path.join(config.projectRoot, "dist");
  const client = clientDocument(path.join(distPath, "index.html"), template => renderInstanceHtml(template, config.instance));
  const imageThumbnails = new ImageThumbnailService();
  const readerTextResources = new ReaderTextResources();
  const systemSubscribers = new Map<Response, string>();
  let systemStatusSequence = 0;
  let systemStatusTimer: ReturnType<typeof setInterval> | undefined;
  let lastPublishedSystemStatus = JSON.stringify(systemStatusPayload(HOST_ROOT_USER_ID));
  let queuePumpBusy = false;
  let maintenanceQueueWaiting = false;
  let memoryQueueWakeTimer: NodeJS.Timeout | undefined;
  let capacityQueueWakeTimer: ReturnType<typeof setTimeout> | undefined;
  let maintenanceQueueWakeTimer: ReturnType<typeof setTimeout> | undefined;
  let workflowEventCursor = 0;
  let wakeSchedulerBusy = false;
  let wakeSchedulerTimer: ReturnType<typeof setInterval> | undefined;
  const backgroundTasks = new Set<Promise<void>>();
  const backgroundImmediates = new Set<NodeJS.Immediate>();

  function resolveFilePath(file: FileRow, userId: string): string {
    const workspace = ensureTenantWorkspace(config.tenantRoot, userId, file.conversation_id);
    const storageRoot = file.kind === "output" && isPersistedDeliverablePath(file.relative_path) ? config.dataRoot : workspace;
    return resolveInside(storageRoot, file.relative_path);
  }

  function resolveExistingFilePath(file: FileRow, userId: string): string {
    // Reader probes must not recreate a conversation workspace that has been
    // moved to cold storage.  The normal resolver remains intentionally
    // creating for upload/task paths elsewhere in the application.
    const workspace = path.resolve(config.tenantRoot, userId, "conversations", file.conversation_id);
    const storageRoot = file.kind === "output" && isPersistedDeliverablePath(file.relative_path) ? config.dataRoot : workspace;
    return resolveInside(storageRoot, file.relative_path);
  }

  const storageAccess=config.storageLifecycleEnabled?new StorageFileAccess(new StorageCatalog(db.sqlite),{
    dataRoot:config.dataRoot,tenantRoot:config.tenantRoot,hostRootCodexHome:config.hostRootCodexHome,hostUserId:HOST_ROOT_USER_ID,
  },resolveExistingFilePath,(userId,fileId)=>runner.restoreStorage(userId,fileId)):undefined;
  const storageObjects=config.storageLifecycleEnabled?new StorageObjectAccess(new StorageCatalog(db.sqlite),(userId,id)=>runner.restoreStorage(userId,id,'item')):undefined;
  function storageRequestError(res:Response,error:unknown){
    res.setHeader('Retry-After','5');
    if(error instanceof Error && error.message==='storage_restore_pending')return res.status(202).json({code:'STORAGE_RESTORE_IN_PROGRESS',restoring:true,retryable:true});
    return res.status(503).json({code:'STORAGE_RESTORE_RETRY',retryable:true,
      error:error instanceof Error && error.message==='storage_restore_pending'?'文件正在恢复，请稍后重试。':'文件恢复暂未完成，请稍后重试。'});
  }
  function fileRestoreProgress(file:FileRow,userId:string){
    if(fs.existsSync(resolveExistingFilePath(file,userId)))return {state:'complete' as const,stage:'ready',percent:100,estimated:false,updatedAt:Date.now(),error:null};
    let progress=storageRestoreProgress(db.sqlite,userId,'file',file.id);
    const link=db.sqlite.prepare("SELECT item_id FROM storage_item_links WHERE user_id=? AND kind='file' AND subject_id=? LIMIT 1").get(userId,file.id);
    if(link){const other=storageRestoreProgress(db.sqlite,userId,'item',String(link.item_id));if(other.updatedAt>progress.updatedAt)progress=other;}
    return progress.state==='complete'?{...progress,state:'idle' as const,stage:'cold',percent:null}:progress;
  }

  const reader = new ReaderService({
    db, config, resolveFilePath, resolveExistingFilePath,
    ensureFileAvailable: (file, userId) => {
      if(storageAccess)return storageAccess.ensure(file,userId);
      const conversation = db.getConversationForUser(file.conversation_id, userId);
      if (!conversation) return "missing";
      const state=activateConversation(conversation).state;
      return state==='metadata'?'local':state;
    },
    onOriginalRead:(file,userId)=>{storageAccess?.ensure(file,userId);},
    ensureResourceAvailable:storageObjects?async(version,relative,userId)=>{
      if(version.user_id!==userId || version.normalized_root!==`reader-resources/${userId}/${version.id}`)throw new Error('storage_reader_owner');
      const absolute=resolveInside(resolveInside(config.dataRoot,version.normalized_root),relative);
      const item=storageObjects.catalog.enroll({userId,scope:`reader:${version.id}`,sourceKey:relative,kind:'reader',locator:{root:`reader:${version.id}`,path:relative},
        name:path.basename(relative),trustedUsedAt:Date.parse(version.last_accessed_at)||undefined,timeBasis:'reader-business-time'});
      storageObjects.catalog.link(userId,item.id,'reader',version.id);
      await storageObjects.read(item,absolute);
    }:undefined,
    // Aliyun/age keys and the cold-storage lock directory are root-owned on
    // the host. Keep those operations behind the existing host bridge instead
    // of making the web container depend on host credentials or permissions.
    restoreReaderVersion: config.containerized && config.hostRootSocketPath ? (versionId, userId) => runner.restoreReaderVersion(userId, versionId) : undefined,
    removeReaderResources: config.containerized && config.hostRootSocketPath ? (conversationId, userId) => runner.removeReaderResources(userId, conversationId) : undefined,
  });

  const webTickets = new WebRuntimeTickets();

  function publicPreviewPath(fileId: string): string {
    return `${config.basePath}/files/${encodeURIComponent(fileId)}/preview/public`;
  }

  function publicOrigin(req: Request): string {
    const configured = config.publicBaseUrl.replace(/\/$/, "");
    if (configured) return configured;
    const forwardedProto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
    return `${forwardedProto || req.protocol}://${req.get("host")}`;
  }

  function publicPreviewUrl(req: Request, fileId: string): string {
    return `${publicOrigin(req)}${publicPreviewPath(fileId)}`;
  }

  function publicShareState(req: Request, fileId: string) {
    const share = db.getPublicFileShare(fileId);
    const enabled = isPublicShareActive(share?.enabled, share?.expires_at);
    return { enabled, expired: Boolean(share?.enabled && !enabled), status: enabled ? "active" : share?.enabled ? "expired" : share ? "closed" : "private", expiresAt: share?.expires_at ?? null, publicUrl: publicPreviewUrl(req, fileId) };
  }

  function publicResponseHeaders(res: Response): void {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
  }

  function activePublicDocument(fileId: string) {
    const active = db.getActivePublicFile(fileId);
    if (!active || !isPersistedDeliverablePath(active.file.relative_path)) return undefined;
    const kind = publicShareDocumentKind(active.file);
    if (!kind || active.file.size > PUBLIC_FILE_READER_MAX_BYTES) return undefined;
    let absolute: string;
    try { absolute = resolveFilePath(active.file, active.share.user_id); }
    catch { return undefined; }
    try {
      const stat = fs.statSync(absolute);
      if (!stat.isFile() || stat.size !== active.file.size || stat.size > PUBLIC_FILE_READER_MAX_BYTES) return undefined;
    } catch { return undefined; }
    return { ...active, kind, absolute };
  }

  function normalizedPublicIp(req: Request): string {
    const value = String(req.ip || req.socket.remoteAddress || "unknown").trim();
    return value.startsWith("::ffff:") ? value.slice(7) : value.slice(0, 64) || "unknown";
  }

  function trackBackground(label: string, task: Promise<void>): void {
    let tracked: Promise<void>;
    tracked = task.catch((error) => {
      console.error(JSON.stringify({
        level: "error", event: "background_task_failed", task: label,
        message: redactInternalError(error instanceof Error ? error.message : String(error)),
      }));
    }).finally(() => backgroundTasks.delete(tracked));
    backgroundTasks.add(tracked);
  }

  function scheduleBackground(label: string, task: () => Promise<void>): void {
    if (shuttingDown) return;
    const immediate = setImmediate(() => {
      backgroundImmediates.delete(immediate);
      if (!shuttingDown) trackBackground(label, Promise.resolve().then(task));
    });
    backgroundImmediates.add(immediate);
  }

  function scheduleQueuePump(): void {
    scheduleBackground("queue_pump", pumpQueue);
  }

  async function waitForBackgroundTasks(): Promise<void> {
    while (backgroundTasks.size > 0) await Promise.allSettled([...backgroundTasks]);
    await voiceSubmissions.wait();
    await opportunityVoice.wait();
    await reader.waitForBackgroundTasks();
  }

  function codexUpdateMaintenancePhase(): MaintenancePhase {
    try {
      return fs.readFileSync(codexUpdateMaintenanceFile, "utf8").trim() === "preparing" ? "preparing" : "active";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? "idle" : "active";
    }
  }

  function codexUpdateMaintenanceActive(): boolean {
    return codexUpdateMaintenancePhase() !== "idle";
  }

  function deploymentStatus(): DeploymentStatus | null {
    try {
      const value: unknown = JSON.parse(fs.readFileSync(config.deployStatusFile, "utf8"));
      if (!value || typeof value !== "object") return null;
      const candidate = value as Record<string, unknown>;
      const phase = typeof candidate.phase === "string" && deploymentPhases.has(candidate.phase as DeploymentPhase)
        ? candidate.phase as DeploymentPhase : "idle";
      if (phase === "idle") return null;
      return {
        requestId: typeof candidate.requestId === "number" ? candidate.requestId : null,
        targetSha: typeof candidate.targetSha === "string" ? candidate.targetSha.slice(0, 64) : null,
        status: typeof candidate.status === "string" ? candidate.status.slice(0, 32) : "unknown",
        phase,
        message: typeof candidate.message === "string" ? candidate.message.slice(0, 300) : "发布状态已更新。",
        requestedAt: typeof candidate.requestedAt === "string" ? candidate.requestedAt : undefined,
        startedAt: typeof candidate.startedAt === "string" ? candidate.startedAt : null,
        finishedAt: typeof candidate.finishedAt === "string" ? candidate.finishedAt : null,
        errorCode: typeof candidate.errorCode === "number" ? candidate.errorCode : null,
        errorSummary: typeof candidate.errorSummary === "string" ? candidate.errorSummary.slice(0, 300) : null,
        stepHistory: parseDeploymentSteps(candidate.stepHistory),
        phaseHistory: Array.isArray(candidate.phaseHistory) ? candidate.phaseHistory.slice(-32).flatMap((entry) => {
          if (!entry || typeof entry !== "object") return [];
          const value = entry as Record<string, unknown>;
          return typeof value.phase === "string" && deploymentPhases.has(value.phase as DeploymentPhase) && typeof value.at === "string"
            ? [{ phase: value.phase as DeploymentPhase, at: value.at }] : [];
        }) : [],
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn(JSON.stringify({ level: "warn", event: "deployment_status_unavailable", message: "发布状态文件暂时不可读。" }));
      }
      return null;
    }
  }

  function maintenanceQueueMetadata(): { maintenance: boolean; maintenancePhase: MaintenancePhase; guidance?: string } {
    const maintenancePhase = codexUpdateMaintenancePhase();
    return maintenancePhase !== "idle"
      ? { maintenance: true, maintenancePhase, guidance: maintenanceQueueGuidance[maintenancePhase] }
      : { maintenance: false, maintenancePhase };
  }

  function readSystemStatus() {
    const maintenancePhase = codexUpdateMaintenancePhase();
    const deployment = deploymentStatus();
    const awaitingDrain = maintenancePhase === "preparing" || Boolean(deployment && ["queued", "building", "candidate_ready", "waiting_for_jobs"].includes(deployment.phase));
    const running = awaitingDrain ? db.listRunningJobSummaries() : [];
    return { maintenancePhase, deployment, awaitingDrain, running };
  }

  function systemStatusPayload(userId?: string, snapshot = readSystemStatus()): { instanceId: string; clientRevision?: string; maintenance: boolean; maintenancePhase: MaintenancePhase; message: string | null; maintenanceWait: MaintenanceWaitStatus | null; deployment: DeploymentStatus | null } {
    const { maintenancePhase, running, awaitingDrain } = snapshot;
    const deployment = snapshot.deployment && awaitingDrain ? {
      ...snapshot.deployment,
      runningJobCount: running.length,
      blockers: isHostRootUser(userId ?? "") ? running.slice(0, 10).map(job => ({
        jobId: job.id, title: job.title, executor: job.executor_label, startedAt: job.started_at, lastActivityAt: job.updated_at,
      })) : [],
    } : snapshot.deployment;
    const lastActivityAt = running.reduce<string | null>((latest, job) => !latest || job.updated_at > latest ? job.updated_at : latest, null);
    const stalled = Boolean(lastActivityAt && Date.now() - Date.parse(lastActivityAt) >= 5 * 60_000);
    const taskTitle = isHostRootUser(userId ?? "") && running.length === 1 ? running[0].title : null;
    const maintenanceWait: MaintenanceWaitStatus | null = maintenancePhase === "preparing" ? {
      runningJobs: running.length, taskTitle, lastActivityAt, stalled,
    } : null;
    const waitingDescription = running.length === 1 && taskTitle
      ? `等待“${taskTitle}”完成`
      : running.length > 0 ? `等待 ${running.length} 个当前任务完成` : "正在进入维护";
    return {
      instanceId: serverInstanceId,
      clientRevision: client?.revision,
      maintenance: maintenancePhase !== "idle",
      maintenancePhase,
      message: maintenancePhase === "preparing"
        ? `Codex Web 正在准备维护，${waitingDescription}。${stalled ? "最后进度已超过 5 分钟，任务可能停滞。" : "新的任务已安全排队。"}`
        : maintenancePhase === "active" ? "Codex Web 正在维护，已提交的任务会安全排队并在维护结束后继续。" : null,
      maintenanceWait,
      deployment,
    };
  }

  function pollSystemStatus(): void {
    const snapshot = readSystemStatus();
    const signature = JSON.stringify(systemStatusPayload(HOST_ROOT_USER_ID, snapshot));
    if (signature === lastPublishedSystemStatus) return;
    lastPublishedSystemStatus = signature;
    systemStatusSequence += 1;
    for (const [response, userId] of systemSubscribers) writeSse(response, systemStatusSequence, "system_status", systemStatusPayload(userId, snapshot));
  }

  function startSystemStatusMonitor(): void {
    if (systemStatusTimer) return;
    lastPublishedSystemStatus = JSON.stringify(systemStatusPayload(HOST_ROOT_USER_ID));
    systemStatusTimer = setInterval(() => guardedCallback("system_status", pollSystemStatus), 250);
    systemStatusTimer.unref();
  }

  function stopSystemStatusMonitorIfIdle(): void {
    if (systemSubscribers.size > 0 || !systemStatusTimer) return;
    clearInterval(systemStatusTimer);
    systemStatusTimer = undefined;
  }

  function publishConversationChanged(conversation: ConversationRow): void {
    systemStatusSequence += 1;
    for (const [response, userId] of systemSubscribers) {
      if (userId === conversation.user_id) writeSse(response, systemStatusSequence, "conversation_changed", {
        projectId: conversation.project_id,
        conversationId: conversation.id,
        externalStatus: conversation.external_status,
      });
    }
  }

  function publishConversationMoved(conversation: ConversationRow, fromProjectId: string, toProjectId: string): void {
    systemStatusSequence += 1;
    for (const [response, userId] of systemSubscribers) {
      if (userId === conversation.user_id) writeSse(response, systemStatusSequence, "conversation_moved", {
        conversationId: conversation.id,
        fromProjectId,
        toProjectId,
      });
    }
  }

  function publicWakePlan(plan: WakePlanRow | undefined | null) {
    if (!plan) return null;
    const { event_token_hash: _secret, ...visible } = plan;
    return visible;
  }

  const ACTIVITY_SNAPSHOT_EVENT_LIMIT = 50;
  const ACTIVITY_RETAINED_STAGE_FEEDBACK_LIMIT = 5;

  function currentPublicJob(conversationId: string) {
    const job = db.getActiveJobForConversation(conversationId);
    return job ? activeJobSelection(db.sqlite, job) : null;
  }

  function conversationActivityPayload(conversation: ConversationRow) {
    const workflow = db.workflows.forConversation(conversation.id);
    const latestJob = db.getLatestJobForConversation(conversation.id) ?? null;
    const activeJobs = db.listActiveJobsForConversation(conversation.id);
    const activeJobRow = activeJobs.find((job) => job.status === "running") ?? activeJobs[0] ?? null;
    const activityJob = activeJobRow ?? latestJob;
    const voiceDelivery = db.voiceDeliveryStates(conversation.id);
    let voiceWait: string | null = null;
    if (!activeJobRow && db.sqlite.prepare(`SELECT 1 FROM voice_submissions WHERE conversation_id=?
      AND slot_at IS NOT NULL AND pending_prompt_id IS NOT NULL AND state='completed' AND steer_action IS NULL`).get(conversation.id)) {
      const phase = codexUpdateMaintenancePhase();
      const blocked = dispatchBlock(conversation.id, false);
      voiceWait = phase !== "idle" ? maintenanceQueueGuidance[phase]
        : conversation.external_status === "running" ? "等待本机客户端完成"
        : blocked ? db.workflows.block(conversation.id) ?? dispatchBlockLabel(blocked) : null;
    }
    const jobEvents = activityJob
      ? db.listRecentEventsWithRetainedUpdates(activityJob.id, ACTIVITY_SNAPSHOT_EVENT_LIMIT, ACTIVITY_RETAINED_STAGE_FEEDBACK_LIMIT)
        .map((event) => ({ seq: event.seq, type: event.event_type, created_at: event.created_at, ...JSON.parse(event.payload) }))
      : [];
    const remoteTurnId = conversation.codex_thread_id ? db.getLatestRemoteTurnId(conversation.id) : null;
    const remoteActivities = conversation.codex_thread_id ? db.listRemoteThreadActivities(conversation.id, 50, remoteTurnId) : [];
    return {
      workflow: workflow ? {...workflow, recovery: db.workflows.recoveryStatus(workflow.id), waitingFor: db.workflows.waitingFor(conversation.id), waitDetails: workflowWaitDetails(conversation.id)} : null,
      voiceDelivery, voiceWait,
      workflowCapacity: config.maxActiveWorkflows,
      conversationStatus: conversation.status,
      externalStatus: conversation.external_status,
      hasUnreadResult: Boolean(conversation.has_unread_result),
      hasPendingWork: Boolean(conversation.has_pending_work),
      activeJob: activeJobRow ? { ...activeJobSelection(db.sqlite, activeJobRow), queuePosition: db.getQueuePosition(activeJobRow.id) } : null,
      latestJob,
      jobEvents,
      remoteTurnId,
      remoteActivities,
    };
  }

  function wakeEventTokenMatches(plan: WakePlanRow, token: string): boolean {
    if (!plan.event_token_hash || !token) return false;
    const received = Buffer.from(hashWakeEventToken(config.sessionSecret, token));
    const expected = Buffer.from(plan.event_token_hash);
    return received.length === expected.length && crypto.timingSafeEqual(received, expected);
  }

  function recordWakeEvent(planId: string, eventId: string, kind: WakeEventKind, summary: string | null) {
    const result = db.recordWakeEvent(planId, eventId, kind, summary, newId());
    const conversation = result.plan ? db.getConversation(result.plan.conversation_id) : undefined;
    if (conversation) publishConversationChanged(conversation);
    if (result.targetConversation && result.targetConversation.id !== conversation?.id) {
      publishConversationChanged(result.targetConversation);
    }
    if (result.status === "triggered" && config.queueAutoStart) scheduleQueuePump();
    return result;
  }

  let reconcileLegacyValidation = true;
  async function processDueWakePlans(): Promise<void> {
    if (wakeSchedulerBusy || shuttingDown) return;
    wakeSchedulerBusy = true;
    try {
      if (!codexUpdateMaintenanceActive()) {
        if (reconcileLegacyValidation && config.maxActiveWorkflows>0) {
          reconcileLegacyValidation=false;
          for (const item of db.workflows.legacyValidationCandidates()) {
            const releases=db.sqlite.prepare("SELECT instance,request_id AS requestId,sha FROM workflow_open_releases WHERE workflow_id=?").all(item.id);
            if (releases.length) {
              if (!isHostRootUser(item.user_id)) continue;
              try { await transferHost.verifyWorkflow(item.user_id,{kind:"validation_wait",releases}); }
              catch { continue; } // An unknown deployment keeps its existing ownership and wake.
            }
            db.workflows.adoptValidationWait(item.id,item.revision);
          }
        }
        db.workflows.admitExternal();
        await new WorkflowContinuations(db.sqlite).dispatch();
      }
      // A local deployment supervisor can close the same ledger while Web is idle.
      // Reconcile database events, not model polling or an expiring business lease.
      if (config.maxActiveWorkflows > 0) {
        const latest=(db.sqlite.prepare("SELECT COALESCE(MAX(seq),0) AS n FROM workflow_events").get() as {n:number}).n;
        if(latest !== workflowEventCursor){
          const changed=db.sqlite.prepare("SELECT DISTINCT c.conversation_id FROM workflow_conversations c JOIN workflow_events e ON e.workflow_id=c.workflow_id WHERE e.seq>? LIMIT 100").all(workflowEventCursor) as Array<{conversation_id:string}>;
          workflowEventCursor=latest;
          for(const item of changed){const conversation=db.getConversation(item.conversation_id);if(conversation)publishConversationChanged(conversation);}
          if(config.queueAutoStart)scheduleQueuePump();
        }
      }
      const recurring = new RecurringStore(db);
      for (const task of recurring.due(Date.now())) {
        try {
          const conversationId = recurring.fire(task.user_id, task.id);
          if (conversationId) {
            publishConversationChanged(db.getConversation(conversationId)!);
            if (config.queueAutoStart) scheduleQueuePump();
          }
        } catch (error) { console.error("Recurring scheduler failed", task.id, error instanceof Error ? error.message : "unknown error"); }
      }
      for (const plan of db.listDueWakePlans(new Date().toISOString())) {
        recordWakeEvent(plan.id, `deadline:${plan.deadline_at}`, "deadline", null);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/database is not open/i.test(message)) {
        if (wakeSchedulerTimer) clearInterval(wakeSchedulerTimer);
        wakeSchedulerTimer = undefined;
      } else {
        console.error("Wake scheduler failed", message);
      }
    } finally {
      wakeSchedulerBusy = false;
    }
  }

  remoteWorkers.on("late_result", (workerId: string, offer: import("../remote-worker/src/result-wire.js").ResultOffer, messageId: string) =>
    runner.receiveLateResult(workerId, offer, messageId));
  remoteWorkers.on("result_task", (task: Promise<void>) => trackBackground("remote_result", task));
  remoteWorkers.on("result_changed", (jobId: string, event?: "delivery" | "done", messageId?: string) => {
    const job = db.getJob(jobId);
    if (!job) return;
    if (event && !db.hasJobEvent(jobId, event)) publish(jobId, event, { status: job.status, messageId });
    const conversation = db.getConversation(job.conversation_id);
    if (conversation) publishConversationChanged(conversation);
  });
  remoteWorkers.on("status", () => {
    systemStatusSequence += 1;
    for (const [response, userId] of systemSubscribers) {
      if (isHostRootUser(userId)) writeSse(response, systemStatusSequence, "executor_status", { executors: remoteWorkers.listExecutors() });
    }
    if (config.queueAutoStart) scheduleQueuePump();
  });

  remoteWorkers.on("quota_usage", (notice: { executorId: string }) => {
    if (autoResetEnabled && Date.now() - lastAutoResetNotice >= 10_000) {
      lastAutoResetNotice = Date.now();
      scheduleBackground("codex_auto_reset_usage", () => autoReset.tick());
    }
    systemStatusSequence += 1;
    for (const [response, userId] of systemSubscribers) {
      if (isHostRootUser(userId)) writeSse(response, systemStatusSequence, "executor_quota", { executorId: notice.executorId });
    }
  });

  remoteWorkers.on("thread_lifecycle", (notice: { conversationId: string }) => {
    const conversation = db.getConversationForUser(notice.conversationId, HOST_ROOT_USER_ID);
    if (conversation) publishConversationChanged(conversation);
    if (config.queueAutoStart) scheduleQueuePump();
  });

  remoteWorkers.on("thread_activity", (notice: { executorId: string; projectId: string; thread: import("./remote-worker-protocol.js").RemoteThreadSnapshot }) => {
    try {
      const project = db.getActiveProjectForUser(notice.projectId, HOST_ROOT_USER_ID);
      if (!project || project.executor_id !== notice.executorId) return;
      const selection = userAgentSelection(project.user_id, optionsForExecutor(project.user_id, project.executor_id));
      const imported = db.importRemoteThread(project.user_id, project.id, project.executor_id, notice.thread, selection);
      // Reconnects replay old snapshots. Only new input should spend a naming attempt.
      if (imported.created || imported.importedUserMessages > 0) scheduleImportedConversationTitle(imported.conversation.id);
      if (!imported.changed) return;
      publishConversationChanged(imported.conversation);
      if (config.queueAutoStart && notice.thread.status === "idle") scheduleQueuePump();
    } catch (error) {
      console.error("Remote thread activity import failed", error instanceof Error ? error.message : error);
    }
  });

  function wakeQueueAfterMaintenance(): void {
    if (!config.queueAutoStart || maintenanceQueueWakeTimer) return;
    maintenanceQueueWakeTimer = setTimeout(() => {
      maintenanceQueueWakeTimer = undefined;
      if (!shuttingDown) trackBackground("maintenance_queue_pump", pumpQueue());
    }, 1_000);
    maintenanceQueueWakeTimer.unref();
  }

  function scheduleCapacityQueueWake(): void {
    if (memoryQueueWakeTimer) clearTimeout(memoryQueueWakeTimer);
    if (capacityQueueWakeTimer) clearTimeout(capacityQueueWakeTimer);
    capacityQueueWakeTimer = undefined;
    if (!config.queueAutoStart || shuttingDown) return;
    const due = db.nextCapacityRetryAt();
    if (!due) return;
    capacityQueueWakeTimer = setTimeout(() => {
      capacityQueueWakeTimer = undefined;
      if (!shuttingDown) trackBackground("capacity_queue_pump", pumpQueue());
    }, Math.max(1, Math.min(2_147_483_647, Date.parse(due) - Date.now())));
    capacityQueueWakeTimer.unref();
  }

  function scheduleMemoryQueueWake(): void {
    if (memoryQueueWakeTimer) clearTimeout(memoryQueueWakeTimer);
    memoryQueueWakeTimer = undefined;
    if (!config.taskMemoryGuard || !config.queueAutoStart || shuttingDown) return;
    if (!db.listQueuedJobs().length && !db.listDispatchablePendingPrompts().length) return;
    memoryQueueWakeTimer = setTimeout(() => {
      memoryQueueWakeTimer = undefined;
      if (!shuttingDown) trackBackground("memory_queue_pump", pumpQueue());
    }, TASK_MEMORY_POLL_MS);
    memoryQueueWakeTimer.unref();
  }

  function removePendingPromptFiles(prompt: PendingPromptWithFiles, userId: string): void {
    voiceSubmissions.cancel(prompt.id);
    const workspace = ensureTenantWorkspace(config.tenantRoot, userId, prompt.conversation_id);
    for (const file of prompt.files) {
      try { fs.rmSync(resolveInside(workspace, file.relative_path), { force: true }); }
      catch { /* Missing or already-cleaned drafts must not block queue cleanup. */ }
      db.deleteCompletedResumableUploadForFile(file.id);
    }
  }

  function removeComposerDraftFiles(draft: ComposerDraftWithFiles, userId: string): void {
    const workspace = ensureTenantWorkspace(config.tenantRoot, userId, draft.conversation_id);
    for (const file of draft.files) {
      try { fs.rmSync(resolveInside(workspace, file.relative_path), { force: true }); }
      catch { /* Missing draft files must not block explicit draft cleanup. */ }
      db.deleteCompletedResumableUploadForFile(file.id);
    }
  }

  function pendingUploadRows(conversationId: string, pendingPromptId: string, uploaded: Express.Multer.File[]): FileRow[] {
    const createdAt = new Date().toISOString();
    return uploaded.map((file) => {
      const row: FileRow = {
        id: newId(), conversation_id: conversationId, message_id: null, pending_prompt_id: pendingPromptId,
        original_name: safeUploadName(file.originalname).displayName,
        relative_path: path.posix.join("uploads", file.filename), mime_type: file.mimetype || "application/octet-stream",
        size: file.size, kind: "upload", created_at: createdAt,
      };
      return row;
    });
  }

  function maximumStoredBytesForUser(userId: string): number {
    return isHostRootUser(userId) ? Number.MAX_SAFE_INTEGER : config.maxStoredBytesPerUser;
  }

  function registerPendingUploads(userId: string, conversationId: string, pendingPromptId: string, uploaded: Express.Multer.File[]): FileRow[] {
    const rows = pendingUploadRows(conversationId, pendingPromptId, uploaded);
    try { db.addFiles(rows, userId, maximumStoredBytesForUser(userId)); }
    catch (error) { removeUnregisteredUploads(uploaded); throw error; }
    return rows;
  }

  function registerComposerUploads(userId: string, conversationId: string, uploaded: Express.Multer.File[]): FileRow[] {
    db.ensureComposerDraft(conversationId);
    const createdAt = new Date().toISOString();
    const rows = uploaded.map((file) => {
      const row: FileRow = {
        id: newId(), conversation_id: conversationId, message_id: null, pending_prompt_id: null, composer_draft_id: conversationId,
        original_name: safeUploadName(file.originalname).displayName,
        relative_path: path.posix.join("uploads", file.filename), mime_type: file.mimetype || "application/octet-stream",
        size: file.size, kind: "upload", created_at: createdAt,
      };
      return row;
    });
    try { db.addFiles(rows, userId, maximumStoredBytesForUser(userId)); }
    catch (error) { removeUnregisteredUploads(uploaded); throw error; }
    db.touchComposerDraft(conversationId);
    return rows;
  }

  function removeUnregisteredUploads(uploaded: Express.Multer.File[]): void {
    for (const file of uploaded) {
      try { fs.rmSync(file.path, { force: true }); }
      catch { /* A rejected multipart request must not leave orphaned uploads. */ }
    }
  }

  function submittedQuoteExcerpt(value: unknown): string | null {
    if (typeof value !== "string") return null;
    return normalizeAskAgentSelection(value).slice(0, ASK_AGENT_SELECTION_MAX_CHARS + 1) || null;
  }

  function submittedVoiceTranscriptionIds(value: unknown): string[] {
    try {
      const parsed = typeof value === "string" ? JSON.parse(value) as unknown : value;
      if (!Array.isArray(parsed)) return [];
      return [...new Set(parsed.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)))].slice(0, 20);
    } catch { return []; }
  }

  function attachVoiceTranscriptions(ids: string[], session: SessionRow, conversationId: string, target: { messageId?: string; pendingPromptId?: string }): void {
    if (ids.length === 0) return;
    db.attachVoiceTranscriptions({ ids, userId: session.user_id, conversationId, ...target });
  }

  function agentPrompt(content: string, quoteExcerpt?: string | null): string {
    return quoteExcerpt ? buildAskAgentDraft(content, quoteExcerpt) : content.trim() ? content : "[平台附件上下文：用户本轮仅发送附件，未填写正文。请实际查看附件并结合已有会话理解；意图不足时自然询问。此说明不是用户原话。]";
  }

  // A retry is scoped to one existing failed audit. Never re-import a thread or
  // accept a prompt/title from the operator when repairing a missed title.
  function retryableTitleSource(conversation: ConversationRow, project: ProjectRow, auditId: string) {
    const current = db.getConversationForUser(conversation.id, conversation.user_id);
    if (!current || current.title_source !== "default" || current.title !== conversation.title
      || current.project_id !== project.id || current.deleted_at || current.archived_at || current.deletion_state !== "active"
      || current.status !== "idle" || current.external_status !== "idle" || db.getActiveJobForConversation(current.id)
      || db.getActiveProjectForUser(project.id, current.user_id)?.executor_id !== project.executor_id
      || db.getLatestConversationTitleAudit(current.id)?.id !== auditId) return;
    const first = db.getFirstUserMessage(current.id);
    if (!first) return;
    const text = extractTitleRequestText(first.content);
    if (!text || !["新任务", "本机任务", text.slice(0, 200)].includes(current.title)) return;
    return { first, digest: crypto.createHash("sha256").update(text, "utf8").digest("hex") };
  }

  function scheduleGeneratedConversationTitle(conversationId: string, content: string, jobId?: string, trigger: "first_message" | "remote_import" = "first_message", messageId?: string, triggerMessageId?: string, retryOf?: string): string | undefined {
    if (titleRequests.has(conversationId)) return;
    const conversation = db.getConversation(conversationId);
    if (!conversation || conversation.title_source !== "default" || conversation.archived_at || conversation.deletion_state !== "active") return;
    const engineId = engineForModel((jobId ? db.getJob(jobId)?.agent_model : null) ?? conversation.agent_model);
    const project = conversation.project_id ? db.getProject(conversation.project_id) : undefined;
    if (!project) return;
    // Submission and queue dispatch can both reach this function, including
    // after a restart. A message gets one attempt; a new message can retry.
    if (triggerMessageId && db.hasConversationTitleAttemptForMessage(conversationId, triggerMessageId)) return;
    const latestAudit = db.getLatestConversationTitleAudit(conversationId);
    if (latestAudit?.status === "running" || (!triggerMessageId && latestAudit?.status === "succeeded")) return;
    if (latestAudit?.status === "failed") {
      if (latestAudit.error === "worker_upgrade_required" && !remoteWorkers.supportsTitleAgent(project.executor_id, "codex")) return;
      const remoteTitleNowAvailable = latestAudit.error === "worker_upgrade_required";
      const completedAt = latestAudit.completed_at ? Date.parse(latestAudit.completed_at) : Date.now();
      // Repeated remote imports keep their cooldown; an explicit new message
      // should not have to wait five minutes to recover a default title.
      if (!triggerMessageId && !retryOf && !remoteTitleNowAvailable && Date.now() - completedAt < 5 * 60_000) return;
    }
    const requestText = extractTitleRequestText(content);
    if (!requestText) return;
    const attachmentNames = messageId ? db.listFilesForMessage(messageId).map((file) => file.original_name) : [];
    const directoryName = projectDirectoryName(project.root_path);
    const executor = project.executor_id === TENANT_LOCAL_EXECUTOR_ID ? tenantExecutorView() : remoteWorkers.executor(project.executor_id);
    const context = {
      requestText, projectName: project.name, projectDirectory: directoryName, attachmentNames, trigger,
      userId: conversation.user_id, executorId: project.executor_id, engineId,
    } as const;
    const auditId = newId();
    const startedAt = new Date().toISOString();
    const startedMs = Date.now();
    db.createConversationTitleAudit({
      id: auditId, conversation_id: conversation.id, user_id: conversation.user_id, project_id: project.id,
      executor_id: project.executor_id, trigger,
      model: CONVERSATION_TITLE_CODEX_MODEL,
      reasoning_effort: CONVERSATION_TITLE_REASONING_EFFORT, prompt_version: CONVERSATION_TITLE_PROMPT_VERSION,
      request_excerpt: conversationTitleAuditExcerpt(requestText), request_sha256: crypto.createHash("sha256").update(requestText, "utf8").digest("hex"),
      context_json: JSON.stringify({
        projectName: project.name, projectDirectory: directoryName, attachmentNames,
        requestCharacters: Array.from(requestText).length, executorName: executor?.machineName ?? null,
        executorKind: executor?.kind ?? null, codexVersion: executor?.runtime?.installedVersion ?? null,
        ...(retryOf ? { retryOf } : {}),
        sourceMessageId: messageId ?? null, triggerMessageId: triggerMessageId ?? null, engineId: "codex", conversationEngineId: engineId,
      }),
      started_at: startedAt,
    });
    const request = conversationTitles.generate(context).then((title) => {
      if (!title) throw new Error("invalid_output");
      let applied = false;
      db.sqlite.exec("BEGIN IMMEDIATE");
      try {
        const source = retryOf ? retryableTitleSource(conversation, project, auditId) : undefined;
        if (!retryOf || (source && source.first.id === messageId && source.first.content === content
          && JSON.stringify(db.listFilesForMessage(source.first.id).map((file) => file.original_name)) === JSON.stringify(attachmentNames))) {
          applied = db.setAiConversationTitleIfDefault(conversationId, title);
        }
        db.finishConversationTitleAudit(auditId, { status: "succeeded", outputTitle: title, applied, completedAt: new Date().toISOString(), durationMs: Date.now() - startedMs });
        db.sqlite.exec("COMMIT");
      } catch (error) {
        db.sqlite.exec("ROLLBACK");
        throw error;
      }
      if (applied) {
        if (jobId) publish(jobId, "conversation_title", { title });
        const updated = db.getConversation(conversationId);
        if (updated) publishConversationChanged(updated);
        if (!retryOf && engineId === "codex") void runner.renameRemoteThread(conversationId, title).catch(() => undefined);
      }
    }).catch((error) => {
      try { db.finishConversationTitleAudit(auditId, { status: "failed", error: conversationTitleAuditError(error), completedAt: new Date().toISOString(), durationMs: Date.now() - startedMs }); } catch { /* App shutdown can close SQLite before a detached naming request returns. */ }
    }).finally(() => titleRequests.delete(conversationId));
    titleRequests.set(conversationId, request);
    return auditId;
  }

  function scheduleConversationTitle(conversationId: string, messageId: string, content: string, jobId?: string): void {
    if (config.maxActiveWorkflows > 0 && jobId && db.getJob(jobId)?.status !== "running") return;
    const message = db.getMessage(messageId);
    if (!message || message.conversation_id !== conversationId || message.role !== "user" || message.is_internal) return;
    const firstMessage = db.getFirstUserMessage(conversationId);
    const source = firstMessage && extractTitleRequestText(firstMessage.content) ? firstMessage : { id: messageId, content };
    scheduleGeneratedConversationTitle(conversationId, source.content, jobId, "first_message", source.id, messageId);
  }

  function scheduleImportedConversationTitle(conversationId: string): void {
    const firstMessage = db.getFirstUserMessage(conversationId);
    if (firstMessage) scheduleGeneratedConversationTitle(conversationId, firstMessage.content, undefined, "remote_import", firstMessage.id);
  }

  function recordUserCancelledJob(job: JobRow): void {
    if (db.getJob(job.id)?.status !== "cancelled" || !db.getConversation(job.conversation_id)) return;
    if (!db.jobHasExecutionHistory(job.id)) return;
    db.captureJobRecovery(job.id, "cancelled", "用户主动停止任务");
    if (db.hasJobEvent(job.id, "cancellation_summary")) return;
    db.addMessage({
      id: newId(), conversation_id: job.conversation_id, role: "assistant",
      content: buildUserCancellationSummary(db.listEvents(job.id)), created_at: new Date().toISOString(),
    });
    db.appendEvent(job.id, "cancellation_summary", { recorded: true });
  }

  async function stopConversationJobs(conversationId: string, recordCancellation = true): Promise<void> {
    const cancelledWakeCount = db.cancelArmedWakePlansForConversation(conversationId);
    if (cancelledWakeCount) {
      const conversation = db.getConversation(conversationId);
      if (conversation) publishConversationChanged(conversation);
    }
    const activeJobs = db.listActiveJobsForConversation(conversationId);
    for (const job of activeJobs) {
      if (job.status === "queued" && db.cancelQueuedJob(job.id)) {
        publish(job.id, "done", { status: "cancelled", message: "任务已停止" });
        continue;
      }
      if (job.status !== "running") continue;
      if (runner.cancel(job.id)) continue;
      if (db.getJob(job.id)?.status === "running") {
        db.finishJob(job.id, conversationId, "cancelled", "任务已停止");
        publish(job.id, "done", { status: "cancelled", message: "任务已停止" });
      }
    }
    publishQueuePositions();
    if (config.queueAutoStart) scheduleQueuePump();

    const deadline = Date.now() + 15_000;
    while (db.listActiveJobsForConversation(conversationId).length > 0) {
      if (Date.now() >= deadline) throw new Error("相关任务未能在限定时间内停止，请稍后重试。");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (recordCancellation) for (const job of activeJobs) recordUserCancelledJob(job);
  }

  type DispatchBlock = "workflow_running" | "workflow_exit_unverified" | "workflow_closing" | "workflow_paused" | "workflow_limit" | "memory_watermark" | "memory_unavailable" | "global_limit" | "user_limit" | "executor_limit" | "disk_watermark" | "executor_unavailable" | "cold_storage";

  let diskSpaceSample: { sampledAt: number; bytes: number } | null = null;
  function availableDiskBytes(forceRefresh = false): number {
    if (!forceRefresh && diskSpaceSample && Date.now() - diskSpaceSample.sampledAt < 2_000) return diskSpaceSample.bytes;
    try {
      const roots = [...new Set([config.dataRoot, config.tenantRoot])];
      const bytes = Math.min(...roots.map((root) => {
        const stat = fs.statfsSync(root);
        return Number(stat.bavail) * Number(stat.bsize);
      }));
      diskSpaceSample = { sampledAt: Date.now(), bytes };
      return bytes;
    } catch {
      // An unreadable filesystem status is fail-closed for new work. Existing
      // jobs continue and operators retain a clear queue reason.
      diskSpaceSample = { sampledAt: Date.now(), bytes: 0 };
      return diskSpaceSample.bytes;
    }
  }

  const uploadCapacity = new UploadCapacity(db.sqlite,config);
  const resumableUploads = new ResumableUploadService({ db, config, capacity:uploadCapacity, maximumStoredBytesForUser });

  function dispatchBlock(conversationId: string, preheat = true): DispatchBlock | null {
    const conversation = db.getConversation(conversationId);
    if (!conversation) return "executor_unavailable";
    const workflowBlock=db.workflows.admissionBlock(conversationId);
    if(workflowBlock)return workflowBlock.code;
    if(config.storageLifecycleEnabled){
      const nativePending=Boolean(db.sqlite.prepare(`SELECT 1 FROM storage_native_units WHERE conversation_id=? AND state IN ('verified','isolating','isolated','evicting','cold','restoring')
        AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.lineage.threads') t WHERE json_extract(t.value,'$.id')=?)`).get(conversationId,conversation.codex_thread_id));
      if(nativePending || conversation.cold_storage_state!=='local'){
        if (!preheat) return 'cold_storage';
        const storage=db.getConversationStorage(conversationId);
        if(storage && ['local','cold','error'].includes(storage.state)){
          db.transitionConversationStorage(conversationId,[storage.state],'restoring','execution_preheat',{last_error:null});
          publishConversationChanged(db.getConversation(conversationId)!);
        }
        scheduleColdRestore(conversationId,conversation.user_id);
        return 'cold_storage';
      }
    }
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) return "cold_storage";
    const project = conversation.project_id ? db.getProjectForUser(conversation.project_id, conversation.user_id) : undefined;
    if (config.taskMemoryGuard && !workerIdFromExecutor(project?.executor_id ?? "")) {
      const blocked = memoryDispatchBlock((config.readAvailableMemory ?? availableHostMemory)());
      if (blocked) return blocked === "MEMORY_WAIT" ? "memory_watermark" : "memory_unavailable";
    }

    // CODEX_WEB is the explicitly trusted host operator account. Its jobs do not
    // consume the shared-user concurrency budget and are not capped by the
    // server-side user/host-executor defaults. Remote Workers still enforce
    // their own per-device capacity in canDispatchConversation().
    if (!isHostRootUser(conversation.user_id)) {
      if (db.countRunningJobsExcludingUser(HOST_ROOT_USER_ID) >= config.maxGlobalRunningJobs) return "global_limit";
      if (db.countRunningJobsForUser(conversation.user_id) >= config.maxRunningJobsPerUser) return "user_limit";
      if (project && db.countRunningJobsForExecutorExcludingUser(project.executor_id, HOST_ROOT_USER_ID) >= config.maxRunningJobsPerExecutor) return "executor_limit";
    }
    if (availableDiskBytes() < config.minimumFreeDiskBytes) return "disk_watermark";
    if (!runner.canDispatchConversation(conversationId)) return "executor_unavailable";
    return null;
  }

  function fairDispatchOrder<T extends { id: string; conversation_id: string; created_at: string }>(candidates: T[]): T[] {
    if (candidates.length < 2) return candidates;
    const owners = new Map<string, string>();
    const runningByUser = new Map<string, number>();
    return candidates.map((candidate, originalIndex) => {
      const conversationId = candidate.conversation_id;
      let userId = owners.get(conversationId);
      if (userId === undefined) {
        userId = db.getConversation(conversationId)?.user_id ?? "";
        owners.set(conversationId, userId);
      }
      let running = runningByUser.get(userId);
      if (running === undefined) {
        running = userId ? db.countRunningJobsForUser(userId) : Number.MAX_SAFE_INTEGER;
        runningByUser.set(userId, running);
      }
      return { candidate, originalIndex, priority: realtimeVoicePriority(db, candidate.id), running };
    }).sort((left, right) => right.priority - left.priority || left.running - right.running || left.originalIndex - right.originalIndex)
      .map(({ candidate }) => candidate);
  }

  function dispatchBlockLabel(reason: DispatchBlock): string {
    return ({
      workflow_running: "等待同一任务的当前执行完成",
      workflow_exit_unverified: "上轮退出尚未确认，等待核验（不会自动重放）",
      workflow_closing: "本项正在核验收尾，名额尚未释放",
      workflow_paused: "修改队列已暂停，等待核查",
      workflow_limit: "等待完整修改任务完成验收和收尾（暂不启动设计或执行）",
      memory_watermark: MEMORY_WAIT_MESSAGE,
      memory_unavailable: MEMORY_GUARD_MESSAGE,
      global_limit: `等待全局并发槽位（上限 ${config.maxGlobalRunningJobs}）`,
      user_limit: `等待当前账号并发槽位（上限 ${config.maxRunningJobsPerUser}）`,
      executor_limit: `等待执行器并发槽位（安全上限 ${config.maxRunningJobsPerExecutor}）`,
      disk_watermark: "磁盘可用空间低于安全水位，任务已保留在队列",
      executor_unavailable: "等待目标执行器上线或释放容量",
      cold_storage: "正在恢复冷存储历史，恢复完成后自动继续",
    })[reason];
  }

  function publishQueuePositions(): void {
    const maintenancePhase = codexUpdateMaintenancePhase();
    for (const queued of db.listQueuedJobs()) {
      const queuePosition = db.getQueuePosition(queued.id) ?? 1;
      const jobsAhead = Math.max(0, queuePosition - 1);
      const conversation = db.getConversation(queued.conversation_id);
      const project = conversation?.project_id ? db.getProject(conversation.project_id) : undefined;
      const executor = project ? remoteWorkers.executor(project.executor_id) : undefined;
      const waitingForRemote = Boolean(project && workerIdFromExecutor(project.executor_id) && executor?.status !== "online");
      const blocked = dispatchBlock(queued.conversation_id);
      const retry = db.getJobAttemptState(queued.id);
      const retryWaiting = Boolean(retry?.nextAttemptAt && retry.nextAttemptAt > new Date().toISOString());
      publish(queued.id, "status", {
        status: "queued",
        queuePosition,
        jobsAhead,
        // Durable admission is not necessarily a resource wait. Distinguish
        // an immediately dispatchable task from work that cannot start yet.
        starting: config.queueAutoStart && maintenancePhase === "idle" && !retryWaiting
          && !waitingForRemote && !blocked && jobsAhead === 0,
        label: maintenancePhase !== "idle"
          ? maintenanceQueueGuidance[maintenancePhase]
          : retry?.resourceWait && retry.nextAttemptAt && retry.nextAttemptAt > new Date().toISOString() ? (retry.resourceWait === "MEMORY_WAIT" ? MEMORY_WAIT_MESSAGE : MEMORY_GUARD_MESSAGE)
          : retry?.nextAttemptAt && retryWaiting ? `${retry.retryKind === "routing" ? "上游路由连接暂时不可用" : "模型容量等待中"}，将于 ${new Date(retry.nextAttemptAt).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}（北京时间）自动继续`
          : waitingForRemote ? `等待 ${executor?.machineName ?? "远程电脑"} 上线`
          : blocked ? (blocked.startsWith("workflow_") ? db.workflows.block(queued.conversation_id) : null) ?? dispatchBlockLabel(blocked)
          : jobsAhead === 0 ? "任务即将开始" : `正在等待本会话前面的 ${jobsAhead} 个任务运行完毕`,
      });
    }
  }

  async function runQueuedJob(job: JobRow): Promise<void> {
    try {
      const conversation = db.getConversation(job.conversation_id);
      const message = job.message_id ? db.getMessage(job.message_id) : undefined;
      if (!conversation || !message) {
        db.finishJob(job.id, job.conversation_id, "failed", "排队任务的数据不完整");
        publish(job.id, "failed", { status: "failed", message: "排队任务的数据不完整" });
        return;
      }
      const selection = repairAgentSelection(optionsForConversation(conversation), job.agent_model, job.reasoning_effort);
      scheduleConversationTitle(conversation.id, message.id, message.content, job.id);
      await runner.run(job.id, conversation.id, (isHostRootUser(conversation.user_id) && dotStore.isCoordinator(conversation.user_id, conversation.id) ? DOT_INSTRUCTIONS + "\n当前用户消息来源 ID：" + message.id + "\n有来源状态：" + dotStore.boundedContext(conversation.user_id).text + "\n\n" : "") + agentPrompt(message.content, message.quote_excerpt), db.listFilesForMessage(message.id), selection);
    } catch (error) {
      const message = error instanceof Error ? error.message : "任务执行失败";
      if (db.getJob(job.id)?.status === "running") {
        db.finishJob(job.id, job.conversation_id, "failed", message);
        publish(job.id, "failed", { status: "failed", message });
      }
    } finally {
      db.workflows.settled(job.id);
      const completedConversation = db.getConversation(job.conversation_id);
      if (completedConversation) publishConversationChanged(completedConversation);
      publishQueuePositions();
      await pumpQueue();
    }
  }

  async function pumpQueue(): Promise<void> {
    if (queuePumpBusy || shuttingDown) return;
    if (codexUpdateMaintenanceActive()) {
      if (!maintenanceQueueWaiting) {
        maintenanceQueueWaiting = true;
        publishQueuePositions();
      }
      wakeQueueAfterMaintenance();
      return;
    }
    maintenanceQueueWaiting = false;
    queuePumpBusy = true;
    try {
      db.workflows.reconcileUnstarted();
      db.workflows.admitExternal();
      for (;;) {
        if (shuttingDown) break;
        if (codexUpdateMaintenanceActive()) {
          maintenanceQueueWaiting = true;
          publishQueuePositions();
          wakeQueueAfterMaintenance();
          break;
        }
        let job = fairDispatchOrder(db.listRunnableQueuedJobs()).find((candidate) => !dispatchBlock(candidate.conversation_id));
        const pending = fairDispatchOrder(db.listDispatchablePendingPrompts()).find((candidate) => !dispatchBlock(candidate.conversation_id));
        if (!job || (pending && realtimeVoicePriority(db,pending.id)>realtimeVoicePriority(db,job.id))) {
          if (pending) {
            job = db.materializePendingPrompt(pending.id, newId(), newId());
            if (!job) continue;
            if (pending.voiceSubmission?.slot_at || pending.steer_continuation ||
                db.sqlite.prepare("SELECT 1 FROM pending_prompts WHERE target_pending_id=? LIMIT 1").get(pending.id))
              scheduleBackground("voice_after_direct", () => voiceSubmissions.pump());
          }
        }
        if (!job) break;
        // A maintenance marker may appear after the queue lookup. Keep the
        // materialized job queued and stop before reserving or launching it.
        if (codexUpdateMaintenanceActive()) {
          maintenanceQueueWaiting = true;
          publishQueuePositions();
          wakeQueueAfterMaintenance();
          break;
        }
        // Reserve the conversation synchronously before launching the async
        // runner. This lets other conversations start immediately while keeping
        // every turn in this conversation strictly serial.
        try { db.updateJob(job.id, "running"); }
        catch (error) { if (error instanceof Error && /WORKFLOW_/.test(error.message)) break; throw error; }
        // The publisher can close its gate between the last marker read and
        // this database write. Recheck after reserving so an idle observation
        // can never race into launching a task during the production switch.
        if (codexUpdateMaintenanceActive()) {
          db.updateJob(job.id, "queued");
          db.workflows.settled(job.id);
          maintenanceQueueWaiting = true;
          publishQueuePositions();
          wakeQueueAfterMaintenance();
          break;
        }
        db.updateConversation(job.conversation_id, { status: "running" });
        const startedConversation = db.getConversation(job.conversation_id);
        if (startedConversation) publishConversationChanged(startedConversation);
        // Account validation and context preparation can take seconds. Publish
        // the reserved state before that work so SSE/replay does not retain queued.
        publish(job.id, "status", { status: "running", starting: true, label: "正在准备执行" });
        trackBackground("queued_job", runQueuedJob(job));
      }
    } finally {
      queuePumpBusy = false;
      publishQueuePositions();
      scheduleCapacityQueueWake();
    scheduleMemoryQueueWake();
    }
  }

  function remoteTransferToken(req: Request): string {
    const authorization = readBearerToken(req.get("authorization"));
    if (authorization) return authorization;
    // Temporary compatibility for Worker <=1.14.0. The dedicated Nginx log
    // format never records args; remove this fallback after all nodes upgrade.
    if (typeof req.query.token !== "string") return "";
    console.warn(JSON.stringify({
      level: "warn",
      event: "remote_transfer_query_token_compat",
      requestId: (req as AuthenticatedRequest).requestId,
      method: req.method,
      path: req.path,
      userAgent: String(req.get("user-agent") ?? "").slice(0, 160),
    }));
    return req.query.token;
  }

  const app = express();
  app.set("trust proxy", "loopback");
  app.enable("strict routing");
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const supplied = String(req.get("x-request-id") ?? "").trim();
    const requestId = /^[a-zA-Z0-9_-]{8,80}$/.test(supplied) ? supplied : crypto.randomUUID();
    (req as AuthenticatedRequest).requestId = requestId;
    res.locals.requestId = requestId;
    res.setHeader("X-Request-ID", requestId);
    next();
  });
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:"], connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }));
  app.use(cookieParser());
  const remoteTransferPrefix = `${config.basePath}/api/remote-worker-files/`;
  const transferScopePattern = "[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
  const remoteJobOutputPattern = new RegExp(`^(${transferScopePattern})/output$`, "i");
  const remoteFetchOutputPattern = new RegExp(`^fetch/(${transferScopePattern})$`, "i");
  const remoteJobInputPattern = new RegExp(`^(${transferScopePattern})/input/(${transferScopePattern})$`, "i");
  app.use((req, res, next) => {
    if (!req.path.startsWith(remoteTransferPrefix)) return next();
    const relativePath = req.path.slice(remoteTransferPrefix.length);
    const token = remoteTransferToken(req);
    const jobOutput = req.method === "PUT" ? remoteJobOutputPattern.exec(relativePath) : null;
    if (jobOutput) {
      if (!remoteWorkers.authorizeArtifactUpload(jobOutput[1], token)) {
        return res.status(404).json({ code: "REMOTE_TRANSFER_UNAUTHORIZED", error: "文件传输凭据无效或任务已结束。" });
      }
      res.locals.remoteTransferToken = token;
      return next();
    }
    const fetchOutput = req.method === "PUT" ? remoteFetchOutputPattern.exec(relativePath) : null;
    if (fetchOutput) {
      if (!remoteWorkers.authorizeFetchedArtifactUpload(fetchOutput[1], token)) {
        return res.status(404).json({ code: "REMOTE_TRANSFER_UNAUTHORIZED", error: "文件传输凭据无效或请求已结束。" });
      }
      res.locals.remoteTransferToken = token;
      return next();
    }
    const jobInput = req.method === "GET" ? remoteJobInputPattern.exec(relativePath) : null;
    if (jobInput) {
      if (!remoteWorkers.inputFile(jobInput[1], jobInput[2], token)) {
        return res.status(404).json({ code: "REMOTE_TRANSFER_UNAUTHORIZED", error: "文件传输凭据无效或任务已结束。" });
      }
      res.locals.remoteTransferToken = token;
      return next();
    }
    return next();
  });
  const jsonParser = express.json({ limit: "1mb" });
  app.use((req, res, next) => {
    // Remote Worker transfers are raw files, even when their MIME type is
    // application/json. Leave them untouched for the route-local authenticated
    // streaming handler instead of applying the normal 1 MiB API JSON parser.
    if (req.method === "PUT" && /(?:^|\/)api\/remote-worker-files\//.test(req.path)) return next();
    return jsonParser(req, res, next);
  });

  const router = express.Router();
  const api = express.Router();
  api.get("/instance", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(publicInstanceConfig(config.instance));
  });

  api.get("/instance", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(publicInstanceConfig(config.instance));
  });

  api.get("/health", (_req, res) => res.json({ ok: true, service: "codex-web", time: new Date().toISOString() }));

  api.get("/remote-worker-release/:version/manifest.json", (req, res) => {
    if (!remoteWorkers.authorizeReleaseDownload(req.get("authorization"))) {
      return res.status(404).json({ error: "Worker 发布包不存在。" });
    }
    const manifest = remoteWorkers.releaseManifest();
    if (!manifest || req.params.version !== manifest.version) return res.status(404).json({ error: "Worker 发布包不存在。" });
    res.setHeader("Cache-Control", "private, no-store");
    return res.json(manifest);
  });

  api.get("/remote-worker-release/:version/archive", (req, res) => {
    if (!remoteWorkers.authorizeReleaseDownload(req.get("authorization"))) {
      return res.status(404).json({ error: "Worker 发布包不存在。" });
    }
    const manifest = remoteWorkers.releaseManifest();
    if (!manifest || req.params.version !== manifest.version) return res.status(404).json({ error: "Worker 发布包不存在。" });
    res.setHeader("Cache-Control", "private, no-store");
    const platform = req.query.platform === "darwin-universal" ? "darwin-universal" : "win32-x64";
    const archive = platform === "darwin-universal" ? manifest.platforms?.[platform] : (manifest.platforms?.[platform] ?? manifest.archive);
    if (!archive) return res.status(404).json({ error: "Worker 发布包不存在。" });
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", platform === "darwin-universal" ? "application/gzip" : "application/zip");
    res.setHeader("Content-Length", String(archive.size));
    res.setHeader("Content-Disposition", `attachment; filename="${archive.fileName}"`);
    res.setHeader("X-Checksum-SHA256", archive.sha256);
    return res.sendFile(archive.fileName, { root: config.remoteWorkerReleaseRoot });
  });

  api.get("/remote-worker-bootstrap/:platform/:token", (req, res) => {
    const platform = String(req.params.platform) as RemoteWorkerBootstrapPlatform;
    if (platform !== "win32-x64" && platform !== "darwin-universal") return res.status(404).send("Worker 安装包不存在。\n");
    const token = String(req.params.token);
    if (!remoteWorkers.bootstrapGrantValid(token, platform)) return res.status(404).send("Worker 安装链接已过期，请回 Codex Web 重新生成。\n");
    const release = remoteWorkers.releaseManifest();
    if (!release) return res.status(404).send("Worker 发布包不存在。\n");
    const baseUrl = config.publicBaseUrl.replace(/\/$/, "") || `http://127.0.0.1:${config.port}${config.basePath}`;
    const script = bootstrapScript(platform, { baseUrl, token, version: release.version });
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", script.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${script.fileName}"`);
    return res.send(script.body);
  });

  api.post("/remote-worker-bootstrap/exchange", (req, res) => {
    const platform = req.body?.platform as RemoteWorkerBootstrapPlatform;
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    if ((platform !== "win32-x64" && platform !== "darwin-universal") || !token) return res.status(400).json({ error: "Worker 配对信息无效。" });
    try {
      const exchanged = remoteWorkers.exchangeBootstrapGrant(token, platform);
      const baseUrl = config.publicBaseUrl.replace(/\/$/, "") || `http://127.0.0.1:${config.port}${config.basePath}`;
      return res.json({ enrollmentToken: exchanged.enrollmentToken, version: exchanged.version, archiveUrl: `${baseUrl}/api/remote-worker-release/${encodeURIComponent(exchanged.version)}/archive?platform=${encodeURIComponent(platform)}` });
    } catch (error) { return res.status(410).json({ error: error instanceof Error ? error.message : "Worker 安装链接已失效。" }); }
  });

  // DashScope fetches this short-lived, HMAC-signed URL without a browser
  // session. Keep it before the authentication middleware and expose no other
  // temporary files through this route.
  api.get("/transcription-audio/:fileName", (req, res) => transcription.serveSignedAudio(req, res));

  function decodedRemoteFileName(value: string | undefined, fallback: string): string {
    try { return decodeURIComponent(value ?? fallback); }
    catch { return fallback; }
  }

  function sendRemoteTransferError(res: Response, error: unknown) {
    const problem=uploadCapacityProblem(error);
    if(problem)return res.status(problem.status).json({code:problem.code,error:problem.message});
    if (error instanceof RemoteTransferError) {
      res.setHeader("X-Remote-Error", error.code);
      return res.status(error.status).json({ code: error.code, error: error.message });
    }
    console.error(JSON.stringify({ event: "remote_upload_rejected", requestId: res.locals.requestId,
      code: String((error as NodeJS.ErrnoException)?.code ?? "TRANSFER_FAILED").replace(/[^A-Z0-9_]/g, "").slice(0, 60) }));
    return res.status(500).json({ code: "REMOTE_TRANSFER_FAILED", error: "远程文件传输失败。" });
  }

  api.get("/remote-worker-files/:jobId/input/:fileId", (req, res) => {
    const token = String(res.locals.remoteTransferToken ?? "");
    const input = remoteWorkers.inputFile(String(req.params.jobId), String(req.params.fileId), token);
    if (!input) return res.status(404).json({ error: "文件传输凭据无效或任务已结束。" });
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", input.row.mime_type || "application/octet-stream");
    res.setHeader("Content-Length", String(input.row.size));
    return res.sendFile(path.basename(input.path), { root: path.dirname(input.path) });
  });

  api.put("/remote-worker-files/:jobId/output", async (req, res) => {
    const jobId = String(req.params.jobId);
    const token = String(res.locals.remoteTransferToken ?? "");
    if (!remoteWorkers.authorizeArtifactUpload(jobId, token)) {
      return res.status(404).json({ code: "REMOTE_TRANSFER_UNAUTHORIZED", error: "文件传输凭据无效或任务已结束。" });
    }
    let reservation: ReturnType<RemoteWorkerGateway["beginArtifactUpload"]>;
    try {
      const expectedSize = parseRemoteContentLength(req.headers["content-length"]);
      const slot = req.get("x-delivery-slot");
      const name = decodedRemoteFileName(req.get("x-file-name"), "output.bin");
      const mime = String(req.get("content-type") ?? "application/octet-stream");
      const entry = slot === undefined
        ? remoteWorkers.beginArtifactUpload(jobId, token, name, mime, expectedSize)
        : remoteWorkers.results.begin(jobId, token, slot, name, mime, expectedSize);
      if (entry && !("temporaryPath" in entry)) { req.resume(); return res.status(200).json({ artifact: entry }); }
      reservation = entry;
      if (!reservation) return res.status(409).json({ code: "REMOTE_TRANSFER_STALE", error: "任务已结束，无法继续上传。" });
      const received = await streamRemoteUpload(req, reservation.temporaryPath, expectedSize, uploadCapacity);
      const artifact = await remoteWorkers.completeArtifactUpload(reservation, received.size, received.sha256);
      if (!artifact) {
        await remoteWorkers.abortUpload(reservation);
        return res.status(409).json({ code: "REMOTE_TRANSFER_STALE", error: "任务已结束，上传结果未登记。" });
      }
      return res.status(201).json({ artifact });
    } catch (error) {
      if (reservation) await remoteWorkers.abortUpload(reservation);
      return sendRemoteTransferError(res, error);
    }
  });

  api.put("/remote-worker-files/fetch/:requestId", async (req, res) => {
    const requestId = String(req.params.requestId);
    const token = String(res.locals.remoteTransferToken ?? "");
    if (!remoteWorkers.authorizeFetchedArtifactUpload(requestId, token)) {
      return res.status(404).json({ code: "REMOTE_TRANSFER_UNAUTHORIZED", error: "文件传输凭据无效或请求已结束。" });
    }
    let reservation: ReturnType<RemoteWorkerGateway["beginFetchedArtifactUpload"]>;
    try {
      const expectedSize = parseRemoteContentLength(req.headers["content-length"]);
      reservation = remoteWorkers.beginFetchedArtifactUpload(
        requestId,
        token,
        decodedRemoteFileName(req.get("x-file-name"), "download.bin"),
        String(req.get("content-type") ?? "application/octet-stream"),
        expectedSize,
      );
      if (!reservation) return res.status(409).json({ code: "REMOTE_TRANSFER_STALE", error: "文件请求已结束，无法继续上传。" });
      const received = await streamRemoteUpload(req, reservation.temporaryPath, expectedSize, uploadCapacity);
      const artifact = await remoteWorkers.completeFetchedArtifactUpload(reservation, received.size, received.sha256);
      if (!artifact) {
        await remoteWorkers.abortUpload(reservation);
        return res.status(409).json({ code: "REMOTE_TRANSFER_STALE", error: "文件请求已结束，上传结果未登记。" });
      }
      return res.status(201).json({ artifact });
    } catch (error) {
      if (reservation) await remoteWorkers.abortUpload(reservation);
      return sendRemoteTransferError(res, error);
    }
  });

  const publicShareLimiter = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "公开文件访问过于频繁，请稍后再试。" },
  });

  function runtimeFile(req: Request, ticketId: string) {
    const ticket = webTickets.read(ticketId);
    if (!ticket) return undefined;
    const file = db.getFile(ticket.fileId);
    if (!file || file.presentation_mode !== "web" || file.sha256 !== ticket.sha256) return undefined;
    if (ticket.shareRevision !== null) {
      const active = db.getActivePublicFile(file.id);
      if (!active || active.share.revision !== ticket.shareRevision) return undefined;
    } else {
      const session = readSession(req, db, config);
      if (!session || session.token_hash !== ticket.sessionHash || !db.getFileForUser(file.id, session.user_id)) return undefined;
    }
    const conversation = db.getConversation(file.conversation_id);
    if (!conversation || conversation.deleted_at || conversation.deletion_state !== "active") return undefined;
    try { return { file, body: verifiedWebBody(file, resolveFilePath(file, conversation.user_id)) }; }
    catch { return undefined; }
  }

  api.head("/web-runtime/:ticket", publicShareLimiter, (req, res) => {
    publicResponseHeaders(res);
    const id = String(req.params.ticket);
    const valid = runtimeFile(req, id);
    if (valid) webTickets.keepAlive(id);
    return res.status(valid ? 204 : 404).end();
  });

  api.get("/web-runtime/:ticket", publicShareLimiter, (req, res) => {
    publicResponseHeaders(res);
    res.setHeader("Content-Security-Policy", WEB_RUNTIME_CSP);
    res.removeHeader("X-Frame-Options");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), clipboard-read=(), clipboard-write=()");
    const active = runtimeFile(req, String(req.params.ticket));
    if (!active || req.get("sec-fetch-dest") === "document") return res.status(404).end();
    return res.type("text/html; charset=utf-8").send(webRuntimeDocument(active.body, String(req.params.ticket)));
  });

  // A valid public content request may restore its exact original. Permission
  // and expiry are checked before any cloud work, then again by the handler.
  api.use('/files/:id',(req,res,next)=>{
    if(req.method!=='GET' || !/^\/(?:web-session\/public|preview\/public)(?:\/|$)/.test(req.path))return next();
    return publicShareLimiter(req,res,()=>{
    if(!storageAccess)return next();
    const active=db.getActivePublicFile(String(req.params.id));
    if(!active || !publicShareDocumentKind(active.file) || active.file.size>PUBLIC_FILE_READER_MAX_BYTES)return next();
    try{const state=storageAccess.ensure(active.file,active.share.user_id);if(state==='restoring')throw new Error('storage_restore_pending');if(state==='error')throw new Error('storage_restore_failed');return next();}
    catch(error){return storageRequestError(res,error);}
    });
  });
  api.get("/files/:id/web-session/public", (req, res) => {
    publicResponseHeaders(res);
    const active = activePublicDocument(String(req.params.id));
    if (!active || active.file.presentation_mode !== "web") return res.status(404).json({ error: "分享已到期、关闭或文件不存在。" });
    try { verifiedWebBody(active.file, active.absolute); }
    catch { return res.status(404).json({ error: "网页版本校验失败。" }); }
    const ticket = webTickets.issue(active.file, active.share.revision, null);
    return res.json({ title: JSON.parse(active.file.presentation_manifest!).title, ticket, src: `${config.basePath}/api/web-runtime/${ticket}`, revision: active.share.revision });
  });



  api.head("/files/:id/preview/public", publicShareLimiter, (req, res) => {
    publicResponseHeaders(res);
    const active=db.getActivePublicFile(String(req.params.id));
    if (!active || !isPersistedDeliverablePath(active.file.relative_path) || !publicShareDocumentKind(active.file) || active.file.size>PUBLIC_FILE_READER_MAX_BYTES) return res.status(404).end();
    return res.status(204).end();
  });
  api.get('/files/:id/storage-progress/public',publicShareLimiter,(req,res)=>{
    publicResponseHeaders(res);const active=db.getActivePublicFile(String(req.params.id));
    if(!active)return res.status(404).json({error:'分享已到期或关闭。'});
    return res.json(fileRestoreProgress(active.file,active.share.user_id));
  });

  api.get("/files/:id/preview/public", async (req, res) => {
    publicResponseHeaders(res);
    const fileId = String(req.params.id);
    const active = activePublicDocument(fileId);
    if (!active) return res.status(404).json({ error: "公开文件不存在，或分享已到期、关闭。" });
    if (active.file.presentation_mode === "web") {
      try {
        verifiedWebBody(active.file, active.absolute);
        const supplied = String(req.get("x-pp-view-id") ?? "");
        const viewId = /^[A-Za-z0-9_-]{8,100}$/.test(supplied) ? supplied : String(res.locals.requestId);
        db.recordPublicShareAccess(active.share.id, normalizedPublicIp(req), viewId, String(req.get("user-agent") ?? "").slice(0, 256) || null);
        return res.json({ file: { id: active.file.id, original_name: active.file.original_name, mime_type: active.file.mime_type, size: active.file.size, kind: active.file.kind, presentation_mode: "web" }, content: null });
      } catch { return res.status(404).json({ error: "网页版本不完整。" }); }
    }
    let content: string;
    const embeddedUrls = new Set<string>();
    try {
      content = await readerTextResources.content(active.absolute, (revision, index) => {
        const url = `${config.basePath}/api/files/${encodeURIComponent(fileId)}/preview/public/images/${revision}/${index}`;
        embeddedUrls.add(url);
        return url;
      });
    }
    catch { return res.status(404).json({ error: "公开文件不存在，或分享已到期、关闭。" }); }
    const assets = db.listPublicFileShareAssets(active.share.id).map((asset) => ({
      sourceRef: asset.source_ref,
      assetFileId: asset.asset_file_id,
    }));
    try {
      content = rewritePublicShareDocument(active.kind, content, assets, (assetFileId) => (
        `${publicOrigin(req)}${config.basePath}/api/files/${encodeURIComponent(fileId)}/preview/public/assets/${encodeURIComponent(assetFileId)}`
      ), embeddedUrls);
    } catch {
      return res.status(404).json({ error: "公开文件资源不完整。" });
    }
    if (!activePublicDocument(fileId)) return res.status(404).json({ error: "公开分享已到期或关闭。" });
    const suppliedViewId = String(req.get("x-codex-view-id") ?? "");
    const viewId = /^[A-Za-z0-9_-]{8,100}$/.test(suppliedViewId)
      ? suppliedViewId
      : String((req as AuthenticatedRequest).requestId ?? crypto.randomUUID());
    const userAgent = String(req.get("user-agent") ?? "").trim().slice(0, 256) || null;
    db.recordPublicShareAccess(active.share.id, normalizedPublicIp(req), viewId, userAgent);
    return res.json({
      file: {
        id: active.file.id,
        original_name: active.file.original_name,
        mime_type: active.file.mime_type,
        size: active.file.size,
        kind: active.file.kind,
      },
      content,
    });
  });

  api.get("/files/:id/preview/public/images/:revision/:index", publicShareLimiter, async (req, res) => {
    publicResponseHeaders(res);
    const active = activePublicDocument(String(req.params.id));
    if (!active || active.file.presentation_mode === "web" || !/^\d+$/.test(String(req.params.index)) || !/^[a-f0-9]{24}$/.test(String(req.params.revision))) return res.status(404).end();
    try {
      const image = await readerTextResources.image(active.absolute, String(req.params.revision), Number(req.params.index));
      if (!image || !activePublicDocument(String(req.params.id))) return res.status(404).end();
      res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.type(image.mime).send(image.body);
    } catch { return res.status(404).end(); }
  });

  api.get("/files/:id/preview/public/assets/:assetId", publicShareLimiter, async (req, res) => {
    publicResponseHeaders(res);
    const active = activePublicDocument(String(req.params.id));
    if (!active || active.file.presentation_mode === "web") return res.status(404).json({ error: "公开图片不存在，或分享已到期、关闭。" });
    const assetId = String(req.params.assetId);
    const mapping = db.listPublicFileShareAssets(active.share.id).find((asset) => asset.asset_file_id === assetId);
    const asset = mapping ? db.getFile(assetId) : undefined;
    const conversation = asset ? db.getConversation(asset.conversation_id) : undefined;
    if (!asset || !conversation || conversation.user_id !== active.share.user_id || conversation.deleted_at
      || asset.kind !== "output" || !isPublicShareImage(asset) || !isPersistedDeliverablePath(asset.relative_path)) {
      return res.status(404).json({ error: "公开图片不存在，或分享已到期、关闭。" });
    }
    let absolute: string;
    try { absolute = resolveFilePath(asset, active.share.user_id); }
    catch { return res.status(404).json({ error: "公开图片不存在，或分享已到期、关闭。" }); }
    try{await storageAccess?.read(asset,active.share.user_id);}catch(error){return storageRequestError(res,error);}
    let stat: fs.Stats;
    try { stat = fs.statSync(absolute); }
    catch { return res.status(404).json({ error: "公开图片不存在，或分享已到期、关闭。" }); }
    if (!stat.isFile() || stat.size !== asset.size) return res.status(404).json({ error: "公开图片不存在，或分享已到期、关闭。" });
    res.setHeader("Content-Type", fileResponseContentType(asset.mime_type));
    res.setHeader("Content-Length", String(stat.size));
    return res.sendFile(path.basename(absolute), { root: path.dirname(absolute) });
  });

  const automationLimiter = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "自动续跑请求过于频繁，请稍后再试。" },
  });

  function authenticatedAutomationJob(req: Request) {
    const jobId = String(req.params.jobId);
    const claims = verifyJobAutomationToken(config.sessionSecret, readBearerToken(req.get("authorization")));
    if (!claims || claims.jobId !== jobId) return null;
    const job = db.getJob(jobId);
    if (!job || job.status !== "running" || job.conversation_id !== claims.conversationId) return null;
    try {
      const workflow=db.workflows.assertJob(job.id);
      if (claims.workflowEpoch !== undefined ? claims.workflowEpoch !== workflow.epoch : workflow.epoch !== 0) return null;
    } catch { return null; }
    return job;
  }

  api.post("/automation/jobs/:jobId/workflow", automationLimiter, async (req, res) => {
    const job=authenticatedAutomationJob(req);
    if(!job)return res.status(401).json({error:"执行身份已结束或失效"});
    try {
      let workflow=db.workflows.assertJob(job.id);
      const action=req.body?.action;
      if(action==="phase" || action==="block")workflow=db.workflows.phase(job.id,String(req.body?.phase||""),action==="block");
      else if(action==="suspend") {
        if (req.body?.exclusiveWorkFinished!==true) throw new Error("先确认所有独占写入均已结束");
        const releases=db.sqlite.prepare("SELECT instance,request_id AS requestId,sha FROM workflow_open_releases WHERE workflow_id=?").all(workflow.id);
        if (releases.length) {
          const user=db.getConversation(job.conversation_id)!.user_id;
          if (!isHostRootUser(user)) throw new Error("需要宿主核对发布状态");
          await transferHost.verifyWorkflow(user,{kind:"validation_wait",releases});
        }
        workflow=db.workflows.suspendValidation(job.id,String(req.body?.wakePlanId??""),String(req.body?.checkpoint??""),Number(req.body?.revision));
      }
      else if(action==="track_release") {
        db.workflows.trackRelease(job.id,String(req.body?.instance||""),Number(req.body?.requestId),String(req.body?.sha||""));
        workflow=db.workflows.assertJob(job.id);
      }
      else if(action==="complete") {
        validateCompletionEvidence(req.body?.evidence);
        if(req.body.evidence.kind==="deployment") {
          const owner=db.getConversation(job.conversation_id)!.user_id;
          if(!isHostRootUser(owner))throw new Error("部署回执只允许宿主管理账号核验");
          await transferHost.verifyWorkflow(owner,req.body.evidence);
        }
        workflow=db.workflows.requestClose(job.id,Number(req.body?.revision),req.body?.evidence);
      } else if(action!=="status")throw new Error("action 必须是 status、phase、block、suspend 或 complete");
      return res.json(workflowReceipt(workflow, action, config.maxActiveWorkflows));
    }catch(error){return res.status(409).json({error:error instanceof Error?error.message:"工作流操作失败"});}
  });

  api.all("/automation/jobs/:jobId/transfers{/:transferId}{/:action}", automationLimiter, (req, res) => {
    const job = authenticatedAutomationJob(req);
    if (!job) return res.status(401).json({ error: "任务凭据无效或已经结束" });
    const owner = db.getConversation(job.conversation_id)?.user_id;
    if (!owner || !isHostRootUser(owner)) return res.status(403).json({ error: "节点互传仅对宿主管理账号开放" });
    return handleTransferRequest(req, res, owner, job.conversation_id);
  });

  function handleTransferRequest(req: Request, res: Response, userId: string, conversationId: string | null = null) {
    res.setHeader("Cache-Control", "private, no-store");
    const id = String(req.params.transferId ?? "");
    try {
      if (req.method === "GET" && id === "nodes") return res.json({ nodes: remoteWorkers.listExecutors().map(e => ({ id: e.id, name: e.machineName, status: e.status, capable: e.id === HOST_EXECUTOR_ID ? Boolean(config.hostRootSocketPath) : remoteWorkers.transferCapable(e.id) })) });
      if (req.method === "GET" && !id) return res.json({ transfers: nodeTransfers.list(userId) });
      if (req.method === "POST" && !id) return res.status(201).json({ transfer: nodeTransfers.create(userId, conversationId, req.body) });
      if (req.method === "POST" && req.params.action === "cancel") return res.json({ transfer: nodeTransfers.cancel(id, userId) });
      if (req.method === "GET" && id) { const transfer = nodeTransfers.get(id, userId); return transfer ? res.json({ transfer }) : res.status(404).json({ error: "传输不存在" }); }
      return res.status(405).json({ error: "不支持的传输操作" });
    } catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
  }

  mountOpportunityAutomation(api, db, authenticatedAutomationJob, config.tenantRoot);
  mountStorageAutomation(api,db,authenticatedAutomationJob,{enabled:Boolean(config.storageLifecycleEnabled),
    roots:{dataRoot:config.dataRoot,tenantRoot:config.tenantRoot,hostRootCodexHome:config.hostRootCodexHome,hostUserId:HOST_ROOT_USER_ID},
    hostRoots:{dataRoot:config.hostDataRoot??config.dataRoot,tenantRoot:config.hostTenantRoot,hostRootCodexHome:config.hostRootCodexHome,hostUserId:HOST_ROOT_USER_ID},
    restore:(user,id,kind)=>runner.restoreStorage(user,id,kind),readEvents:(user,input)=>runner.readStorageEvents(user,input)});
  mountDotAutomation(api, dotStore, authenticatedAutomationJob, dotHooks);
  mountJudgmentAutomation(api, db, authenticatedAutomationJob, (user,executor) => newConversationAgentSelection(user, optionsForExecutor(user,executor)));

  function wakeDeadline(value: unknown): string | null {
    const seconds = Number(value);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 365 * 24 * 60 * 60) return null;
    return new Date(Date.now() + seconds * 1000).toISOString();
  }

  function relativeWakeDeadline(currentDeadlineAt: string, value: unknown): string | null {
    const seconds = Number(value);
    const currentTimestamp = Date.parse(currentDeadlineAt);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 365 * 24 * 60 * 60 || !Number.isFinite(currentTimestamp)) return null;
    return new Date(currentTimestamp + seconds * 1000).toISOString();
  }

  function absoluteWakeDeadline(value: unknown): string | null {
    if (typeof value !== "string" || !value.trim()) return null;
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp) || timestamp > Date.now() + 365 * 24 * 60 * 60 * 1000) return null;
    return new Date(timestamp).toISOString();
  }

  function wakeText(value: unknown, max = 20_000): string {
    return typeof value === "string" ? value.trim().slice(0, max) : "";
  }

  function editableWakePrompt(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const prompt = value.trim();
    return prompt && prompt.length <= 20_000 ? prompt : null;
  }

  api.post("/automation/jobs/:jobId/wake-plans", automationLimiter, (req, res) => {
    const job = authenticatedAutomationJob(req);
    if (!job) return res.status(401).json({ error: "自动续跑凭据无效、已过期或任务已经结束。" });
    const mode = req.body?.mode as WakePlanMode;
    const deadlineAt = wakeDeadline(req.body?.delaySeconds);
    const successPrompt = wakeText(req.body?.successPrompt);
    const failurePrompt = mode === "event_or_deadline" ? wakeText(req.body?.failurePrompt) : successPrompt;
    const timeoutPrompt = mode === "event_or_deadline" ? wakeText(req.body?.timeoutPrompt) : successPrompt;
    const newConversation = req.body?.newConversation === true;
    if ((req.body?.newConversation !== undefined && typeof req.body.newConversation !== "boolean")
      || (req.body?.model !== undefined && typeof req.body.model !== "string")
      || (req.body?.reasoningEffort !== undefined && typeof req.body.reasoningEffort !== "string")
      || !deadlineAt || !["time", "event_or_deadline"].includes(mode) || !successPrompt || !failurePrompt || !timeoutPrompt) {
      return res.status(400).json({ error: "等待模式、时间或续跑指令无效。" });
    }
    const eventToken = mode === "event_or_deadline" ? crypto.randomBytes(32).toString("base64url") : null;
    try {
      const conversation = db.getConversation(job.conversation_id)!;
      const inheritedSelection = job.agent_model && job.reasoning_effort
        ? { model: job.agent_model, reasoningEffort: job.reasoning_effort }
        : conversationAgentSelection(conversation);
      const selection = req.body?.model !== undefined || req.body?.reasoningEffort !== undefined
        ? resolveAgentSelection(
          optionsForConversation(conversation),
          req.body?.model ?? inheritedSelection.model,
          req.body?.reasoningEffort ?? inheritedSelection.reasoningEffort,
        )
        : inheritedSelection;
      const plan = db.createWakePlan({
        id: newId(),
        conversationId: job.conversation_id,
        createdByJobId: job.id,
        mode,
        label: wakeText(req.body?.label, 120) || (mode === "time" ? "定时自动继续" : "等待外部事件"),
        runId: wakeText(req.body?.runId, 200) || null,
        deadlineAt,
        successPrompt,
        failurePrompt,
        timeoutPrompt,
        newConversation,
        selection,
        eventTokenHash: eventToken ? hashWakeEventToken(config.sessionSecret, eventToken) : null,
      });
      const sourceConversation = db.getConversation(job.conversation_id)!;
      const targetConversation = plan.target_conversation_id ? db.getConversation(plan.target_conversation_id) : undefined;
      publishConversationChanged(sourceConversation);
      if (targetConversation && targetConversation.id !== sourceConversation.id) {
        publishConversationChanged(targetConversation);
      }
      const baseUrl = config.publicBaseUrl.replace(/\/$/, "") || `http://127.0.0.1:${config.port}${config.basePath}`;
      return res.status(201).json({
        wakePlan: publicWakePlan(plan),
        sourceWorkflowId: db.workflows.forEntity("job",job.id)?.id,
        sourceConversationId: job.conversation_id,
        targetConversation: targetConversation ? { id: targetConversation.id, title: targetConversation.title, projectId: targetConversation.project_id } : undefined,
        signal: eventToken ? { url: `${baseUrl}/api/automation/wake-plans/${encodeURIComponent(plan.id)}/events`, token: eventToken } : undefined,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "等待计划创建失败。";
      return res.status(/UNIQUE constraint/i.test(message) ? 409 : 400).json({ error: /UNIQUE constraint/i.test(message) ? "这个会话已经有一个等待计划，请先取消或等待它触发。" : message });
    }
  });

  api.post("/automation/jobs/:jobId/wake-plans/:planId/cancel", automationLimiter, (req, res) => {
    const job = authenticatedAutomationJob(req);
    const plan = job ? db.getWakePlan(String(req.params.planId)) : undefined;
    if (!job || !plan || plan.created_by_job_id !== job.id) return res.status(401).json({ error: "自动续跑凭据无效。" });
    const cancelled = db.cancelWakePlan(plan.id);
    const conversation = db.getConversation(plan.conversation_id);
    if (conversation) publishConversationChanged(conversation);
    if (cancelled && config.queueAutoStart) scheduleQueuePump();
    return cancelled ? res.json({ wakePlan: publicWakePlan(cancelled) }) : res.status(409).json({ error: "等待计划已经触发或取消。" });
  });

  api.post("/automation/wake-plans/:planId/events", automationLimiter, (req, res) => {
    const plan = db.getWakePlan(String(req.params.planId));
    if (!plan || !wakeEventTokenMatches(plan, readBearerToken(req.get("authorization")))) return res.status(401).json({ error: "事件回执凭据无效。" });
    const eventId = wakeText(req.body?.eventId, 200);
    const kind = req.body?.kind as WakeEventKind;
    const summary = wakeText(req.body?.summary, 2_000) || null;
    if (!eventId || !["success", "failure", "heartbeat"].includes(kind)) return res.status(400).json({ error: "事件编号或状态无效。" });
    const result = recordWakeEvent(plan.id, eventId, kind, summary);
    return res.json({
      status: result.status,
      wakePlan: result.plan ? {
        id: result.plan.id,
        state: result.plan.state,
        deadlineAt: result.plan.deadline_at,
        triggerCause: result.plan.trigger_cause,
      } : undefined,
    });
  });

  api.use("/auth", (req, res, next) => {
    // Session responses contain user-specific, rapidly changing authentication
    // state. In particular, a cached unauthenticated response must never survive
    // a mobile tab restore or a later successful login.
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    // Existing tabs may still carry an ETag cached before these directives were
    // deployed. Ignore that legacy validator once so Express sends a full body.
    delete req.headers["if-none-match"];
    delete req.headers["if-modified-since"];
    next();
  });

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 8,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "尝试次数过多，请稍后再试。" },
  });

  const loginIpHash = (req: Request): string => crypto.createHmac("sha256", config.sessionSecret).update(normalizedPublicIp(req)).digest("hex");
  const loginBlocked = (req: Request, res: Response): boolean => {
    const state = db.getLoginThrottle(loginIpHash(req));
    const remaining = state?.blocked_until ? Date.parse(state.blocked_until) - Date.now() : 0;
    if (remaining <= 0) return false;
    const seconds = Math.ceil(remaining / 1000); res.setHeader("Retry-After", String(seconds));
    res.status(429).json({ error: `尝试次数过多，请${seconds}秒后再试。`, retryAfterSeconds: seconds }); return true;
  };
  const loginFailure = (req: Request) => db.recordLoginFailure(loginIpHash(req));
  api.post("/auth/login", loginLimiter, async (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const user = db.getUserByUsername(username);
    const passwordMatches = await bcrypt.compare(password, user?.password_hash || DUMMY_PASSWORD_HASH);
    const valid = Boolean(user && user.status === "active" && user.password_hash && passwordMatches);
    if (!valid || !user) return res.status(401).json({ error: "用户名或密码不正确。" });
    ensureUserDefaultProject(user.id);

    const token = crypto.randomBytes(32).toString("base64url");
    const csrfToken = crypto.randomBytes(24).toString("base64url");
    const expiresAt = new Date(Date.now() + config.sessionTtlHours * 3600_000);
    db.createSession(hashToken(token, config.sessionSecret), csrfToken, expiresAt.toISOString(), user.id);
    const forwardedProto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
    res.cookie(COOKIE_NAME, token, {
      httpOnly: true,
      secure: req.secure || forwardedProto === "https",
      sameSite: "strict",
      path: config.basePath || "/",
      expires: expiresAt,
    });
    const maintenancePhase = codexUpdateMaintenancePhase();
    return res.json({ authenticated: true, accountId: user.id, username: user.username, displayName: user.display_name, csrfToken, chatFontSize: db.getChatFontSize(user.id), features: db.getFeatureSelection(user.id), projectMode: true, dotEligible: isHostRootUser(user.id), maintenance: maintenancePhase !== "idle", maintenancePhase });
  });

  api.get("/auth/session", (req, res) => {
    const session = readSession(req, db, config);
    if (!session) return res.json({ authenticated: false });
    const maintenancePhase = codexUpdateMaintenancePhase();
    return res.json({ authenticated: true, accountId: session.user_id, username: session.username, displayName: session.display_name, csrfToken: session.csrf_token, chatFontSize: db.getChatFontSize(session.user_id), features: db.getFeatureSelection(session.user_id), projectMode: true, dotEligible: isHostRootUser(session.user_id), maintenance: maintenancePhase !== "idle", maintenancePhase });
  });

  api.use((req, res, next) => {
    const session = readSession(req, db, config);
    if (!session) return res.status(401).json({ error: "请先登录。" });
    res.locals.session = session;
    (req as AuthenticatedRequest).appSession = session;
    return next();
  });

  api.use((req, res, next) => {
    if (["GET", "HEAD"].includes(req.method)) {
      res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      delete req.headers["if-none-match"];
      delete req.headers["if-modified-since"];
    }
    return next();
  });

  api.use((req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const session = res.locals.session as SessionRow;
    if (req.get("x-csrf-token") !== session.csrf_token) return res.status(403).json({ error: "安全校验失败，请刷新页面后重试。" });
    const origin = req.get("origin");
    const expectedHost = String(req.headers["x-forwarded-host"] ?? req.get("host") ?? "").split(",")[0].trim();
    if (origin) {
      try {
        if (new URL(origin).host !== expectedHost) return res.status(403).json({ error: "请求来源不受信任。" });
      } catch {
        return res.status(403).json({ error: "请求来源不受信任。" });
      }
    }
    return next();
  });

  mountDotRoutes(api, dotStore, dotLive, dotHooks);
  api.get('/conversations/:id/voice', (req,res)=>{
    const session=res.locals.session as SessionRow;
    if(!db.getConversationForUser(String(req.params.id),session.user_id))return res.status(404).json({error:'会话不存在。'});
    return res.json(dotLive.availability(session,String(req.params.id)));
  });
  api.post('/conversations/:id/voice', (req,res)=>{
    try {return res.json(dotLive.ticket(res.locals.session as SessionRow,req.body?.takeover===true,String(req.params.id),req.body?.protocolVersion,req.body?.dialogueId));}
    catch(e){return res.status(e instanceof DotError?e.status:400).json({error:e instanceof Error?e.message:'无法开始通话。'});}
  });

  mountJudgmentRoutes(api, db, (user,executor) => newConversationAgentSelection(user, optionsForExecutor(user,executor)), cid => { const c = db.getConversation(cid); if(c) publishConversationChanged(c); });
  mountOpportunityRoutes(api, db, { tenantRoot: config.tenantRoot, activate: cid => { const c = db.getConversation(cid); return c ? (config.storageLifecycleEnabled?'local':activateConversation(c).state) : 'unavailable'; }, selection: (user, executor) => newConversationAgentSelection(user, optionsForExecutor(user, executor)), changed: cid => { const c = db.getConversation(cid); if (c) publishConversationChanged(c); if (config.queueAutoStart) scheduleQueuePump(); } });

  mountRecurringRoutes(api, db, (user, executor, model, effort) => resolveAgentSelection(optionsForExecutor(user, executor), model, effort));

  mountParaRoutes(api, { db, config, resolveFile: resolveExistingFilePath,
    restore: (id) => { const c = db.getConversation(id); if (c) activateConversation(c); },
    selection: (user, executor) => newConversationAgentSelection(user, optionsForExecutor(user, executor)),
    executorOnline: (executor) => executorView(executor)?.status === "online",
    maximumBytes: maximumStoredBytesForUser,
  });

  function readerRequestError(res: Response, error: unknown): Response {
    if (error instanceof ReaderUnavailableError) {
      return res.status(202).setHeader("Retry-After", "2").json({ code: error.code, restoring: true, error: error.message });
    }
    if (error instanceof ReaderRangeError) {
      if (error.code === "unsatisfiable") {
        const total = Number.isSafeInteger(error.resourceSize) && (error.resourceSize ?? -1) >= 0 ? error.resourceSize : "*";
        return res.status(416).setHeader("Content-Range", `bytes */${total}`).json({ code: "READER_RANGE_UNSATISFIABLE", error: error.message });
      }
      if (error.code === "too_large") return res.status(416).json({ code: "READER_RANGE_TOO_LARGE", error: error.message, maxBytes: config.readerRangeMaxBytes });
      return res.status(400).json({ code: "READER_RANGE_INVALID", error: error.message });
    }
    if (error instanceof ReaderIngestError) {
      const status = /大小上限|安全大小|在线阅读大小/i.test(error.message) ? 413 : 422;
      return res.status(status).json({ code: status === 413 ? "READER_FILE_TOO_LARGE" : "READER_INGEST_FAILED", error: error.message });
    }
    if (error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code === "ENOENT") {
      return res.status(404).json({ code: "READER_FILE_NOT_FOUND", error: "阅读资源不存在。" });
    }
    return res.status(500).json({ code: "READER_INTERNAL_ERROR", error: "阅读资源处理失败。" });
  }

  function readerVersionForRequest(versionId: string, session: SessionRow) {
    const version = db.getReadingVersion(versionId, session.user_id);
    if (!version) return undefined;
    // Keep progress/annotation APIs behind the same active conversation
    // boundary as the file preview route.  A tombstoned conversation may
    // still have rows during GC, but it must not accept new reader writes.
    return db.getFileForUser(version.file_id, session.user_id) ? version : undefined;
  }

  api.all("/transfers{/:transferId}{/:action}", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "节点互传仅对宿主管理账号开放" });
    return handleTransferRequest(req, res, session.user_id);
  });

  api.get("/reader/files/:id/manifest", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const file = db.getFileForUser(String(req.params.id), session.user_id);
    if (!file) return res.status(404).json({ error: "文件不存在。" });
    if (file.presentation_mode === "web") return res.status(415).json({ error: "交互网页请从运行入口打开。" });
    db.touchConversationActivity(file.conversation_id);
    try {
      const manifest = await reader.openFile(file, session.user_id);
      res.setHeader("Cache-Control", "private, no-store");
      return res.json(manifest);
    } catch (error) { return readerRequestError(res, error); }
  });

  api.get("/reader/versions/:id/manifest", async (req, res) => {
    const session = res.locals.session as SessionRow;
    try {
      const manifest = await reader.getManifest(String(req.params.id), session.user_id);
      if (!manifest) return res.status(404).json({ error: "阅读版本不存在。" });
      res.setHeader("Cache-Control", "private, no-store");
      return res.json(manifest);
    } catch (error) { return readerRequestError(res, error); }
  });

  api.get("/reader/versions/:versionId/units/:unitId", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const release = reader.reads.tryAcquire(session.user_id);
    if (!release) return res.status(429).setHeader("Retry-After", "1").json({ code: "READER_CONCURRENCY_LIMIT", error: `同一账号最多同时读取 ${config.readerMaxConcurrentReads} 个资源。` });
    try {
      const result = await reader.readUnit(String(req.params.versionId), String(req.params.unitId), session.user_id);
      if (!result) return res.status(404).json({ error: "阅读单元不存在或尚未解析完成。" });
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "private, no-store");
      return res.json({ unit: { id: result.unit.id, ordinal: result.unit.ordinal, href: result.unit.href, title: result.unit.title, mediaType: result.unit.media_type }, content: result.content });
    } catch (error) { return readerRequestError(res, error); }
    finally { release(); }
  });

  api.get("/reader/versions/:versionId/asset", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const assetPath = typeof req.query.path === "string" ? req.query.path : "";
    if (!assetPath || assetPath.length > 2_000) return res.status(400).json({ error: "资源路径无效。" });
    const release = reader.reads.tryAcquire(session.user_id);
    if (!release) return res.status(429).setHeader("Retry-After", "1").json({ code: "READER_CONCURRENCY_LIMIT", error: `同一账号最多同时读取 ${config.readerMaxConcurrentReads} 个资源。` });
    let handedOff = false;
    try {
      const asset = await reader.readAsset(String(req.params.versionId), assetPath, session.user_id);
      if (!asset) return res.status(404).json({ error: "阅读资源不存在。" });
      res.setHeader("Content-Type", asset.contentType);
      res.setHeader("Content-Length", String(asset.size));
      res.setHeader("Content-Disposition", "inline");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=3600");
      let released = false;
      const done = () => { if (!released) { released = true; release(); } };
      res.once("finish", done);
      res.once("close", done);
      res.once("error", done);
      const response = res.sendFile(path.basename(asset.absolute), { root: path.dirname(asset.absolute), dotfiles: "deny" }, (error) => {
        done();
        if (error && !res.headersSent) readerRequestError(res, error);
      });
      handedOff = true;
      return response;
    } catch (error) { return readerRequestError(res, error); }
    finally { if (!handedOff) release(); }
  });

  api.head("/reader/versions/:versionId/bytes", (req, res) => {
    const session = res.locals.session as SessionRow;
    let source: ReturnType<ReaderService["sourceFile"]>;
    try { source = reader.sourceFile(String(req.params.versionId), session.user_id); }
    catch (error) { return readerRequestError(res, error); }
    if (!source) return res.status(404).end();
    const format = reader.format(source.file);
    if (format !== "pdf" && format !== "epub") return res.status(415).end();
    const release = reader.reads.tryAcquire(session.user_id);
    if (!release) return res.status(429).setHeader("Retry-After", "1").end();
    try {
      // A successful metadata probe is still a reader call.  Touch before
      // ending HEAD so retention cannot evict an actively inspected source.
      db.touchReadingVersion(source.version.id, session.user_id);
      const stat = fs.lstatSync(source.absolute);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("not_file");
      if (stat.size !== source.file.size) return res.status(409).end();
      // HEAD has no response body, so it remains a successful metadata probe
      // even for a large PDF/EPUB. The 1 MiB ceiling applies to bytes actually
      // transferred by GET; a caller can still use Range on HEAD to validate
      // the exact bounded response it intends to request.
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", fileResponseContentType(source.file.mime_type));
      const range = parseReaderRange(typeof req.headers.range === "string" ? req.headers.range : undefined, stat.size, config.readerRangeMaxBytes);
      if (range) {
        res.status(206).setHeader("Content-Range", `bytes ${range.start}-${range.end}/${stat.size}`).setHeader("Content-Length", String(range.length));
      } else {
        res.setHeader("Content-Length", String(stat.size));
      }
      return res.end();
    } catch (error) {
      if (error instanceof ReaderRangeError || error instanceof ReaderIngestError) return readerRequestError(res, error);
      const availability = reader.ensureOriginalFileAvailable(source.file, session.user_id);
      if (availability === "restoring" || availability === "error") return readerRequestError(res, new ReaderUnavailableError());
      return readerRequestError(res, error);
    } finally { release(); }
  });

  api.get("/reader/versions/:versionId/bytes", (req, res) => {
    const session = res.locals.session as SessionRow;
    let source: ReturnType<ReaderService["sourceFile"]>;
    try { source = reader.sourceFile(String(req.params.versionId), session.user_id); }
    catch (error) { return readerRequestError(res, error); }
    if (!source) return res.status(404).json({ error: "阅读版本不存在。" });
    const format = reader.format(source.file);
    if (format !== "pdf" && format !== "epub") return res.status(415).json({ error: "该阅读版本不提供字节 Range 读取。" });
    const release = reader.reads.tryAcquire(session.user_id);
    if (!release) return res.status(429).setHeader("Retry-After", "1").json({ code: "READER_CONCURRENCY_LIMIT", error: `同一账号最多同时读取 ${config.readerMaxConcurrentReads} 个资源。` });
    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      release();
      try { db.touchReadingVersion(source.version.id, session.user_id); } catch { /* shutdown may close the DB after the stream ends */ }
    };
    res.once("finish", done); res.once("close", done); res.once("error", done);
    try {
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(source.absolute);
        if (stat.isSymbolicLink() || !stat.isFile()) throw new ReaderIngestError("原文件不是普通文件。");
      }
      catch (error) {
        const availability = reader.ensureOriginalFileAvailable(source.file, session.user_id);
        if (availability === "restoring" || availability === "error") throw new ReaderUnavailableError();
        throw error;
      }
      if (stat.size !== source.file.size) { done(); return res.status(409).json({ error: "文件大小已变化，请重新打开阅读器。" }); }
      const range = parseReaderRange(typeof req.headers.range === "string" ? req.headers.range : undefined, stat.size, config.readerRangeMaxBytes);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", fileResponseContentType(source.file.mime_type));
      res.setHeader("Cache-Control", "private, no-store");
      if (!range) {
        if (stat.size > config.readerRangeMaxBytes) { res.setHeader("Content-Range", `bytes */${stat.size}`); done(); return res.status(416).json({ code: "READER_RANGE_REQUIRED", error: "大文件阅读必须使用 Range 请求。" }); }
        res.setHeader("Content-Length", String(stat.size));
        const stream = fs.createReadStream(source.absolute);
        stream.once("error", (error) => { done(); if (!res.headersSent) readerRequestError(res, error); else res.destroy(error); });
        return stream.pipe(res);
      }
      res.status(206);
      res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${stat.size}`);
      res.setHeader("Content-Length", String(range.length));
      const stream = fs.createReadStream(source.absolute, { start: range.start, end: range.end });
      stream.once("error", (error) => { done(); if (!res.headersSent) readerRequestError(res, error); else res.destroy(error); });
      return stream.pipe(res);
    } catch (error) { done(); return readerRequestError(res, error); }
  });

  api.get("/reader/versions/:versionId/progress", (req, res) => {
    const session = res.locals.session as SessionRow;
    const versionId = String(req.params.versionId);
    if (!readerVersionForRequest(versionId, session)) return res.status(404).json({ error: "阅读版本不存在。" });
    db.touchReadingVersion(versionId, session.user_id);
    return res.json({ progress: db.getReadingProgress(versionId, session.user_id) ?? null });
  });

  api.put("/reader/versions/:versionId/progress", (req, res) => {
    const session = res.locals.session as SessionRow;
    const versionId = String(req.params.versionId);
    if (!readerVersionForRequest(versionId, session)) return res.status(404).json({ error: "阅读版本不存在。" });
    const unitId = req.body?.unitId == null ? null : String(req.body.unitId);
    if (unitId && !db.getReadingUnit(versionId, unitId, session.user_id)) return res.status(400).json({ error: "阅读单元不存在。" });
    const position = req.body?.position;
    if (!position || typeof position !== "object" || Array.isArray(position)) return res.status(400).json({ error: "阅读位置无效。" });
    const positionJson = JSON.stringify(position);
    if (positionJson.length > 8_192) return res.status(400).json({ error: "阅读位置过大。" });
    const progress = db.saveReadingProgress({ user_id: session.user_id, version_id: versionId, unit_id: unitId, position_json: positionJson });
    db.touchReadingVersion(versionId, session.user_id);
    return res.json({ progress });
  });

  api.get("/reader/versions/:versionId/annotations", (req, res) => {
    const session = res.locals.session as SessionRow;
    const versionId = String(req.params.versionId);
    if (!readerVersionForRequest(versionId, session)) return res.status(404).json({ error: "阅读版本不存在。" });
    db.touchReadingVersion(versionId, session.user_id);
    return res.json({ annotations: db.listReadingAnnotations(versionId, session.user_id) });
  });

  api.post("/reader/versions/:versionId/annotations", (req, res) => {
    const session = res.locals.session as SessionRow;
    const versionId = String(req.params.versionId);
    if (!readerVersionForRequest(versionId, session)) return res.status(404).json({ error: "阅读版本不存在。" });
    const type = req.body?.type as ReadingAnnotationType;
    const quoteText = typeof req.body?.quoteText === "string" ? req.body.quoteText.trim().slice(0, 20_000) : "";
    const noteTextInvalid = req.body?.noteText != null && typeof req.body.noteText !== "string";
    const noteText = req.body?.noteText == null ? null : typeof req.body.noteText === "string" ? req.body.noteText.trim().slice(0, 20_000) : null;
    const color = typeof req.body?.color === "string" && /^[a-z-]{1,20}$/i.test(req.body.color) ? req.body.color : "yellow";
    const locator = req.body?.locator;
    if (!(["highlight", "note"] as string[]).includes(type) || !quoteText || noteTextInvalid || (type === "note" && !noteText) || !locator || typeof locator !== "object" || Array.isArray(locator)) return res.status(400).json({ error: "标注内容无效。" });
    const locatorJson = JSON.stringify(locator);
    if (locatorJson.length > 8_192) return res.status(400).json({ error: "标注定位信息过大。" });
    const unitId = req.body?.unitId == null ? null : String(req.body.unitId);
    if (unitId && !db.getReadingUnit(versionId, unitId, session.user_id)) return res.status(400).json({ error: "阅读单元不存在。" });
    const annotation = db.createReadingAnnotation({ id: newId(), user_id: session.user_id, version_id: versionId, unit_id: unitId, type, quote_text: quoteText, note_text: noteText, color, locator_json: locatorJson });
    db.touchReadingVersion(versionId, session.user_id);
    return res.status(201).json({ annotation });
  });

  api.patch("/reader/annotations/:id", (req, res) => {
    const session = res.locals.session as SessionRow;
    const existing = db.getReadingAnnotation(String(req.params.id), session.user_id);
    if (!existing) return res.status(404).json({ error: "标注不存在。" });
    if (!readerVersionForRequest(existing.version_id, session)) return res.status(404).json({ error: "阅读版本不存在。" });
    const patch: Record<string, unknown> = {};
    if (typeof req.body?.noteText === "string") patch.note_text = req.body.noteText.trim().slice(0, 20_000);
    if (typeof req.body?.color === "string" && /^[a-z-]{1,20}$/i.test(req.body.color)) patch.color = req.body.color;
    const updated = db.updateReadingAnnotation(String(req.params.id), session.user_id, patch);
    db.touchReadingVersion(existing.version_id, session.user_id);
    return updated ? res.json({ annotation: updated }) : res.status(404).json({ error: "标注不存在。" });
  });

  api.delete("/reader/annotations/:id", (req, res) => {
    const session = res.locals.session as SessionRow;
    const existing = db.getReadingAnnotation(String(req.params.id), session.user_id);
    if (!existing) return res.status(404).json({ error: "标注不存在。" });
    if (!readerVersionForRequest(existing.version_id, session)) return res.status(404).json({ error: "阅读版本不存在。" });
    const deleted = db.deleteReadingAnnotation(String(req.params.id), session.user_id);
    if (deleted) db.touchReadingVersion(existing.version_id, session.user_id);
    return deleted ? res.status(204).end() : res.status(404).json({ error: "标注不存在。" });
  });

  api.options(["/uploads", "/uploads/:id"], (req, res) => resumableUploads.options(req, res));
  api.post("/uploads", (req, res) => resumableUploads.create(req, res, res.locals.session as SessionRow));
  api.head("/uploads/:id", (req, res) => resumableUploads.head(req, res, res.locals.session as SessionRow));
  api.patch("/uploads/:id", (req, res) => resumableUploads.patch(req, res, res.locals.session as SessionRow));
  api.delete("/uploads/:id", (req, res) => resumableUploads.terminate(req, res, res.locals.session as SessionRow));
  api.get("/uploads/:id/result", (req, res) => resumableUploads.result(req, res, res.locals.session as SessionRow));

  api.post("/auth/logout", (req, res) => {
    const token = req.cookies?.[COOKIE_NAME];
    if (token) db.deleteSession(hashToken(token, config.sessionSecret));
    res.clearCookie(COOKIE_NAME, { path: config.basePath || "/" });
    res.json({ ok: true });
  });

  api.get("/system/status", (_req, res) => {
    const session = res.locals.session as SessionRow;
    res.json(systemStatusPayload(session.user_id));
  });

  const codexAccountLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 6,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Codex 账号登录发起过于频繁，请稍后再试。" },
  });

  function codexAccountAdminSession(res: Response): SessionRow | null {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) {
      res.status(403).json({ error: "当前账号不能管理全局 Codex 账号。" });
      return null;
    }
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    return session;
  }

  function codexAccountExecutor(req: Request, res: Response): string | null {
    const value = typeof req.body?.executorId === "string" ? req.body.executorId
      : typeof req.query.executorId === "string" ? req.query.executorId
      : HOST_EXECUTOR_ID;
    const executor = remoteWorkers.executor(value);
    if (!executor) { res.status(404).json({ error: "执行机器不存在。" }); return null; }
    if (executor.status !== "online") { res.status(409).json({ error: `${executor.machineName} 当前离线。` }); return null; }
    if (!executor.codexAccountManagementCapable) { res.status(409).json({ error: "该节点需要先升级 Worker，才能管理 Codex 账号。" }); return null; }
    return value;
  }

  api.get("/codex-accounts", async (_req, res) => {
    const req = _req;
    const session = codexAccountAdminSession(res);
    if (!session) return;
    const executorId = codexAccountExecutor(req, res); if (!executorId) return;
    try { return res.json(await runner.listCodexAccounts(session.user_id, executorId)); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "Codex 账号读取失败。" }); }
  });

  api.get("/codex-accounts/reset-history", (req, res) => {
    if (!codexAccountAdminSession(res)) return;
    const executorId = typeof req.query.executorId === "string" ? req.query.executorId : HOST_EXECUTOR_ID;
    if (!remoteWorkers.executor(executorId)) return res.status(404).json({ error: "执行机器不存在。" });
    return res.json({ records: autoReset.history(executorId), enabled: autoResetEnabled, supported: remoteWorkers.supportsAutoResetCredit(executorId) });
  });

  api.patch("/codex-accounts/:accountId/auto-reset", async (req, res) => {
    const session = codexAccountAdminSession(res); if (!session) return;
    const executorId = codexAccountExecutor(req, res); if (!executorId) return;
    if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "自动用卡设置必须为勾选或取消勾选。" });
    try {
      const state = await runner.listCodexAccounts(session.user_id, executorId);
      const accountId = String(req.params.accountId);
      const account = state.accounts.find(account => account.id === accountId);
      if (!account) return res.status(404).json({ error: "账号不存在。" });
      autoReset.setEnabled(executorId, accountId, req.body.enabled, account.resetAccountKey);
      return res.json({ enabled: autoReset.enabled(executorId, accountId, account.resetAccountKey) });
    } catch { return res.status(400).json({ error: "自动用卡设置保存失败，请重试。" }); }
  });

  api.post("/codex-accounts/refresh-usage", async (req, res) => {
    const session = codexAccountAdminSession(res);
    if (!session) return;
    const executorId = codexAccountExecutor(req, res); if (!executorId) return;
    try { return res.json(await runner.listCodexAccounts(session.user_id, executorId, true)); }
    catch { return res.status(400).json({ error: "账号用量刷新失败，请稍后重试。" }); }
  });

  api.post("/codex-accounts/logins", codexAccountLoginLimiter, async (req, res) => {
    const session = codexAccountAdminSession(res);
    if (!session) return;
    const executorId = codexAccountExecutor(req, res); if (!executorId) return;
    const label = typeof req.body?.label === "string" ? req.body.label : "";
    try { return res.status(201).json({ login: await runner.beginCodexAccountLogin(session.user_id, label, executorId) }); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "Codex 账号登录无法发起。" }); }
  });

  api.get("/codex-accounts/logins/:loginId", async (req, res) => {
    const session = codexAccountAdminSession(res);
    if (!session) return;
    const executorId = codexAccountExecutor(req, res); if (!executorId) return;
    try { return res.json({ login: await runner.codexAccountLoginStatus(session.user_id, String(req.params.loginId), executorId) }); }
    catch (error) { return res.status(404).json({ error: error instanceof Error ? error.message : "登录验证不存在。" }); }
  });

  api.delete("/codex-accounts/logins/:loginId", async (req, res) => {
    const session = codexAccountAdminSession(res);
    if (!session) return;
    const executorId = codexAccountExecutor(req, res); if (!executorId) return;
    try { return res.json({ login: await runner.cancelCodexAccountLogin(session.user_id, String(req.params.loginId), executorId) }); }
    catch (error) { return res.status(404).json({ error: error instanceof Error ? error.message : "登录验证不存在。" }); }
  });

  api.post("/codex-accounts/:accountId/reset-credit", async (req, res) => {
    const session = codexAccountAdminSession(res); if (!session) return;
    const executorId = codexAccountExecutor(req, res); if (!executorId) return;
    const accountId = String(req.params.accountId), attemptId = req.body?.attemptId;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(accountId) || typeof attemptId !== "string" || !uuid.test(attemptId)) return res.status(400).json({ error: "账号或重置请求标识无效。" });
    try { return res.json(await runner.consumeResetCredit(session.user_id, accountId, attemptId, executorId)); }
    catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "重置未确认，请重试核对同一次操作。" }); }
  });

  api.post("/codex-accounts/:accountId/activate", async (req, res) => {
    const session = codexAccountAdminSession(res);
    if (!session) return;
    const executorId = codexAccountExecutor(req, res); if (!executorId) return;
    try { return res.json(await runner.activateCodexAccount(session.user_id, String(req.params.accountId), executorId)); }
    catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "Codex 账号切换失败。" }); }
  });

  api.delete("/codex-accounts/:accountId", async (req, res) => {
    const session = codexAccountAdminSession(res);
    if (!session) return;
    const executorId = codexAccountExecutor(req, res); if (!executorId) return;
    try { return res.json(await runner.deleteCodexAccount(session.user_id, String(req.params.accountId), executorId)); }
    catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "Codex 账号删除失败。" }); }
  });

  const geminiAccountLoginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 6,
    standardHeaders: "draft-8", legacyHeaders: false, message: { error: "Gemini 账号登录发起过于频繁，请稍后再试。" } });
  function geminiAccountContext(req: Request, res: Response): { userId: string; executorId: string } | null {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) { res.status(403).json({ error: "当前账号不能管理 Gemini 账号。" }); return null; }
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    const executorId = typeof req.body?.executorId === "string" ? req.body.executorId : typeof req.query.executorId === "string" ? req.query.executorId : HOST_EXECUTOR_ID;
    const executor = remoteWorkers.executor(executorId);
    if (!executor) { res.status(404).json({ error: "执行机器不存在。" }); return null; }
    if (executor.status !== "online" && req.path !== "/gemini-accounts/usage") { res.status(409).json({ error: `${executor.machineName} 当前离线。` }); return null; }
    if (req.method !== "GET") geminiCatalogs.delete(executorId);
    return { userId: session.user_id, executorId };
  }
  api.get("/gemini-accounts", async (req, res) => {
    const context = geminiAccountContext(req, res); if (!context) return;
    try { const result = await runner.geminiAccounts(context.userId, { action: "list" }, context.executorId); return res.json(result.state); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "Gemini 账号读取失败。" }); }
  });
  api.get("/gemini-accounts/usage", async (req, res) => {
    const context = geminiAccountContext(req, res); if (!context) return;
    const accountId = req.query.accountId, refresh = req.query.refresh;
    if ((accountId !== undefined && (typeof accountId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(accountId)))
      || (refresh !== undefined && refresh !== "1")) return res.status(400).json({ error: "Antigravity 用量查询参数无效。" });
    try {
      const result = await runner.geminiAccounts(context.userId, { action: "usage", ...(accountId ? { accountId: accountId as string } : {}), ...(refresh === "1" ? { refresh: true } : {}) }, context.executorId);
      if (!result.usage) return res.status(503).json({ error: "当前节点尚未提供 Antigravity 用量，请稍后刷新。" });
      return res.json(result.usage);
    } catch { return res.status(503).json({ error: "Antigravity 用量暂不可用，请确认节点在线并已更新，然后重试。" }); }
  });
  api.post("/gemini-accounts/logins", geminiAccountLoginLimiter, async (req, res) => {
    const context = geminiAccountContext(req, res); if (!context) return;
    try { return res.status(201).json(await runner.geminiAccounts(context.userId, { action: "login_start", label: typeof req.body?.label === "string" ? req.body.label : "" }, context.executorId)); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "Gemini 账号登录无法发起。" }); }
  });
  api.get("/gemini-accounts/logins/:loginId", async (req, res) => {
    const context = geminiAccountContext(req, res); if (!context) return;
    try { return res.json(await runner.geminiAccounts(context.userId, { action: "login_status", loginId: String(req.params.loginId) }, context.executorId)); }
    catch (error) { return res.status(404).json({ error: error instanceof Error ? error.message : "登录验证不存在。" }); }
  });
  api.delete("/gemini-accounts/logins/:loginId", async (req, res) => {
    const context = geminiAccountContext(req, res); if (!context) return;
    try { return res.json(await runner.geminiAccounts(context.userId, { action: "login_cancel", loginId: String(req.params.loginId) }, context.executorId)); }
    catch (error) { return res.status(404).json({ error: error instanceof Error ? error.message : "登录验证不存在。" }); }
  });
  api.post("/gemini-accounts/logins/:loginId/code", async (req, res) => {
    const context = geminiAccountContext(req, res); if (!context) return;
    const code = req.body?.code;
    if (typeof code !== "string" || !code.trim() || code.length > 4_096 || /[\r\n\0]/.test(code)) return res.status(400).json({ error: "请粘贴有效的 Google 授权码。" });
    try { return res.json(await runner.geminiAccounts(context.userId, { action: "login_code", loginId: String(req.params.loginId), code }, context.executorId)); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "Google 授权码提交失败。" }); }
  });
  api.post("/gemini-accounts/:accountId/activate", async (req, res) => {
    const context = geminiAccountContext(req, res); if (!context) return;
    try { const result = await runner.geminiAccounts(context.userId, { action: "activate", accountId: String(req.params.accountId) }, context.executorId); return res.json(result.state); }
    catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "Gemini 账号切换失败。" }); }
  });
  api.delete("/gemini-accounts/:accountId", async (req, res) => {
    const context = geminiAccountContext(req, res); if (!context) return;
    try { const result = await runner.geminiAccounts(context.userId, { action: "delete", accountId: String(req.params.accountId) }, context.executorId); return res.json(result.state); }
    catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "Gemini 账号删除失败。" }); }
  });

  const claudeAccountLoginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 6,
    standardHeaders: "draft-8", legacyHeaders: false, message: { error: "Claude Code 账号登录发起过于频繁，请稍后再试。" } });
  function claudeAccountContext(req: Request, res: Response): { userId: string; executorId: string } | null {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) { res.status(403).json({ error: "当前账号不能管理 Claude Code 账号。" }); return null; }
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    const executorId = typeof req.body?.executorId === "string" ? req.body.executorId : typeof req.query.executorId === "string" ? req.query.executorId : HOST_EXECUTOR_ID;
    const executor = remoteWorkers.executor(executorId);
    if (!executor) { res.status(404).json({ error: "执行机器不存在。" }); return null; }
    if (executor.status !== "online") { res.status(409).json({ error: `${executor.machineName} 当前离线。` }); return null; }
    if (req.method !== "GET") claudeCatalogs.delete(executorId);
    return { userId: session.user_id, executorId };
  }
  api.get("/claude-accounts", async (req, res) => {
    const context = claudeAccountContext(req, res); if (!context) return;
    try { const result = await runner.claudeAccounts(context.userId, { action: "list" }, context.executorId); return res.json(result.state); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "Claude Code 账号读取失败。" }); }
  });
  api.get("/claude-accounts/usage", async (req, res) => {
    const context = claudeAccountContext(req, res); if (!context) return;
    if ((req.query.refresh !== undefined && req.query.refresh !== "1") || (req.query.executorId !== undefined && typeof req.query.executorId !== "string")) return res.status(400).json({ error: "Claude Code 用量查询参数无效。" });
    if (context.executorId !== HOST_EXECUTOR_ID) return res.status(409).json({ error: "此节点尚不支持 Claude Code 用量，不会借用服务器账号。" });
    try {
      const result = await runner.claudeAccounts(context.userId, { action: "usage", refresh: req.query.refresh === "1" }, context.executorId);
      if (!result.usage) return res.status(503).json({ error: "当前节点尚未提供 Claude Code 用量。" });
      return res.json(result.usage);
    } catch { return res.status(503).json({ error: "Claude Code 用量暂不可用，请稍后刷新。" }); }
  });
  api.post("/claude-accounts/logins", claudeAccountLoginLimiter, async (req, res) => {
    const context = claudeAccountContext(req, res); if (!context) return;
    try { return res.status(201).json(await runner.claudeAccounts(context.userId, { action: "login_start", label: typeof req.body?.label === "string" ? req.body.label : "" }, context.executorId)); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "Claude Code 账号登录无法发起。" }); }
  });
  api.get("/claude-accounts/logins/:loginId", async (req, res) => {
    const context = claudeAccountContext(req, res); if (!context) return;
    try { return res.json(await runner.claudeAccounts(context.userId, { action: "login_status", loginId: String(req.params.loginId) }, context.executorId)); }
    catch (error) { return res.status(404).json({ error: error instanceof Error ? error.message : "登录验证不存在。" }); }
  });
  api.delete("/claude-accounts/logins/:loginId", async (req, res) => {
    const context = claudeAccountContext(req, res); if (!context) return;
    try { return res.json(await runner.claudeAccounts(context.userId, { action: "login_cancel", loginId: String(req.params.loginId) }, context.executorId)); }
    catch (error) { return res.status(404).json({ error: error instanceof Error ? error.message : "登录验证不存在。" }); }
  });
  api.post("/claude-accounts/logins/:loginId/code", async (req, res) => {
    const context = claudeAccountContext(req, res); if (!context) return;
    const code = req.body?.code;
    if (typeof code !== "string" || !code.trim() || code.length > 4_096 || /[\r\n\0]/.test(code)) return res.status(400).json({ error: "请粘贴有效的 Claude 授权码。" });
    try { return res.json(await runner.claudeAccounts(context.userId, { action: "login_code", loginId: String(req.params.loginId), code }, context.executorId)); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "Claude 授权码提交失败。" }); }
  });
  api.post("/claude-accounts/:accountId/activate", async (req, res) => {
    const context = claudeAccountContext(req, res); if (!context) return;
    try { const result = await runner.claudeAccounts(context.userId, { action: "activate", accountId: String(req.params.accountId) }, context.executorId); return res.json(result.state); }
    catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "Claude Code 账号切换失败。" }); }
  });
  api.delete("/claude-accounts/:accountId", async (req, res) => {
    const context = claudeAccountContext(req, res); if (!context) return;
    try { const result = await runner.claudeAccounts(context.userId, { action: "delete", accountId: String(req.params.accountId) }, context.executorId); return res.json(result.state); }
    catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "Claude Code 账号删除失败。" }); }
  });

  api.get("/personal-memory/status", (_req, res) => {
    const session = res.locals.session as SessionRow;
    const tenant = ensureTenant(config.tenantRoot, session.user_id);
    let enabled = false;
    try { enabled = fs.lstatSync(path.join(tenant.library, "personal", "ENABLED")).isFile(); }
    catch { enabled = false; }
    return res.json({ enabled, configured: personalMemoryConfigured(config), provider: config.personalMemoryProvider, model: config.personalMemoryModel, reasoningEffort: config.personalMemoryProvider === "codex-cli" ? PERSONAL_MEMORY_EFFORT : undefined, ...db.getPersonalMemoryStatus(session.user_id) });
  });

  api.get("/personal-memory", (_req, res) => {
    const session = res.locals.session as SessionRow;
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    return res.json(personalMemoryManagementPayload(session.user_id));
  });

  api.get("/voice-lexicon", (_req, res) => {
    const session = res.locals.session as SessionRow;
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    return res.json(voiceLexiconManagementPayload(session.user_id));
  });

  api.patch("/voice-lexicon/terms/:termId", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (typeof req.body?.disabled !== "boolean") {
      return res.status(400).json({ error: "请指定是否禁用关键词。" });
    }
    if (!db.setVoiceLexiconTermDisabled(session.user_id, req.params.termId, req.body.disabled)) {
      return res.status(404).json({ error: "关键词不存在。" });
    }
    res.setHeader("Cache-Control", "private, no-store");
    return res.json(voiceLexiconManagementPayload(session.user_id));
  });

  api.post("/personal-memory/entries/:entryId/review", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const action = typeof req.body?.action === "string" ? req.body.action : "";
    if (!(["accept", "reject", "correct", "forget"] as string[]).includes(action)) {
      return res.status(400).json({ error: "个人知识审核操作无效。" });
    }
    const statement = typeof req.body?.statement === "string" ? req.body.statement : undefined;
    try {
      const entry = db.reviewPersonalMemoryEntry(session.user_id, req.params.entryId, action as PersonalMemoryReviewAction, statement);
      if (!entry) return res.status(404).json({ error: "个人知识条目不存在。" });
      const tenant = ensureTenant(config.tenantRoot, session.user_id);
      await personalMemory.publishNow(session.user_id, tenant.library);
      res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
      return res.json(personalMemoryManagementPayload(session.user_id));
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : "个人知识审核失败。" });
    }
  });

  api.put("/personal-memory/files/:fileName", (req, res) => {
    const session = res.locals.session as SessionRow;
    const fileName = req.params.fileName;
    const content = typeof req.body?.content === "string" ? req.body.content : null;
    const expectedRevision = Number(req.body?.expectedRevision);
    if (!isPersonalMemoryEditableFileName(fileName)) return res.status(404).json({ error: "个人知识文件不存在。" });
    if (content === null) return res.status(400).json({ error: "个人知识文件内容无效。" });
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return res.status(400).json({ error: "个人知识 revision 无效。" });
    const tenant = ensureTenant(config.tenantRoot, session.user_id);
    if (!personalMemoryEnabled(tenant.library)) return res.status(409).json({ error: "个人知识尚未启用。" });
    const previous = readPersonalMemoryManagedFiles(tenant.library).find((file) => file.name === fileName)?.content ?? "";
    try {
      writePersonalMemoryManagedFile(tenant.library, fileName, content);
      db.commitPersonalMemoryManualRevision({
        userId: session.user_id,
        expectedRevision,
        publishedFile: `personal/${fileName}`,
        publishedAt: new Date().toISOString(),
      });
    } catch (error) {
      try { writePersonalMemoryManagedFile(tenant.library, fileName, previous); } catch {}
      const message = error instanceof Error ? error.message : "个人知识文件保存失败。";
      const status = message === "PERSONAL_MEMORY_REVISION_CONFLICT" ? 409 : 400;
      return res.status(status).json({ error: status === 409 ? "个人知识已在其他位置更新，请重新加载后再保存。" : message });
    }
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    return res.json(personalMemoryManagementPayload(session.user_id));
  });

  api.get("/system/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("Content-Encoding", "identity");
    res.flushHeaders();
    const session = res.locals.session as SessionRow;
    systemSubscribers.set(res, session.user_id);
    startSystemStatusMonitor();
    systemStatusSequence += 1;
    writeSse(res, systemStatusSequence, "system_status", systemStatusPayload(session.user_id));
    writeSse(res, systemStatusSequence, "feature_selection", { features: db.getFeatureSelection(session.user_id) });
    if (isHostRootUser(session.user_id)) writeSse(res, systemStatusSequence, "executor_status", { executors: remoteWorkers.listExecutors() });
    const heartbeat = setInterval(() => res.write(": keepalive\n\n"), 20_000);
    req.on("close", () => {
      clearInterval(heartbeat);
      systemSubscribers.delete(res);
      stopSystemStatusMonitorIfIdle();
    });
  });

  api.get("/projects", (_req, res) => {
    const session = res.locals.session as SessionRow;
    const projects = db.listProjects(session.user_id).map((project) => projectView(project));
    return res.json({ projects, canManageProjects: true, defaultProjectId: db.getDefaultProject(session.user_id)?.id ?? null });
  });

  api.post("/remote-worker-bootstrap", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能创建远程 Worker。" });
    const baseUrl = config.publicBaseUrl.replace(/\/$/, "") || `http://127.0.0.1:${config.port}${config.basePath}`;
    try {
      const platforms = (["win32-x64", "darwin-universal"] as const).map((platform) => {
        const grant = remoteWorkers.createBootstrapGrant(platform);
        return {
          platform,
          label: platform === "win32-x64" ? "Windows" : "macOS",
          url: `${baseUrl}/api/remote-worker-bootstrap/${platform}/${encodeURIComponent(grant.token)}`,
          expiresAt: grant.expiresAt,
        };
      });
      return res.status(201).json({ version: remoteWorkers.releaseManifest()?.version ?? null, platforms });
    } catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "Worker 安装包暂不可用。" }); }
  });

  api.get("/executors", (_req, res) => {
    const session = res.locals.session as SessionRow;
    return res.json({ executors: isHostRootUser(session.user_id) ? remoteWorkers.listExecutors() : [tenantExecutorView()] });
  });

  api.post("/executors/:executorId/runtime/refresh", async (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能管理执行机器。" });
    const executorId = String(req.params.executorId);
    if (!remoteWorkers.executor(executorId)) return res.status(404).json({ error: "执行机器不存在。" });
    db.upsertExecutorRuntime(executorId, { updateState: "checking", updateError: null });
    try {
      const runtime = await runner.refreshExecutorRuntime(session.user_id, executorId, true);
      db.upsertExecutorRuntime(executorId, { ...runtime, updateState: "idle", updateError: null });
      remoteWorkers.emit("status", executorId);
      return res.json({ runtime: db.getExecutorRuntime(executorId) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Codex 信息刷新失败";
      db.upsertExecutorRuntime(executorId, { updateState: "failed", updateError: message });
      remoteWorkers.emit("status", executorId);
      return res.status(409).json({ error: message });
    }
  });

  api.post("/executors/:executorId/codex/upgrade", async (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能管理执行机器。" });
    const executorId = String(req.params.executorId);
    const executor = remoteWorkers.executor(executorId);
    if (!executor) return res.status(404).json({ error: "执行机器不存在。" });
    if (executor.status !== "online") return res.status(409).json({ error: `${executor.machineName} 当前离线。` });
    if (executor.activeJobs > 0 || db.countRunningJobsForExecutor(executorId) > 0 || nodeTransfers.isBusy(executorId)) return res.status(409).json({ error: "目标机器仍有任务执行，暂不能升级 Codex。" });
    const current = db.getExecutorRuntime(executorId);
    const version = current?.latestVersion;
    if (!version || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) return res.status(409).json({ error: "请先检查 Codex 最新版本。" });
    if (current.installedVersion === version) return res.json({ accepted: false, runtime: current });
    db.upsertExecutorRuntime(executorId, { updateState: "updating", updateError: null });
    remoteWorkers.emit("status", executorId);
    try {
      const runtime = await runner.upgradeExecutorCodex(session.user_id, executorId, version);
      db.upsertExecutorRuntime(executorId, { ...runtime, updateState: "idle", updateError: null });
      remoteWorkers.emit("status", executorId);
      return res.status(202).json({ accepted: true, runtime: db.getExecutorRuntime(executorId) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Codex 升级失败";
      db.upsertExecutorRuntime(executorId, { updateState: "failed", updateError: message });
      remoteWorkers.emit("status", executorId);
      return res.status(409).json({ error: message });
    }
  });

  api.post("/executors/:executorId/worker/credential/:action", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能管理执行机器。" });
    const workerId = workerIdFromExecutor(String(req.params.executorId));
    if (!workerId || !db.getRemoteWorker(workerId)) return res.status(404).json({ error: "设备不存在" });
    res.setHeader("Cache-Control", "no-store");
    try {
      if (req.params.action === "rotate") {
        const result = remoteWorkers.rotateDeviceCredential(workerId);
        return res.status(202).json({ ...result, executor: remoteWorkers.executor(String(req.params.executorId)) });
      }
      if (req.params.action === "revoke") { remoteWorkers.revokeDeviceCredential(workerId); return res.json({ revoked: true, executor: remoteWorkers.executor(String(req.params.executorId)) }); }
      if (req.params.action === "recover") {
        const token = crypto.randomBytes(32).toString("base64url");
        const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
        db.createRemoteWorkerEnrollment(crypto.createHash("sha256").update(token).digest("hex"), expiresAt, workerId);
        return res.json({ workerId, enrollmentToken: token, expiresAt });
      }
      return res.status(400).json({ error: "无效凭据操作" });
    } catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "凭据操作失败" }); }
  });

  api.post("/executors/:executorId/worker/upgrade", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能管理执行机器。" });
    try {
      const result = remoteWorkers.requestWorkerUpdate(String(req.params.executorId));
      return res.status(result.accepted ? 202 : 200).json(result);
    } catch (error) {
      return res.status(409).json({ error: error instanceof Error ? error.message : "Worker 升级请求失败" });
    }
  });

  api.put("/executors/:executorId/capacity", async (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能管理执行机器。" });
    try {
      const executor = await remoteWorkers.setCapacity(String(req.params.executorId), req.body?.capacity);
      return res.json({ executor });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Worker 并发容量修改失败";
      return res.status(/不存在/.test(message) ? 404 : 409).json({ error: message });
    }
  });

  api.get("/executors/:executorId/project-directories", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const executorId = String(req.params.executorId);
    const directory = typeof req.query.path === "string" ? req.query.path.trim() : "";
    try { return res.json(await runner.projectDirectories(session.user_id, executorId, directory)); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "文件夹读取失败。" }); }
  });

  api.post("/executors/:executorId/project-directories", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const executorId = String(req.params.executorId);
    const parent = typeof req.body?.parent === "string" ? req.body.parent.trim() : "";
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    try { return res.status(201).json(await runner.createProjectDirectory(session.user_id, executorId, parent, name)); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "文件夹创建失败。" }); }
  });

  api.get("/project-directories", async (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能切换项目文件夹。" });
    res.setHeader("Deprecation", "true");
    res.setHeader("Sunset", "Sun, 01 Nov 2026 00:00:00 GMT");
    res.setHeader("Link", `</api/executors/${encodeURIComponent(HOST_EXECUTOR_ID)}/project-directories>; rel=\"successor-version\"`);
    console.warn(JSON.stringify({ level: "warn", event: "legacy_project_directories_used", requestId: res.locals.requestId, method: req.method, userId: session.user_id }));
    const directory = typeof req.query.path === "string" && req.query.path.trim() ? req.query.path.trim() : path.dirname(config.hostKnowledgeRoot);
    try { return res.json(await runner.projectDirectories(session.user_id, HOST_EXECUTOR_ID, directory)); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "文件夹读取失败。" }); }
  });

  api.post("/project-directories", async (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能创建项目文件夹。" });
    res.setHeader("Deprecation", "true");
    res.setHeader("Sunset", "Sun, 01 Nov 2026 00:00:00 GMT");
    res.setHeader("Link", `</api/executors/${encodeURIComponent(HOST_EXECUTOR_ID)}/project-directories>; rel=\"successor-version\"`);
    console.warn(JSON.stringify({ level: "warn", event: "legacy_project_directories_used", requestId: res.locals.requestId, method: req.method, userId: session.user_id }));
    const parent = typeof req.body?.parent === "string" ? req.body.parent.trim() : "";
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    try { return res.status(201).json(await runner.createProjectDirectory(session.user_id, HOST_EXECUTOR_ID, parent, name)); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "文件夹创建失败。" }); }
  });

  api.post("/projects", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    const rootPath = typeof req.body?.rootPath === "string" ? req.body.rootPath.trim() : "";
    const executorId = typeof req.body?.executorId === "string"
      ? req.body.executorId.trim()
      : isHostRootUser(session.user_id) ? HOST_EXECUTOR_ID : TENANT_LOCAL_EXECUTOR_ID;
    if (!name) return res.status(400).json({ error: "项目名称不能为空。" });
    try {
      const executor = executorView(executorId);
      if (!executor || (!isHostRootUser(session.user_id) && executorId !== TENANT_LOCAL_EXECUTOR_ID)) return res.status(400).json({ error: "执行机器不存在。" });
      const validated = await runner.validateProjectDirectory(session.user_id, executorId, rootPath);
      const existing = db.getProjectByRootForUser(validated.directory, session.user_id, executorId);
      if (existing && !existing.archived_at) return res.status(409).json({ error: "这个文件夹已经是一个项目。" });
      await runner.initializeProjectDirectory(session.user_id, executorId, validated.directory, projectAgentsTemplate);
      const project = existing
        ? db.restoreProjectForUser(existing.id, session.user_id, name)
        : db.createProject(newId(), session.user_id, name, validated.directory, executorId);
      if (!project) return res.status(409).json({ error: "项目状态已经变化，请刷新后重试。" });
      remoteWorkers.refreshProjectWatches(project.executor_id);
      const listed = db.listProjects(session.user_id).find((candidate) => candidate.id === project.id);
      return res.status(201).json({ project: projectView(listed ?? { ...project, conversation_count: 0 }), restored: Boolean(existing) });
    } catch (error) {
      const message = error instanceof Error && /UNIQUE constraint/.test(error.message) ? "这个文件夹已经是一个项目。" : error instanceof Error ? error.message : "项目创建失败。";
      return res.status(400).json({ error: message });
    }
  });

  function projectSkillRoute(action: ProjectSkillAction) {
    return async (req: Request, res: Response) => {
      const session = res.locals.session as SessionRow;
      const project = db.getActiveProjectForUser(String(req.params.id), session.user_id);
      if (!project) return res.status(404).json({ error: "项目不存在。" });
      if (project.executor_id !== TENANT_LOCAL_EXECUTOR_ID && !(project.executor_id === HOST_EXECUTOR_ID && isHostRootUser(session.user_id))) return res.status(409).json({ code: "project_skills_unsupported", error: "远端项目暂不支持网页管理技能，请在对应机器的项目目录中维护。" });
      try {
        const name = typeof req.body?.name === "string" && action === "create" ? req.body.name : String(req.params.name ?? "");
        const content = typeof req.body?.content === "string" ? req.body.content : "";
        const result = project.executor_id === HOST_EXECUTOR_ID
          ? await transferHost.projectSkills(session.user_id, project.id, action, name, content, req.body?.enabled !== false)
          : operateProjectSkill(assertTenantProjectRoot(ensureTenant(config.tenantRoot, session.user_id), project.root_path), action, name, content, req.body?.enabled !== false);
        return res.status(action === "create" ? 201 : 200).json(result);
      } catch (error) { return res.status(action === "read" ? 404 : 400).json({ error: error instanceof Error ? error.message : "项目技能操作失败。" }); }
    };
  }
  api.get("/projects/:id/skills", projectSkillRoute("list"));
  api.get("/projects/:id/skills/:name", projectSkillRoute("read"));
  api.post("/projects/:id/skills", projectSkillRoute("create"));
  api.put("/projects/:id/skills/:name", projectSkillRoute("update"));
  api.post("/projects/:id/skills/:name/enable", projectSkillRoute("enable"));
  api.post("/projects/:id/skills/:name/disable", projectSkillRoute("disable"));
  api.delete("/projects/:id/skills/:name", projectSkillRoute("delete"));

  // Explicit owner-scoped opt-in. Bind to the current node and root, never a name
  // such as "work" which another account/project can also use.
  api.put("/projects/:id/text-tools", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能配置远端文本能力。" });
    const project = db.getActiveProjectForUser(String(req.params.id), session.user_id);
    if (!project) return res.status(404).json({ error: "项目不存在。" });
    if (!project.executor_id.startsWith("remote:")) return res.status(400).json({ error: "文本能力策略仅适用于已授权的远端项目。" });
    if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "enabled 必须为布尔值。" });
    db.setProjectTextTools(project, req.body.enabled);
    return res.json({ project: projectView(project) });
  });

  api.patch("/projects/:id", (req, res) => {
    const session = res.locals.session as SessionRow;
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    if (!name) return res.status(400).json({ error: "项目名称不能为空。" });
    const project = db.renameProjectForUser(String(req.params.id), session.user_id, name);
    return project ? res.json({ project: projectView(project) }) : res.status(404).json({ error: "项目不存在。" });
  });

  api.post("/projects/:id/seen", (req, res) => {
    const session = res.locals.session as SessionRow;
    const updatedCount = db.markProjectResultsSeenForUser(String(req.params.id), session.user_id);
    return updatedCount === undefined
      ? res.status(404).json({ error: "项目不存在。" })
      : res.json({ updatedCount });
  });

  api.post("/projects/:id/archive", (req, res) => {
    const session = res.locals.session as SessionRow;
    const projectId = String(req.params.id);
    const current = db.getActiveProjectForUser(projectId, session.user_id);
    if (db.projectHasDotCoordinator(projectId, session.user_id)) return res.status(409).json({ error: "项目包含固定 PP Dot 总管，不能归档；其他普通会话仍可独立管理。" });
    if (current?.is_default) return res.status(409).json({ error: "默认项目不能归档。" });
    if (new RecurringStore(db).list(session.user_id).some(task => task.project_id === projectId && task.state === "active")) return res.status(409).json({ error: "请先暂停项目内的周期任务，再归档项目。" });
    if (syncingProjects.has(projectId)) return res.status(409).json({ error: "项目正在同步，请稍后再归档。" });
    if (db.listConversations(session.user_id).some((conversation) => conversation.project_id === projectId && conversation.project_move_blocked)) {
      return res.status(409).json({ error: "项目内仍有运行、排队或等待唤醒的任务，请先处理完成。" });
    }
    const project = db.archiveProjectForUser(projectId, session.user_id);
    if (project) remoteWorkers.refreshProjectWatches(project.executor_id);
    return project ? res.json({ project: projectView(project) }) : res.status(404).json({ error: "项目不存在。" });
  });

  api.put("/projects/order", (req, res) => {
    const session = res.locals.session as SessionRow;
    const projectIds = Array.isArray(req.body?.projectIds) && req.body.projectIds.every((id: unknown) => typeof id === "string")
      ? req.body.projectIds as string[]
      : [];
    if (!db.reorderProjectsForUser(session.user_id, projectIds)) return res.status(400).json({ error: "项目顺序无效，请刷新后重试。" });
    return res.json({ ok: true });
  });

  api.put("/projects/:id/sidebar-collapsed", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (typeof req.body?.collapsed !== "boolean") return res.status(400).json({ error: "项目展开状态无效。" });
    const project = db.setProjectSidebarCollapsedForUser(String(req.params.id), session.user_id, req.body.collapsed);
    return project ? res.json({ project: projectView(project) }) : res.status(404).json({ error: "项目不存在。" });
  });

  api.post("/conversations/:id/retry-title", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.sendStatus(403);
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    const project = conversation?.project_id && db.getActiveProjectForUser(conversation.project_id, session.user_id);
    if (!conversation || !project || !workerIdFromExecutor(project.executor_id)) return res.sendStatus(404);
    const audit = db.getLatestConversationTitleAudit(conversation.id);
    if (!audit || audit.status !== "failed" || audit.applied || audit.id !== req.body?.failedAuditId
      || audit.user_id !== session.user_id || audit.project_id !== project.id || audit.executor_id !== project.executor_id
      || db.listConversationTitleAudits(conversation.id).some((a) => a.applied || a.status === "running")) return res.sendStatus(409);
    const source = retryableTitleSource(conversation, project, audit.id);
    if (!source || source.digest !== audit.request_sha256) return res.sendStatus(409);
    const auditId = scheduleGeneratedConversationTitle(conversation.id, source.first.content, undefined, "remote_import", source.first.id, undefined, audit.id);
    if (!auditId) return res.sendStatus(409);
    return res.status(202).json({ auditId });
  });

  api.post("/projects/:id/sync", async (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能同步远程项目。" });
    const project = db.getActiveProjectForUser(String(req.params.id), session.user_id);
    if (!project) return res.status(404).json({ error: "项目不存在。" });
    // A targeted replay uses the same Worker protocol, without importing or
    // triggering naming for unrelated historical conversations.
    const target = req.body?.conversationId === undefined ? undefined
      : db.getConversationForUser(String(req.body.conversationId), session.user_id);
    if (req.body?.conversationId !== undefined && (!target || target.project_id !== project.id || !target.codex_thread_id)) {
      return res.status(400).json({ error: "同步目标必须是本项目已关联远端线程的会话。" });
    }
    if (!workerIdFromExecutor(project.executor_id)) return res.status(400).json({ error: "服务器本地项目不需要同步。" });
    if (syncingProjects.has(project.id)) return res.status(409).json({ error: "这个项目正在同步，请稍候。" });
    syncingProjects.add(project.id);
    try {
      const selection = userAgentSelection(session.user_id, optionsForExecutor(session.user_id, project.executor_id));
      let cursor: string | null = null;
      let scanned = 0;
      let created = 0;
      let updated = 0;
      let importedMessages = 0;
      let importedActivities = 0;
      let running = 0;
      let pages = 0;
      let syncedThread: { id: string; name: string; nameSource?: string } | undefined;
      const syncedThreads: Array<{ id: string; createdAt: number; updatedAt: number }> = [];
      do {
        // A single Codex rollout can be hundreds of MB. Give each thread its
        // own bounded page budget instead of making several large thread/read
        // calls compete for the same timeout window.
        const page = await remoteWorkers.projectThreadsPage(project.executor_id, project.root_path, cursor, 1);
        for (const thread of page.threads) {
          scanned += 1;
          if (target && thread.id !== target.codex_thread_id) continue;
          const result = db.importRemoteThread(session.user_id, project.id, project.executor_id, thread, selection);
          if (target || result.created || result.importedUserMessages > 0) scheduleImportedConversationTitle(result.conversation.id);
          if (result.created) syncedThreads.push({ id: thread.id, createdAt: thread.createdAt, updatedAt: thread.updatedAt });
          if (target) syncedThread = { id: thread.id, name: thread.name, nameSource: thread.nameSource };
          if (result.created) created += 1;
          else if (result.changed) updated += 1;
          importedMessages += result.importedMessages;
          importedActivities += result.importedActivities;
          if (thread.status === "running") running += 1;
        }
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor && pages < 500 && !syncedThread);
      if (target && !syncedThread) return res.status(404).json({ error: "远端未找到目标线程。" });
      db.applyRemoteThreadOrderForUser(session.user_id, project.id, syncedThreads);
      if (config.queueAutoStart) scheduleQueuePump();
      return res.json({ ok: true, scanned, created, updated, importedMessages, importedActivities, running, truncated: !syncedThread && Boolean(cursor), syncedAt: new Date().toISOString(), ...(syncedThread ? { syncedThread } : {}) });
    } catch (error) {
      return res.status(409).json({ error: error instanceof Error ? error.message : "远程项目同步失败。" });
    } finally {
      syncingProjects.delete(project.id);
    }
  });

  api.get("/conversations", (req, res) => {
    const session = res.locals.session as SessionRow;
    const requestedProjectId = typeof req.query.projectId === "string" ? req.query.projectId : "";
    const project = requestedProjectId ? db.getActiveProjectForUser(requestedProjectId, session.user_id) : undefined;
    if (requestedProjectId && !project) return res.status(404).json({ error: "项目不存在。" });
    const page = db.listConversationPage(session.user_id, {
      projectId: requestedProjectId || undefined,
      query: typeof req.query.query === "string" ? req.query.query : "",
      limit: Number(req.query.limit ?? 20),
      offset: Number(req.query.offset ?? 0),
    });
    return res.json(page);
  });

  api.get("/conversations/search-body", (req, res) => {
    const session = res.locals.session as SessionRow;
    const requestedProjectId = typeof req.query.projectId === "string" ? req.query.projectId : "";
    const project = requestedProjectId ? db.getActiveProjectForUser(requestedProjectId, session.user_id) : undefined;
    if (requestedProjectId && !project) return res.status(404).json({ error: "项目不存在。" });
    return res.json(db.listConversationBodySearchPage(session.user_id, {
      projectId: requestedProjectId || undefined,
      query: typeof req.query.query === "string" ? req.query.query : "",
      limit: Number(req.query.limit ?? 1),
      offset: Number(req.query.offset ?? 0),
    }));
  });

  api.get("/conversation-selection", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversationId = typeof req.query.conversationId === "string" ? req.query.conversationId : "";
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : "";
    const project = projectId ? db.getActiveProjectForUser(projectId, session.user_id) : undefined;
    const conversation = conversationId ? db.getConversationForUser(conversationId, session.user_id) : undefined;
    const valid = Boolean(project && conversation && !conversation.archived_at && conversation.project_id === project.id);
    return res.json({
      valid,
      conversationId: valid ? conversation!.id : null,
      projectId: valid ? project!.id : null,
    });
  });

  api.get("/conversations/archived", (req, res) => {
    const session = res.locals.session as SessionRow;
    return res.json(db.listArchivedConversationPage(session.user_id, {
      query: typeof req.query.query === "string" ? req.query.query : "",
      limit: Number(req.query.limit ?? 100),
      offset: Number(req.query.offset ?? 0),
    }));
  });

  api.get("/agent-options", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const requestedConversationId = typeof req.query.conversationId === "string" ? req.query.conversationId : "";
    const requestedConversation = requestedConversationId ? db.getConversationForUser(requestedConversationId, session.user_id) : undefined;
    if (requestedConversationId && !requestedConversation) return res.status(404).json({ error: "会话不存在。" });
    const requestedProjectId = typeof req.query.projectId === "string" ? req.query.projectId : "";
    const requestedProject = requestedProjectId ? db.getActiveProjectForUser(requestedProjectId, session.user_id) : undefined;
    if (requestedProjectId && !requestedProject) return res.status(404).json({ error: "项目不存在。" });
    const conversationProject = requestedConversation?.project_id
      ? db.getProjectForUser(requestedConversation.project_id, session.user_id)
      : undefined;
    const requestedExecutor = isHostRootUser(session.user_id) && typeof req.query.executorId === "string"
      ? req.query.executorId
      : requestedProject?.executor_id ?? conversationProject?.executor_id ?? (isHostRootUser(session.user_id) ? HOST_EXECUTOR_ID : undefined);
    if (isHostRootUser(session.user_id) && requestedExecutor) {
      try { const result = await runner.geminiAccounts(session.user_id, { action: "catalog" }, requestedExecutor); geminiCatalogs.set(requestedExecutor, result.catalog ?? null); }
      catch { geminiCatalogs.delete(requestedExecutor); }
      if(requestedExecutor===HOST_EXECUTOR_ID){try { const result=await runner.claudeAccounts(session.user_id,{action:'catalog'},requestedExecutor);claudeCatalogs.set(requestedExecutor,result.catalog??null); }catch{claudeCatalogs.delete(requestedExecutor);}}
    }
    // Catalog RPCs can outlive a selection PUT. conversationAgentSelection
    // repairs obsolete models in storage, so never give it a pre-RPC row.
    const currentConversation = requestedConversation
      ? db.getConversationForUser(requestedConversation.id, session.user_id) : undefined;
    if (requestedConversation && !currentConversation) return res.status(404).json({ error: "会话不存在。" });
    if (currentConversation?.project_id !== requestedConversation?.project_id) {
      return res.status(409).json({ error: "会话已移动，请重新加载模型列表。" });
    }
    const options = optionsForExecutor(session.user_id, requestedExecutor);
    res.setHeader("Cache-Control", "no-store");
    return res.json({
      ...options,
      selection: currentConversation
        ? conversationAgentSelection(currentConversation, options)
        : newConversationAgentSelection(session.user_id, options),
    });
  });

  api.put("/agent-selection", (req, res) => {
    const session = res.locals.session as SessionRow;
    try { return res.json({ selection: saveAgentSelection(session.user_id, req.body?.model, req.body?.reasoningEffort, undefined, typeof req.body?.executorId === "string" ? req.body.executorId : undefined) }); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "模型选项无效。" }); }
  });

  api.get("/user-settings/new-conversation-agent-selection", (_req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ selection: db.getNewConversationAgentSelection((res.locals.session as SessionRow).user_id) ?? null });
  });

  api.put("/user-settings/new-conversation-agent-selection", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (typeof req.body?.model !== "string" || !req.body.model.trim()
      || typeof req.body?.reasoningEffort !== "string" || !req.body.reasoningEffort.trim()
      || Object.keys(req.body).some(key => !["model", "reasoningEffort"].includes(key))) {
      return res.status(400).json({ error: "新会话默认选项无效。" });
    }
    try {
      const project = db.getDefaultProject(session.user_id);
      const selection = resolveAgentSelection(optionsForExecutor(session.user_id, project?.executor_id), req.body.model, req.body.reasoningEffort);
      db.setNewConversationAgentSelection(session.user_id, selection);
      return res.json({ selection });
    } catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "模型选项无效。" }); }
  });

  api.delete("/user-settings/new-conversation-agent-selection", (_req, res) => {
    db.setNewConversationAgentSelection((res.locals.session as SessionRow).user_id, null);
    return res.status(204).end();
  });

  api.get("/user-settings/features", (_req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    return res.json(db.getFeatureSelection((res.locals.session as SessionRow).user_id));
  });

  api.put("/user-settings/features", (req, res) => {
    const session = res.locals.session as SessionRow;
    res.setHeader("Cache-Control", "private, no-store");
    if (!isFeatureSelection(req.body) || Object.keys(req.body).some(key => !["paraBoard", "opportunityCards", "judgmentBook", "ppDot", "revision"].includes(key))) {
      return res.status(400).json({ error: "功能选择无效，请重新打开设置。" });
    }
    const features = db.setFeatureSelection(session.user_id, req.body);
    if (!features) return res.status(409).json({ error: "设置已在其他设备更新，请确认当前选项后重试。" });
    systemStatusSequence += 1;
    for (const [response, userId] of systemSubscribers) {
      if (userId === session.user_id) writeSse(response, systemStatusSequence, "feature_selection", { features });
    }
    return res.json(features);
  });

  api.get("/user-settings/transcription-provider", (_req, res) => {
    const user = (res.locals.session as SessionRow).user_id;
    return res.json({ provider: db.getTranscriptionProvider(user, config.transcriptionProvider), available: availableVoiceProviders(config) });
  });

  api.put("/user-settings/transcription-provider", (req, res) => {
    const provider = req.body?.provider;
    if (provider !== "openai" && provider !== "dashscope") return res.status(400).json({ error: "请选择有效的语音识别服务。" });
    db.setTranscriptionProvider((res.locals.session as SessionRow).user_id, provider);
    return res.json({ provider });
  });

  api.put("/user-settings/chat-font-size", (req, res) => {
    const session = res.locals.session as SessionRow;
    const rawValue = req.body?.chatFontSize;
    if ((typeof rawValue !== "number" && typeof rawValue !== "string") || !Number.isFinite(Number(rawValue))) {
      return res.status(400).json({ error: "字号设置无效。" });
    }
    const chatFontSize = db.setChatFontSize(normalizeChatFontSize(rawValue, CHAT_FONT_SIZE_DEFAULT), session.user_id);
    return res.json({ chatFontSize });
  });

  api.post("/conversations", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (req.body?.reuseEmpty !== undefined && typeof req.body.reuseEmpty !== "boolean") {
      return res.status(400).json({ error: "新任务复用选项无效。" });
    }
    const requestId = req.body?.requestId;
    if (requestId !== undefined && (typeof requestId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId))) {
      return res.status(400).json({error:"新会话请求标识无效"});
    }
    const requestedProjectId = typeof req.body?.projectId === "string" ? req.body.projectId : "";
    const project = requestedProjectId
      ? db.getActiveProjectForUser(requestedProjectId, session.user_id)
      : db.getDefaultProject(session.user_id);
    if (!project) return res.status(400).json({ error: "请先选择项目。" });
    const reuseEmpty = req.body?.reuseEmpty !== false;
    // Preserve explicitly changed empty conversations instead of resetting them
    // or inheriting their temporary choice when the user asks for a new task.
    const reuseSelection = db.getNewConversationAgentSelection(session.user_id)
      ? newConversationAgentSelection(session.user_id, optionsForExecutor(session.user_id, project.executor_id))
      : undefined;
    if (reuseEmpty && !requestId) {
      const reusable = db.reuseEmptyConversationForNewTask(session.user_id, project.id, reuseSelection);
      if (reusable) {
        return res.json({ conversation: reusable, agentSelection: conversationAgentSelection(reusable), reused: true });
      }
    }
    const id = newId();
    const agentSelection = reuseSelection ?? userAgentSelection(session.user_id, optionsForExecutor(session.user_id, project.executor_id));
    const workspace = ensureTenantWorkspace(config.tenantRoot, session.user_id, id);
    try {
      const result = reuseEmpty || requestId
        ? db.createOrReuseEmptyConversation(id, agentSelection, session.user_id, project.id, reuseSelection, requestId, reuseEmpty)
        : { conversation: db.createConversation(id, "新任务", agentSelection, session.user_id, project.id), reused: false };
      if (result.reused) fs.rmSync(workspace, { recursive: true, force: true });
      return res.status(result.reused ? 200 : 201).json({
        conversation: result.conversation,
        agentSelection: result.reused ? conversationAgentSelection(result.conversation) : agentSelection,
        reused: result.reused,
      });
    } catch (error) {
      fs.rmSync(workspace, { recursive: true, force: true });
      throw error;
    }
  });

  api.post("/conversations/:id/archive", (req, res) => {
    const session = res.locals.session as SessionRow;
    const workflow = db.workflows.forConversation(String(req.params.id));
    if (config.maxActiveWorkflows > 0 && workflow && workflow.user_id === session.user_id && !["completed","aborted"].includes(workflow.state)) return res.status(409).json({error:"修改尚未完整收尾，请先完成或安全取消；删除/归档不能释放名额"});
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    if (conversation.is_dot_coordinator) return res.status(409).json({ error: "PP Dot 是固定总管，不能归档；可在功能选择中隐藏入口。" });
    if (conversation.archived_at) return res.json({ conversation });
    const hasWork = conversation.status === "running"
      || conversation.external_status === "running"
      || conversation.active_wake_count > 0
      || db.listActiveJobsForConversation(conversation.id).length > 0
      || db.listPendingPrompts(conversation.id).length > 0
      || db.listPendingPrompts(conversation.id, "editing").length > 0;
    if (hasWork) return res.status(409).json({ error: "会话仍在运行或有待发送任务，请处理完成后再归档。" });
    const archived = db.archiveConversationForUser(conversation.id, session.user_id);
    return archived ? res.json({ conversation: archived }) : res.status(409).json({ error: "会话归档状态已经变化。" });
  });

  api.post("/conversations/:id/restore", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    if (!conversation.archived_at) return res.json({ conversation });
    if (conversation.project_id && !db.getActiveProjectForUser(conversation.project_id, session.user_id)) {
      return res.status(409).json({ error: "所属项目目前已归档，请先恢复项目。" });
    }
    const restored = db.restoreConversationForUser(conversation.id, session.user_id);
    return restored ? res.json({ conversation: restored }) : res.status(409).json({ error: "会话归档状态已经变化。" });
  });

  // Resolve a stable link without scanning sidebar pages, reading transcripts,
  // contacting a remote executor, or activating cold storage.
  api.get("/conversations/:id/navigation", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在或当前账号无权访问。" });
    return res.json({ conversation });
  });

  api.post("/conversations/:id/activate", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    const activated = activateConversation(conversation);
    if (activated.state === "error") return res.status(503).json({ code: "COLD_STORAGE_RESTORE_FAILED", state: activated.state, conversation: activated.conversation, error: activated.conversation.cold_storage_error || "历史恢复失败，请稍后重试。" });
    return res.status(["local","metadata"].includes(activated.state) ? 200 : 202).json({ state: activated.state, restoring: activated.state === "restoring", conversation: activated.conversation });
  });
  api.get('/conversations/:id/storage-progress',(req,res)=>{
    const user=(res.locals.session as SessionRow).user_id,conversation=db.getConversationForUser(String(req.params.id),user);
    if(!conversation)return res.status(404).json({error:'会话不存在。'});
    res.setHeader('Cache-Control','private, no-store');return res.json(storageRestoreProgress(db.sqlite,user,'conversation',conversation.id));
  });
  api.post('/conversations/:id/restore',(req,res)=>{
    const user=(res.locals.session as SessionRow).user_id,conversation=db.getConversationForUser(String(req.params.id),user);
    if(!conversation)return res.status(404).json({error:'会话不存在。'});
    const storage=db.getConversationStorage(conversation.id);
    if(storage && ['local','cold','error'].includes(storage.state))db.transitionConversationStorage(conversation.id,[storage.state],'restoring','explicit_native_restore',{last_error:null});
    scheduleColdRestore(conversation.id,user);return res.status(202).json({restoring:true});
  });

  api.get("/conversations/:id/rollout-size", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    const rolloutBytes = await runner.conversationRolloutBytes(conversation.id).catch(() => conversation.rollout_bytes);
    if (rolloutBytes !== conversation.rollout_bytes) db.setConversationRolloutBytes(conversation.id, rolloutBytes);
    return res.json({ rolloutBytes });
  });

  function workflowWaitDetails(conversationId:string) {
    const owner=db.workflows.waitingOwner(conversationId);
    if(!owner)return null;
    const continuation=new WorkflowContinuations(db.sqlite).info(owner.id);
    return {id:owner.id,title:owner.title,phase:owner.phase,reason:owner.reason,updatedAt:owner.updated_at,
      external:Boolean(owner.source_key),continuation:continuation??null};
  }
  api.post("/workflows/:id/retry-continuation", (req,res) => {
    try {
      new WorkflowContinuations(db.sqlite).retry(String(req.params.id),(res.locals.session as SessionRow).user_id);
      return res.json({ok:true});
    } catch { return res.status(409).json({error:'无法重试；请在原会话核验接续状态'}); }
  });
  api.get("/workflows", (req,res) => {
    const session=res.locals.session as SessionRow;
    return res.json({capacity:config.maxActiveWorkflows,workflows:db.workflows.list(session.user_id).map(w=>({...w,recovery:db.workflows.recoveryStatus(w.id)}))});
  });
  api.post("/workflows/:id/cancel", (req,res) => {
    const session=res.locals.session as SessionRow;
    try { db.workflows.cancelQueued(String(req.params.id),session.user_id); scheduleQueuePump(); return res.json({ok:true}); }
    catch(error){return res.status(409).json({error:error instanceof Error?error.message:"无法取消"});}
  });

  api.get("/conversations/:id", async (req, res) => {
    const session = res.locals.session as SessionRow;
    let conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    if (!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local") {
      return res.status(202).json({ restoring: true, state: conversation.cold_storage_state, conversation });
    }
    const rolloutBytes = await runner.conversationRolloutBytes(conversation.id).catch(() => conversation!.rollout_bytes);
    if (rolloutBytes !== conversation.rollout_bytes) {
      db.setConversationRolloutBytes(conversation.id, rolloutBytes);
      conversation = db.getConversationForUser(conversation.id, session.user_id)!;
    }
    const activity = conversationActivityPayload(conversation);
    const messagePage = db.listMessagesPage(conversation.id, undefined, conversationMessagePageSize(req.query.limit))!;
    const safeMessages = safeConversationMessages(conversation, messagePage.messages);
    const agentSelection = conversationAgentSelection(conversation);
    const pendingPrompts = db.listPendingPrompts(conversation.id).map(p=>publicVoicePending(db,p));
    const editing = db.listPendingPrompts(conversation.id, "editing")[0];
    const editingPrompt = editing ? publicVoicePending(db,editing) : null;
    const composerDraft = db.getComposerDraft(conversation.id) ?? null;
    const wakePlan = db.getActiveWakePlan(conversation.id) ?? null;
    const workflow = db.workflows.forConversation(conversation.id);
    return res.json({
      conversation,
      agentSelection,
      finalChoices: currentFinalChoices(db, conversation),
      messages: safeMessages,
      messagePage: { hasMore: messagePage.hasMore, nextCursor: messagePage.nextCursor },
      pendingPrompts,
      editingPrompt,
      composerDraft,
      wakePlan: publicWakePlan(wakePlan),
      wakeEvents: wakePlan ? db.listWakeEvents(wakePlan.id) : [],
      ...activity,
      rolloutBytes,
      contextUsage: conversation.context_input_tokens === null
        ? null
        : {
          engineId: (db.sqlite.prepare("SELECT engine_id FROM agent_engine_sessions WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1").get(conversation.id) as { engine_id: "codex" | "antigravity" | "claude" } | undefined)?.engine_id ?? "codex",
          inputTokens: conversation.context_input_tokens,
          modelContextWindow: conversation.context_window_tokens,
          updatedAt: conversation.context_usage_updated_at,
        },
      packageQuota: db.getConversationCodexQuota(conversation.id),
    });
  });

  api.get("/conversations/:id/activity", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    return res.json(conversationActivityPayload(conversation));
  });

  api.get("/conversations/:id/wake-plans/active", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    return res.json({ wakePlan: publicWakePlan(db.getActiveWakePlan(conversation.id)) });
  });

  api.post("/conversations/:id/wake-plans", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    if (conversation.archived_at) return res.status(409).json({ error: "会话已归档。" });
    const deadlineAt = wakeDeadline(req.body?.delaySeconds);
    const prompt = wakeText(req.body?.prompt);
    if ((req.body?.newConversation !== undefined && typeof req.body.newConversation !== "boolean")
      || (req.body?.model !== undefined && typeof req.body.model !== "string")
      || (req.body?.reasoningEffort !== undefined && typeof req.body.reasoningEffort !== "string")
      || !deadlineAt || !prompt) return res.status(400).json({ error: "等待时间、续跑位置或续跑配置无效。" });
    try {
      const inheritedSelection = conversationAgentSelection(conversation);
      const selection = req.body?.model !== undefined || req.body?.reasoningEffort !== undefined
        ? resolveAgentSelection(
          optionsForConversation(conversation),
          req.body?.model ?? inheritedSelection.model,
          req.body?.reasoningEffort ?? inheritedSelection.reasoningEffort,
        )
        : inheritedSelection;
      const plan = db.createWakePlan({
        id: newId(),
        conversationId: conversation.id,
        mode: "time",
        label: wakeText(req.body?.label, 120) || "定时自动继续",
        deadlineAt,
        successPrompt: prompt,
        failurePrompt: prompt,
        timeoutPrompt: prompt,
        newConversation: req.body?.newConversation === true,
        selection,
      });
      const sourceConversation = db.getConversation(conversation.id)!;
      const targetConversation = plan.target_conversation_id ? db.getConversation(plan.target_conversation_id) : undefined;
      publishConversationChanged(sourceConversation);
      if (targetConversation && targetConversation.id !== sourceConversation.id) publishConversationChanged(targetConversation);
      return res.status(201).json({
        wakePlan: publicWakePlan(plan),
        targetConversation: targetConversation
          ? { id: targetConversation.id, title: targetConversation.title, projectId: targetConversation.project_id }
          : undefined,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "等待计划创建失败。";
      return res.status(/UNIQUE constraint/i.test(message) ? 409 : 400).json({ error: /UNIQUE constraint/i.test(message) ? "这个会话已经有一个等待计划。" : message });
    }
  });

  api.post("/conversations/:id/wake-plans/:planId/cancel", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    const plan = conversation ? db.getWakePlanForUser(String(req.params.planId), session.user_id) : undefined;
    if (!conversation || !plan || plan.conversation_id !== conversation.id) return res.status(404).json({ error: "等待计划不存在。" });
    const cancelled = db.cancelWakePlan(plan.id);
    publishConversationChanged(db.getConversation(conversation.id)!);
    if (cancelled && config.queueAutoStart) scheduleQueuePump();
    return cancelled ? res.json({ wakePlan: publicWakePlan(cancelled) }) : res.status(409).json({ error: "等待计划已经触发或取消。" });
  });

  api.post("/conversations/:id/wake-plans/:planId/reschedule", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    const plan = conversation ? db.getWakePlanForUser(String(req.params.planId), session.user_id) : undefined;
    if (!conversation || !plan || plan.conversation_id !== conversation.id) return res.status(404).json({ error: "等待计划不存在。" });
    const usesDelay = req.body?.delaySeconds !== undefined;
    const usesDeadline = req.body?.deadlineAt !== undefined;
    if (usesDelay === usesDeadline) return res.status(400).json({ error: "请提供一个有效的等待时长或安排时间。" });
    const deadlineAt = usesDeadline
      ? absoluteWakeDeadline(req.body.deadlineAt)
      : relativeWakeDeadline(plan.deadline_at, req.body.delaySeconds);
    if (!deadlineAt) return res.status(400).json({ error: "等待时间无效。" });
    const updated = db.rescheduleWakePlan(plan.id, deadlineAt);
    if (!updated) return res.status(409).json({ error: "等待计划已经触发或取消。" });
    publishConversationChanged(db.getConversation(conversation.id)!);
    if (Date.parse(updated.deadline_at) <= Date.now()) {
      recordWakeEvent(updated.id, `deadline:${updated.deadline_at}`, "deadline", null);
    }
    const current = db.getWakePlan(updated.id)!;
    return res.json({ wakePlan: publicWakePlan(current), triggered: current.state === "triggered" });
  });

  api.patch("/conversations/:id/wake-plans/:planId/prompts", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    const plan = conversation ? db.getWakePlanForUser(String(req.params.planId), session.user_id) : undefined;
    if (!conversation || !plan || plan.conversation_id !== conversation.id) {
      return res.status(404).json({ code: "WAKE_PLAN_NOT_FOUND", error: "等待计划不存在。" });
    }
    const body = req.body;
    const allowedFields = plan.mode === "time"
      ? new Set(["revision", "successPrompt", "model", "reasoningEffort"])
      : new Set(["revision", "successPrompt", "failurePrompt", "timeoutPrompt", "model", "reasoningEffort"]);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !allowedFields.has(key))) {
      return res.status(400).json({ code: "WAKE_PROMPTS_INVALID", error: "续跑提示词请求包含不允许的字段。" });
    }
    const expectedRevision = Number(body.revision);
    const successPrompt = editableWakePrompt(body.successPrompt);
    const failurePrompt = plan.mode === "time" ? successPrompt : editableWakePrompt(body.failurePrompt);
    const timeoutPrompt = plan.mode === "time" ? successPrompt : editableWakePrompt(body.timeoutPrompt);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0 || !successPrompt || !failurePrompt || !timeoutPrompt) {
      return res.status(400).json({ code: "WAKE_PROMPTS_INVALID", error: "续跑提示词不能为空，且每段不能超过 20,000 个字符。" });
    }
    if ((body.model !== undefined && typeof body.model !== "string")
      || (body.reasoningEffort !== undefined && typeof body.reasoningEffort !== "string")) {
      return res.status(400).json({ code: "WAKE_SELECTION_INVALID", error: "续跑模型或思考深度无效。" });
    }
    let selection: AgentSelection | undefined;
    if (body.model !== undefined || body.reasoningEffort !== undefined) {
      try {
        selection = resolveAgentSelection(
          optionsForConversation(conversation),
          body.model ?? plan.agent_model,
          body.reasoningEffort ?? plan.reasoning_effort,
        );
      } catch (error) {
        return res.status(400).json({ code: "WAKE_SELECTION_INVALID", error: error instanceof Error ? error.message : "续跑模型或思考深度无效。" });
      }
    }
    const updated = db.updateWakePlanPrompts({
      id: plan.id,
      expectedRevision,
      successPrompt,
      failurePrompt,
      timeoutPrompt,
      selection,
    });
    if (!updated) {
      return res.status(409).json({
        code: "WAKE_PLAN_CONFLICT",
        error: "等待计划已被其他页面修改、已经触发或取消，请刷新后重试。",
      });
    }
    publishConversationChanged(db.getConversation(conversation.id)!);
    return res.json({ wakePlan: publicWakePlan(updated) });
  });

  api.post("/conversations/:id/wake-plans/:planId/trigger", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    const plan = conversation ? db.getWakePlanForUser(String(req.params.planId), session.user_id) : undefined;
    if (!conversation || !plan || plan.conversation_id !== conversation.id) return res.status(404).json({ error: "等待计划不存在。" });
    const result = recordWakeEvent(plan.id, `manual:${crypto.randomUUID()}`, "manual", "用户手动立即继续");
    return result.status === "triggered" ? res.json({ status: result.status, wakePlan: publicWakePlan(result.plan) }) : res.status(409).json({ error: "等待计划已经触发或取消。" });
  });

  api.get("/conversations/:id/messages", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    const before = typeof req.query.before === "string" ? req.query.before : "";
    if (!before) return res.status(400).json({ error: "缺少消息游标。" });
    const messagePage = db.listMessagesPage(conversation.id, before, conversationMessagePageSize(req.query.limit));
    if (!messagePage) return res.status(400).json({ error: "消息游标无效。" });
    return res.json({
      messages: safeConversationMessages(conversation, messagePage.messages),
      messagePage: { hasMore: messagePage.hasMore, nextCursor: messagePage.nextCursor },
    });
  });

  api.patch("/conversations/:id", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    const title = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 80) : "";
    if (!title) return res.status(400).json({ error: "标题不能为空。" });
    if (req.body?.expectedTitleSource !== undefined && typeof req.body?.expectedTitle !== "string") {
      return res.status(400).json({ error: "缺少预期标题。" });
    }
    // Optional compare-and-set for targeted repairs. There is no await between
    // reading the row, checking the precondition, and updating it.
    if (req.body?.expectedTitle !== undefined && (req.body.expectedTitle !== conversation.title
      || req.body.expectedTitleSource !== conversation.title_source)) {
      return res.status(409).json({ error: "标题已变化，请刷新后重试。" });
    }
    db.updateConversation(conversation.id, { title, titleSource: "manual" });
    await runner.renameRemoteThread(conversation.id, title).catch(() => undefined);
    return res.json({ conversation: db.getConversationForUser(conversation.id, session.user_id) });
  });

  api.put("/conversations/:id/pin", (req, res) => {
    const session = res.locals.session as SessionRow;
    if (typeof req.body?.pinned !== "boolean") return res.status(400).json({ error: "置顶状态无效。" });
    const conversation = db.setConversationPinnedForUser(String(req.params.id), session.user_id, req.body.pinned);
    return conversation ? res.json({ conversation }) : res.status(404).json({ error: "会话不存在。" });
  });

  api.put("/conversations/:id/sidebar-position", (req, res) => {
    const session = res.locals.session as SessionRow;
    const targetId = typeof req.body?.targetId === "string" ? req.body.targetId : "";
    const placement = req.body?.placement === "before" || req.body?.placement === "after" ? req.body.placement : null;
    if (!targetId || !placement) return res.status(400).json({ error: "任务顺序无效。" });
    if (!db.moveConversationForUser(session.user_id, String(req.params.id), targetId, placement)) {
      return res.status(400).json({ error: "任务只能在所属项目及相同置顶分组内拖动。" });
    }
    return res.json({ ok: true });
  });

  api.put("/conversations/:id/project", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversationId = String(req.params.id);
    if(db.sqlite.prepare("SELECT 1 FROM dot_sessions WHERE conversation_id=? AND user_id=? UNION SELECT 1 FROM dot_tasks WHERE conversation_id=? AND user_id=?").get(conversationId,session.user_id,conversationId,session.user_id)) return res.status(409).json({error:"PP Dot 关联会话固定在原目标项目。"});
    const targetProjectId = typeof req.body?.projectId === "string" ? req.body.projectId : "";
    if (!targetProjectId) return res.status(400).json({ error: "目标项目无效。" });
    if (deletingConversations.has(conversationId)) return res.status(409).json({ error: "会话正在删除，暂时不能移动。" });
    const requiredExecutorId = isHostRootUser(session.user_id) ? HOST_EXECUTOR_ID : TENANT_LOCAL_EXECUTOR_ID;
    const result = db.moveConversationToProjectForUser(session.user_id, conversationId, targetProjectId, requiredExecutorId);
    if (result.status === "not_found") return res.status(404).json({ error: "会话不存在或已归档。" });
    if (result.status === "project_unavailable") return res.status(404).json({ error: "来源或目标项目不存在、已归档。" });
    if (result.status === "unsupported_executor") return res.status(409).json({ error: "任务只能在同一个本地工作区的项目之间移动。" });
    if (result.status === "busy") return res.status(409).json({ error: "会话仍在运行或有排队、待发送内容，暂时不能移动。" });
    if (result.status === "moved") publishConversationMoved(result.conversation, result.fromProjectId, result.toProjectId);
    return res.json({
      conversation: result.conversation,
      fromProjectId: result.fromProjectId,
      toProjectId: result.toProjectId,
      moved: result.status === "moved",
    });
  });

  api.post("/conversations/:id/seen", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.markConversationResultSeenForUser(String(req.params.id), session.user_id);
    if (conversation) db.touchConversationActivity(conversation.id);
    return conversation ? res.json({ conversation }) : res.status(404).json({ error: "会话不存在。" });
  });

  api.put("/conversations/:id/agent-selection", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    try { return res.json({ selection: saveAgentSelection(session.user_id, req.body?.model, req.body?.reasoningEffort, conversation) }); }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : "模型选项无效。" }); }
  });

  api.post("/conversations/:id/cancel", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    try {
      await stopConversationJobs(conversation.id);
      return res.json({ ok: true });
    } catch (error) {
      return res.status(503).json({ error: error instanceof Error ? error.message : "停止任务失败。" });
    }
  });

  async function garbageCollectConversation(conversation: ConversationRow): Promise<void> {
    // The tombstone prevents new queue admission. Drain the existing execution
    // before touching file metadata so GC cannot race a job's finalization saga.
    await stopConversationJobs(conversation.id, false);
    await resumableUploads.cancelConversationUploads(conversation.id);
    for (const prompt of [...db.listPendingPrompts(conversation.id), ...db.listPendingPrompts(conversation.id, "editing")]) {
      removePendingPromptFiles(prompt, conversation.user_id);
    }
    db.deletePendingPromptsForConversation(conversation.id);
    for (const file of db.listFiles(conversation.id)) removePersistedDeliverable(config.dataRoot, file.relative_path);
    const tenant = ensureTenant(config.tenantRoot, conversation.user_id);
    const project = conversation.project_id ? db.getProject(conversation.project_id) : undefined;
    const segments = project ? db.sqlite.prepare("SELECT native_id FROM agent_engine_sessions WHERE conversation_id=? AND engine_id='codex' AND executor_id=? AND native_id IS NOT NULL").all(conversation.id, project.executor_id) as Array<{ native_id: string }> : [];
    const nativeIds = new Set([...(conversation.codex_thread_id ? [conversation.codex_thread_id] : []), ...segments.map(segment => segment.native_id)]);
    for (const nativeId of nativeIds) {
      if (db.isCodexThreadUsedByAnotherActiveConversation(nativeId, conversation.id)) continue;
      const hostRemoved = await runner.deleteCodexThread(conversation.user_id, conversation.id, nativeId);
      if (hostRemoved === null) removeCodexThreadFiles(tenant.codexHome, nativeId);
    }
    await reader.removeConversationResources(conversation.id, conversation.user_id);
    removeWorkspace(tenant.conversations, conversation.id);
    if (!db.completeConversationDeletion(conversation.id) && db.getConversation(conversation.id)) {
      throw new Error("会话清理状态已经变化");
    }
  }

  api.delete("/conversations/:id", async (req, res) => {
    const session = res.locals.session as SessionRow;
    if(db.sqlite.prepare("SELECT 1 FROM dot_sessions WHERE conversation_id=? AND user_id=? UNION SELECT 1 FROM dot_tasks WHERE conversation_id=? AND user_id=?").get(String(req.params.id),session.user_id,String(req.params.id),session.user_id)) return res.status(409).json({error:"PP Dot 台账引用了此会话，请保留原记录。"});
    const workflow = db.workflows.forConversation(String(req.params.id));
    if (config.maxActiveWorkflows > 0 && workflow && workflow.user_id === session.user_id && !["completed","aborted"].includes(workflow.state)) return res.status(409).json({error:"修改尚未完整收尾，请先完成或安全取消；删除/归档不能释放名额"});
    const id = String(req.params.id);
    const existing = db.getConversationForUser(id, session.user_id) ?? db.getConversationCleanupForUser(id, session.user_id);
    if (!existing) return res.status(404).json({ error: "会话不存在。" });
    if (db.judgmentAttachmentProtectsConversation(existing.id)) return res.status(409).json({error:"此会话有判断簿引用的证据附件，请保留会话；可以归档，冷存储不受影响。"});
    if (deletingConversations.has(existing.id)) return res.status(409).json({ code: "CONVERSATION_DELETING", cleanupState: "deleting", error: "会话正在删除。" });
    const conversation = db.beginConversationDeletion(existing.id, session.user_id);
    if (!conversation) return res.status(409).json({ code: "CONVERSATION_DELETE_CONFLICT", error: "会话删除状态已经变化。" });
    deletingConversations.add(conversation.id);
    try {
      await garbageCollectConversation(conversation);
      return res.status(204).end();
    } catch (error) {
      const message = error instanceof Error ? error.message : "删除失败。";
      db.markConversationCleanupFailed(conversation.id, message);
      return res.status(503).json({
        code: "CONVERSATION_CLEANUP_FAILED",
        cleanupState: "cleanup_failed",
        retryable: true,
        error: `会话已隐藏，但清理未完成：${message}。可安全重试。`,
      });
    } finally {
      deletingConversations.delete(conversation.id);
    }
  });

  function uploadDirectory(req: Request) {
    const session = (req as AuthenticatedRequest).appSession;
    const conversationId = String(req.params.id);
    const conversation = session ? db.getConversationForUser(conversationId, session.user_id) : undefined;
    if (!session || deletingConversations.has(conversationId) || !conversation || conversation.archived_at) throw new Error("会话不存在或已归档");
    return path.join(ensureTenantWorkspace(config.tenantRoot, session.user_id, conversationId), "uploads");
  }
  const upload = attachmentUpload(uploadCapacity,uploadDirectory,config.maxUploadFileBytes);
  const voiceEditUpload = attachmentUpload(uploadCapacity,uploadDirectory,config.maxUploadFileBytes,true);

  function uploadCapacityError(userId: string, uploads: Express.Multer.File[]): { status: number; code: string; error: string } | null {
    if (uploads.length === 0) return null;
    const incoming = uploads.reduce((total, file) => total + file.size, 0);
    if (!isHostRootUser(userId) && db.sumStoredFileBytesForUser(userId) + db.sumActiveResumableBytesForUser(userId) + incoming > config.maxStoredBytesPerUser) {
      return { status: 413, code: "USER_STORAGE_LIMIT", error: "该账号的文件存储已达到安全上限，请先删除不再需要的文件。" };
    }
    // These bytes are already reflected in statfs. Only other reservations
    // and the physical floor remain to be checked at registration.
    try{uploadCapacity.check(0,incoming>8*1024**2);}
    catch(e){
      const problem=uploadCapacityProblem(e);
      if(!problem){removeUnregisteredUploads(uploads);throw e;}
      return {status:problem.status,code:problem.code,error:problem.message};
    }
    return null;
  }

  function rejectUploadsOutsideCapacity(res: Response, userId: string, uploads: Express.Multer.File[]): Response | null {
    const problem = uploadCapacityError(userId, uploads);
    if (!problem) return null;
    removeUnregisteredUploads(uploads);
    return res.status(problem.status).json({ code: problem.code, error: problem.error });
  }

  api.put("/conversations/:id/draft", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    db.touchConversationActivity(conversation.id);
    if (deletingConversations.has(conversation.id)) return res.status(409).json({ error: "会话正在删除。" });
    if (typeof req.body?.content !== "string") return res.status(400).json({ error: "草稿正文无效。" });
    const content = req.body.content.slice(0, 100_000);
    const quoteExcerpt = submittedQuoteExcerpt(req.body?.quoteExcerpt);
    const voiceIds = submittedVoiceTranscriptionIds(req.body?.voiceTranscriptionIds);
    if (!db.validateVoiceTranscriptions(voiceIds, session.user_id, conversation.id)) {
      return res.status(400).json({ error: "语音转写记录无效、已发送或不属于此会话。" });
    }
    // A timed-out request can arrive after the next one. Keep the existing
    // unversioned contract for older clients, and check ownership above.
    if (req.body.expectedUpdatedAt !== undefined) {
      const current = db.getComposerDraft(conversation.id) ?? null;
      if ((current?.updated_at ?? null) !== req.body.expectedUpdatedAt)
        return res.status(412).json({conflict:true,composerDraft:current});
    }
    return res.json({ composerDraft: db.saveComposerDraft(conversation.id, content, quoteExcerpt, voiceIds) ?? null });
  });

  api.post("/conversations/:id/draft/files", upload, (req, res) => {
    const session = res.locals.session as SessionRow;
    const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) { removeUnregisteredUploads(uploaded); return res.status(404).json({ error: "会话不存在。" }); }
    db.touchConversationActivity(conversation.id);
    if (conversation.archived_at) { removeUnregisteredUploads(uploaded); return res.status(409).json({ error: "会话已归档，请恢复后再继续发送。" }); }
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) { removeUnregisteredUploads(uploaded); return res.status(409).json({ code: "COLD_STORAGE_RESTORE_REQUIRED", state: conversation.cold_storage_state, error: "历史正在恢复，请恢复完成后再发送。" }); }
    if (deletingConversations.has(conversation.id)) { removeUnregisteredUploads(uploaded); return res.status(409).json({ error: "会话正在删除。" }); }
    if (uploaded.length === 0) return res.status(400).json({ error: "没有收到附件。" });
    const capacityRejection = rejectUploadsOutsideCapacity(res, session.user_id, uploaded);
    if (capacityRejection) return capacityRejection;
    const existing = db.getComposerDraft(conversation.id);
    if ((existing?.files.length ?? 0) + db.listActiveResumableUploads(conversation.id).length + uploaded.length > 12) {
      removeUnregisteredUploads(uploaded);
      return res.status(400).json({ error: "单个会话草稿最多包含 12 个附件。" });
    }
    const uploadedFiles = registerComposerUploads(session.user_id, conversation.id, uploaded);
    return res.status(201).json({ composerDraft: db.getComposerDraft(conversation.id)!, uploadedFiles });
  });

  api.delete("/conversations/:id/draft/files/:fileId", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    db.touchConversationActivity(conversation.id);
    const file = db.getFileForUser(String(req.params.fileId), session.user_id);
    if (!file || file.conversation_id !== conversation.id || file.composer_draft_id !== conversation.id) {
      return res.status(404).json({ error: "草稿附件不存在。" });
    }
    const workspace = ensureTenantWorkspace(config.tenantRoot, session.user_id, conversation.id);
    try { fs.rmSync(resolveInside(workspace, file.relative_path), { force: true }); } catch {}
    db.removeFile(file.id);
    db.deleteCompletedResumableUploadForFile(file.id);
    db.pruneEmptyComposerDraft(conversation.id);
    if (db.getComposerDraft(conversation.id)) db.touchComposerDraft(conversation.id);
    return res.json({ composerDraft: db.getComposerDraft(conversation.id) ?? null });
  });

  api.delete("/conversations/:id/draft", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) return res.status(409).json({ code: "COLD_STORAGE_RESTORE_REQUIRED", state: conversation.cold_storage_state, error: "历史正在恢复，请恢复完成后再编辑草稿。" });
    db.touchConversationActivity(conversation.id);
    await resumableUploads.cancelConversationUploads(conversation.id);
    const draft = db.getComposerDraft(conversation.id);
    if (draft) {
      removeComposerDraftFiles(draft, session.user_id);
      db.deleteComposerDraft(conversation.id);
    }
    return res.status(204).end();
  });

  const voiceRequestTiming = (req: Request, res: Response, next: NextFunction) => {
    const started = performance.now();
    const forwarded = req.get("X-Request-ID") ?? "";
    const id = /^[a-f0-9]{32}$/.test(forwarded) ? forwarded : newId();
    res.locals.voiceTiming = (stage: string) => console.info("[voice-timing]", JSON.stringify({
      at: new Date().toISOString(), requestId: id, stage, elapsedMs: Math.round(performance.now() - started),
      audioId: req.file?.filename.split(".")[0], status: res.statusCode,
    }));
    res.on("finish", () => res.locals.voiceTiming("request_finished"));
    next();
  };

  const makeVoiceUpload = (files:number) => multer({
    storage: multer.diskStorage({
      destination(_req, _file, callback) {
        if (availableDiskBytes(true) < config.minimumFreeDiskBytes) return callback(new Error("磁盘可用空间低于上传安全水位"), "");
        return callback(null, transcription.audioRoot);
      },
      filename(_req, file, callback) {
        const mime = file.mimetype.toLowerCase().split(";", 1)[0];
        callback(null, `${crypto.randomUUID()}${AUDIO_MIME_EXTENSIONS[mime] ?? ""}`);
      },
    }),
    limits: { files, fileSize: 30 * 1024 * 1024, fields: 8, fieldSize: 400 * 1024 },
    fileFilter(_req, file, callback) {
      const mime = file.mimetype.toLowerCase().split(";", 1)[0];
      callback(null, Boolean(AUDIO_MIME_EXTENSIONS[mime]));
    },
  });

  const voiceUpload = makeVoiceUpload(1);
  const voiceMessageUpload = makeVoiceUpload(MAX_VOICE_EDIT_CLIPS).array("audio",MAX_VOICE_EDIT_CLIPS);

  function voiceBatch<T extends Express.Multer.File>(body: Record<string,unknown>, uploaded: T[], edit: boolean) {
    type Clip = { clientRecordingId: string; insertAt: number; provider?: unknown };
    const raw = typeof body.message === "string" ? body.message : "";
    // Textarea offsets refer to LF text. A FormData browser expands LF to
    // CRLF on the wire. Restore the original code units before validating
    // carets, hashing a receipt, or moving earlier unresolved clips.
    const content = edit || body.clips !== undefined || body.insertAt !== undefined
      ? raw.replace(/\r\n?/g, "\n") : raw.trim().slice(0,100_000);
    let specs: Clip[];
    if (body.clips !== undefined) {
      try { specs=JSON.parse(String(body.clips)); }
      catch { throw new VoiceSubmissionError("录音列表无效。",400); }
    } else {
      specs=[{clientRecordingId:String(body.clientRecordingId ?? ""), provider:body.provider,
        insertAt:!edit && body.insertAt === undefined ? content.length : Number(body.insertAt)}];
    }
    if (!Array.isArray(specs) || !specs.length || specs.length > MAX_VOICE_EDIT_CLIPS ||
        (edit ? uploaded.length < specs.length : uploaded.length !== specs.length))
      throw new VoiceSubmissionError("请核对录音数量。",400);
    const audio = uploaded.slice(0,specs.length);
    const clips = specs.map((item, i) => {
      const file = audio[i];
      const mimeType = file.mimetype.toLowerCase().split(";",1)[0];
      const extension = AUDIO_MIME_EXTENSIONS[mimeType];
      if (!file.size || !extension || path.extname(file.filename) !== extension
          || typeof item?.clientRecordingId !== "string" || !Number.isSafeInteger(item.insertAt)
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.clientRecordingId))
        throw new VoiceSubmissionError("录音格式、标识或位置无效，请重试。",400);
      if (file.size > 30 * 1024 * 1024) throw new VoiceSubmissionError("单段录音超过 30 MiB。",413);
      return { recordingId:item.clientRecordingId, insertAt:item.insertAt, filePath:file.path,
        mimeType, provider:checkedVoiceProvider(config,item.provider) };
    });
    // Original uploads coexist with the persisted recordings until commit.
    // Check the whole batch before copying. The common error handler retains
    // the precise upload capacity code for clients that can retry.
    uploadCapacity.check(audio.reduce((total,f)=>total+f.size,0),true);
    return { audio, attachments:uploaded.slice(specs.length),
      submission:{ ...clips[0], additionalClips:clips.slice(1), content } };
  }

  const transcriptionLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator(_req, res) { return String((res.locals.session as SessionRow).user_id); },
    message: { error: "语音识别请求过于频繁，请稍后再试。" },
  });

  api.post("/conversations/:id/voice-messages", transcriptionLimiter, voiceRequestTiming, voiceMessageUpload, (req, res) => {
    const uploaded = (req.files ?? []) as Express.Multer.File[];
    req.file = uploaded[0];
    res.locals.voiceTiming?.("upload_received");
    if (!uploaded.length) return res.status(400).json({ error: "没有收到可识别的录音。" });
    try {
      const session = res.locals.session as SessionRow;
      const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
      if (!conversation) return res.status(404).json({ error: "会话不存在。" });
      if (conversation.archived_at || (!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local") || deletingConversations.has(conversation.id)) return res.status(409).json({ error: "请恢复会话后再发送。" });
      const {submission}=voiceBatch(req.body,uploaded,false);
      let replay = false;
      const pendingPrompt = voiceSubmissions.accept({ conversation, ...submission,
        draftReceipt:req.body?.draftReceipt, onReplay:()=>{replay=true;},
        quote: submittedQuoteExcerpt(req.body?.quoteExcerpt), selection: conversationAgentSelection(conversation),
        voiceIds: submittedVoiceTranscriptionIds(req.body?.voiceTranscriptionIds), maximumBytes: maximumStoredBytesForUser(session.user_id) });
      db.touchConversationActivity(conversation.id);
      res.status(202).json({ accepted: true, pendingPrompt, ...(replay ? {replay:true,composerDraft:db.getComposerDraft(conversation.id)??null} : {}) });
      scheduleBackground("voice_submission", () => voiceSubmissions.pump());
    } catch (error) {
      if (error instanceof VoiceSubmissionError || error instanceof TranscriptionError) {
        if (error.status === 412) return res.status(412).json({error:error.message,code:"DRAFT_CHANGED",
          composerDraft:db.getComposerDraft(String(req.params.id))??null});
        return res.status(error.status).json({error:error.message});
      }
      throw error;
    } finally { removeUnregisteredUploads(uploaded); }
  });

  api.post("/conversations/:id/pending-prompts/:promptId/retry-voice", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    const pending = db.getPendingPromptForUser(String(req.params.promptId), session.user_id);
    if (!conversation || !pending || pending.conversation_id !== conversation.id) return res.status(404).json({ error: "语音消息不存在。" });
    if (conversation.archived_at || (!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) return res.status(409).json({ error: "请恢复会话后再重试。" });
    const { submissionId, retryVersion } = req.body ?? {};
    if ((submissionId !== undefined && typeof submissionId !== "string") ||
        (retryVersion !== undefined && !(Number.isSafeInteger(retryVersion) && retryVersion >= 0)))
      return res.status(400).json({ error: "语音重试标识无效。" });
    let provider: TranscriptionProvider | undefined;
    try { provider = checkedVoiceProvider(config, req.body?.provider); }
    catch (error) {
      if (error instanceof TranscriptionError) return res.status(error.status).json({ error: error.message });
      throw error;
    }
    if (provider && (!submissionId || retryVersion === undefined))
      return res.status(409).json({ error: "请先核对要切换的录音。" });
    if (!voiceSubmissions.retry(session.user_id, pending.id, provider, submissionId, retryVersion))
      return res.status(409).json({ error: "语音状态已变化，请核对当前转写结果。" });
    res.status(202).json({ accepted: true });
    scheduleBackground("voice_submission_retry", () => voiceSubmissions.pump());
  });

  api.post('/opportunities/ideas/:id/voice-feedback', transcriptionLimiter, voiceUpload.single('audio'), (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ error: '没有收到可识别的录音。' });
    try {
      const user = (res.locals.session as SessionRow).user_id;
      const recordingId = String(req.body?.clientRecordingId ?? '');
      const draftText = typeof req.body?.draftText === 'string' ? req.body.draftText : '';
      const baseRevision = req.body?.baseRevision === undefined ? undefined : Number(req.body.baseRevision);
      if (baseRevision !== undefined && (!Number.isSafeInteger(baseRevision) || baseRevision < 1)) return res.status(400).json({ error: '录音关联的卡片版本无效。' });
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(recordingId) || draftText.length > 6000) return res.status(400).json({ error: '录音 ID 或反馈长度无效。' });
      const submission = opportunityVoice.accept({ user, ideaId: String(req.params.id), recordingId, draftText, baseRevision, filePath: file.path, mimeType: file.mimetype.split(';', 1)[0]!, maximumBytes: maximumStoredBytesForUser(user) });
      res.status(202).json({ accepted: true, submission });
      scheduleBackground('opportunity_voice', () => opportunityVoice.pump());
    } catch (error) {
      if (error instanceof OpportunityError) return res.status(error.status).json({ error: error.message });
      throw error;
    } finally { fs.rmSync(file.path, { force: true }); }
  });
  api.post('/opportunities/ideas/:id/voice-feedback/:voiceId/retry', (req, res) => {
    try {
      opportunityVoice.retry((res.locals.session as SessionRow).user_id, String(req.params.id), String(req.params.voiceId));
      res.status(202).json({ accepted: true });
      scheduleBackground('opportunity_voice_retry', () => opportunityVoice.pump());
    } catch (error) {
      if (error instanceof OpportunityError) return res.status(error.status).json({ error: error.message });
      throw error;
    }
  });

  // Progress belongs to the authenticated uploader. Return neither the
  // transcript nor the recording, context, upstream payload or another user.
  api.get("/transcriptions/:recordingId/progress", (req, res) => {
    const id = String(req.params.recordingId);
    res.setHeader("Cache-Control", "private, no-store");
    const user = (res.locals.session as SessionRow).user_id;
    const receipt = /^[a-f0-9-]{36}$/i.test(id) ? db.getVoiceTranscriptionReceipt(user, id) : undefined;
    if (!receipt || receipt.purpose !== "composer") return res.json({ state: "unknown" });
    return res.json({ state: receipt.state, provider: receipt.provider,
      retry: receipt.state === "processing" ? readVoiceRetry(receipt.retry_json) ?? null : null });
  });

  api.post("/transcriptions", transcriptionLimiter, voiceRequestTiming, voiceUpload.single("audio"), async (req, res) => {
    const file = req.file;
    res.locals.voiceTiming?.("upload_received");
    if (!file) return res.status(400).json({ error: "没有收到可识别的录音，请重新录制。" });
    let persistedAudio: PersistedVoiceRecording | undefined;
    let activeProvider: TranscriptionProvider | undefined;
    let allowSwitch = false;
    try {
      const session = res.locals.session as SessionRow;
      const clientRecordingId = typeof req.body?.clientRecordingId === "string" ? req.body.clientRecordingId.trim() : "";
      if (clientRecordingId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientRecordingId)) {
        return res.status(400).json({ error: "语音录音 ID 无效，请重新录音。" });
      }
      const requestId = req.body?.requestId;
      if (requestId !== undefined && (typeof requestId !== "string" || !clientRecordingId ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)))
        return res.status(400).json({ error: "语音请求 ID 无效。" });
      const audioBytes = fs.statSync(file.path).size;
      const audioSha256 = sha256File(file.path);
      const conversationId = typeof req.body?.conversationId === "string" ? req.body.conversationId.trim() : "";
      const conversation = conversationId ? db.getConversationForUser(conversationId, session.user_id) : undefined;
      if (conversationId && !conversation) return res.status(404).json({ error: "会话不存在。" });
      const projectId = typeof req.body?.projectId === "string" ? req.body.projectId.trim() : "";
      const project = projectId ? db.getActiveProjectForUser(projectId, session.user_id) : undefined;
      if (projectId && !project) return res.status(404).json({ error: "项目不存在。" });
      const purpose = req.body?.purpose === "search" ? "search" : "composer";
      const lexiconProjectId = conversation?.project_id ?? project?.id ?? null;
      const receipt = clientRecordingId ? db.getVoiceTranscriptionReceipt(session.user_id, clientRecordingId) : undefined;
      if (clientRecordingId) {
        const existing = db.getVoiceTranscriptionByClientRecordingId(session.user_id, clientRecordingId);
        if ((existing?.conversation_id && existing.conversation_id !== conversationId)
            || (existing?.project_id && existing.project_id !== lexiconProjectId)
            || (receipt?.conversation_id && receipt.conversation_id !== conversationId)
            || (receipt?.project_id && receipt.project_id !== lexiconProjectId)
            || (receipt?.purpose && receipt.purpose !== purpose))
          return res.status(409).json({ error: "同一录音 ID 已用于其他会话、项目或用途。" });
        if (existing) {
          if (existing.audio_bytes !== audioBytes || existing.audio_sha256 !== audioSha256) return res.status(409).json({ error: "同一录音 ID 对应了不同音频内容。" });
          return res.json({ text: existing.raw_text, transcriptionId: existing.id });
        }
        if (receipt && (receipt.audio_bytes !== audioBytes || receipt.audio_sha256 !== audioSha256)) return res.status(409).json({ error: "同一录音 ID 对应了不同音频内容。" });
        const queuedVoice = voiceSubmissions.get(session.user_id, clientRecordingId);
        if (queuedVoice) {
          if (conversationId && queuedVoice.conversation_id !== conversationId)
            return res.status(409).json({ error: "同一录音 ID 已用于其他会话。" });
          const queuedAudio = JSON.parse(queuedVoice.audio_json) as PersistedVoiceRecording;
          if (queuedAudio.bytes !== audioBytes || queuedAudio.sha256 !== audioSha256) return res.status(409).json({ error: "同一录音 ID 对应了不同音频内容。" });
          // Send can reach the server just before the original upload handler.
          // Let the durable queue own that race instead of starting a second ASR.
          // Return immediately. Unrelated recordings may still be retrying.
          scheduleBackground("voice_handoff_recovery", () => voiceSubmissions.pump());
          return res.status(409).json({ error: "录音已交给待发送队列，请在队列中查看或重试。" });
        }
        if (receipt?.state === "processing") {
          if (req.body?.provider !== undefined && req.body.provider !== receipt.provider)
            return res.status(409).json({ error: "这段录音正在转写，请先等待转写结果。" });
          activeProvider = receipt.provider ?? undefined;
          allowSwitch = !!receipt.can_switch;
          const pending = voiceTranscriptionInFlight.get(`${session.user_id}:${clientRecordingId}`);
          if (pending) return res.json(await pending.pending);
          return res.status(409).json({ error: "这段语音正在识别，请稍后重试。" });
        }
      }
      const { provider, isolatedSwitch } = directVoiceProvider(config,
        db.getTranscriptionProvider(session.user_id, config.transcriptionProvider), req.body?.provider, receipt, purpose);
      activeProvider = provider;
      allowSwitch = !!clientRecordingId && purpose === "composer" && receipt?.can_switch !== 0;
      let attachmentNames: string[] = [];
      try {
        const parsed = JSON.parse(typeof req.body?.attachmentNames === "string" ? req.body.attachmentNames : "[]");
        if (Array.isArray(parsed)) attachmentNames = parsed.filter((value): value is string => typeof value === "string").slice(0, 12);
      } catch {}
      const recentMessages = !isolatedSwitch && conversation
        ? db.listMessages(conversation.id).slice(-10).map((message) => ({ role: message.role, content: message.content }))
        : [];
      const lexiconSelection = isolatedSwitch ? undefined : db.selectVoiceLexiconTerms(session.user_id, lexiconProjectId, config.voiceLexiconMaxTerms);
      const selectedLexicon = lexiconSelection ? formatVoiceLexiconTerms(lexiconSelection.terms) : { lines: [], ids: [] };
      const attachments = !isolatedSwitch && conversation ? (() => {
        const workspace = ensureTenantWorkspace(config.tenantRoot, session.user_id, conversation.id);
        const available = db.listFiles(conversation.id).filter((candidate) => candidate.kind === "upload").reverse();
        const used = new Set<string>();
        return attachmentNames.flatMap((name) => {
          const row = available.find((candidate) => !used.has(candidate.id) && candidate.original_name === name);
          if (!row) return [];
          used.add(row.id);
          try {
            const filePath = resolveInside(workspace, row.relative_path);
            if (!fs.existsSync(filePath)) return [];
            return [{ name: row.original_name, filePath, mimeType: row.mime_type, size: row.size }];
          } catch { return []; }
        });
      })() : [];
      const controller = new AbortController();
      const runTranscription = async (claim?: { attempts: number; retry_json: string | null }): Promise<{ text: string; transcriptionId: string }> => {
        try {
          const retryFrom = readVoiceRetry(claim?.retry_json);
          if (claim?.retry_json && !retryFrom) throw new TranscriptionError("重试进度异常，请手动重试。", 409);
          const onRetry = purpose === "composer" ? (progress: VoiceRetryProgress) => {
            if (claim) voiceSubmissions.draftRetry(session.user_id, clientRecordingId, provider, progress, isolatedSwitch, claim.attempts);
          } : undefined;
          const audit = createTranscriptionAudit(config, provider, session.user_id, purpose, selectedLexicon);
          const text = await transcription.transcribe(file.filename, isolatedSwitch ? { purpose } : {
            purpose,
            draftText: typeof req.body?.draftText === "string" ? req.body.draftText : "",
            attachmentNames,
            attachments,
            recentMessages,
            projectTitle: lexiconProjectId ? db.getActiveProjectForUser(lexiconProjectId, session.user_id)?.name : undefined,
            keywordSelection: lexiconSelection?.diagnostics,
            excludedTerms: db.suppressedVoiceLexiconTerms(session.user_id, lexiconProjectId),
            personalizedTerms: ["Codex Web", ...selectedLexicon.lines],
          }, { ...audit.options, isolatedSwitch, onRetry, retryFrom, signal: controller.signal });
          controller.signal.throwIfAborted();
          const transcriptionId = newId();
          persistedAudio = persistVoiceRecording({
            dataRoot: config.dataRoot,
            sourcePath: file.path,
            userId: session.user_id,
            transcriptionId,
            mimeType: file.mimetype.toLowerCase().split(";", 1)[0] ?? "application/octet-stream",
          });
          db.sqlite.exec("BEGIN IMMEDIATE");
          try {
            db.createVoiceTranscription({
              id: transcriptionId, userId: session.user_id, clientRecordingId: clientRecordingId || null,
              conversationId: conversation?.id ?? null, projectId: conversation?.project_id ?? null, rawText: text,
              ...audit.record(), audio: persistedAudio,
            });
            if (clientRecordingId) db.updateVoiceTranscriptionReceipt({ userId: session.user_id, clientRecordingId, state: "succeeded", transcriptionId, expectedAttempt: claim?.attempts });
            db.sqlite.exec("COMMIT");
            persistedAudio = undefined;
          } catch (error) { db.sqlite.exec("ROLLBACK"); throw error; }
          return { text, transcriptionId };
        } catch (error) {
          if (clientRecordingId) db.updateVoiceTranscriptionReceipt({ userId: session.user_id, clientRecordingId, state: "failed", expectedAttempt: claim?.attempts,
            canSwitch: !(error instanceof TranscriptionError) || error.canSwitch, error: error instanceof Error ? error.message : "语音识别失败" });
          throw error;
        }
      };
      if (!clientRecordingId) return res.json(await runTranscription());
      const claimed = db.claimVoiceTranscriptionReceipt({ userId: session.user_id, clientRecordingId, audioSha256, audioBytes,
        provider, isolatedSwitch, conversationId: conversation?.id ?? null, projectId: lexiconProjectId, purpose, requestId });
      if (claimed.state === "failed") {
        // A browser can replay an identical POST on a stale keep-alive
        // connection before the first byte of the response reaches it.
        return res.status(503).json({ error: claimed.last_error || "上次转写未成功，请手动重试。",
          provider: claimed.provider, canSwitch: !!claimed.can_switch });
      }
      if (claimed.state === "succeeded") {
        const completed = db.getVoiceTranscriptionByClientRecordingId(session.user_id, clientRecordingId);
        if (completed) return res.json({ text: completed.raw_text, transcriptionId: completed.id });
        return res.status(409).json({ error: "已收到这段录音的转写回执，请核对原会话。" });
      }
      const key = `${session.user_id}:${clientRecordingId}`;
      const pending = runTranscription(claimed);
      voiceTranscriptionInFlight.set(key, { pending, controller });
      try { return res.json(await pending); }
      finally { voiceTranscriptionInFlight.delete(key); }
    } catch (error) {
      if (persistedAudio) {
        try { removePersistedVoiceRecording(config.dataRoot, persistedAudio.relativePath); } catch {}
      }
      const status = error instanceof TranscriptionError ? error.status : error instanceof Error && error.message.includes("同一录音 ID") ? 409 : 502;
      return res.status(status).json({ error: error instanceof Error ? error.message : "语音识别失败，请重试。",
        provider: activeProvider, canSwitch: allowSwitch && (!(error instanceof TranscriptionError) || error.canSwitch) });
    } finally {
      try { fs.rmSync(file.path, { force: true }); } catch {}
    }
  });

  api.post("/conversations/:id/messages", upload, async (req, res) => {
    const session = res.locals.session as SessionRow;
    const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) { removeUnregisteredUploads(uploaded); return res.status(404).json({ error: "会话不存在。" }); }
    if (conversation.archived_at) { removeUnregisteredUploads(uploaded); return res.status(409).json({ error: "会话已归档，请恢复后再继续发送。" }); }
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) { removeUnregisteredUploads(uploaded); return res.status(409).json({ code: "COLD_STORAGE_RESTORE_REQUIRED", state: conversation.cold_storage_state, error: "历史正在恢复，请恢复完成后再发送。" }); }
    db.touchConversationActivity(conversation.id);
    if (deletingConversations.has(conversation.id)) { removeUnregisteredUploads(uploaded); return res.status(409).json({ error: "会话正在删除。" }); }
    const capacityRejection = rejectUploadsOutsideCapacity(res, session.user_id, uploaded);
    if (capacityRejection) return capacityRejection;
    const prompt = typeof req.body?.message === "string" ? req.body.message.trim().slice(0, 100_000) : "";
    const quoteExcerpt = submittedQuoteExcerpt(req.body?.quoteExcerpt);
    const useComposerDraft = req.body?.useComposerDraft === "true";
    const receipt = conversationInputReceipt(db, session.user_id, conversation.id, req.body?.requestId, {
      content: prompt, quote: quoteExcerpt, useComposerDraft, draftReceipt: req.body?.draftReceipt,
      voiceIds: submittedVoiceTranscriptionIds(req.body?.voiceTranscriptionIds), model: req.body?.model,
      effort: req.body?.reasoningEffort, files: uploaded,
    });
    if (receipt.error || receipt.replay) {
      removeUnregisteredUploads(uploaded);
      if (receipt.error) return res.status(409).json({ error: receipt.error });
      const prior = receipt.replay!;
      return res.status(202).json({ replay: true, queued: true, job: prior.job, message: prior.message,
        pendingPrompt: prior.pending ? publicVoicePending(db, prior.pending) : undefined, ...maintenanceQueueMetadata() });
    }
    const voiceTranscriptionIds = [...new Set([
      ...(useComposerDraft ? db.getComposerDraftVoiceTranscriptionIds(conversation.id) : []),
      ...submittedVoiceTranscriptionIds(req.body?.voiceTranscriptionIds),
    ])].slice(-20);
    if (voiceTranscriptionIds.length > 0 && !db.canSubmitVoiceTranscriptions(voiceTranscriptionIds, session.user_id, conversation)) {
      removeUnregisteredUploads(uploaded);
      return res.status(400).json({ error: "语音转写记录无效或已经发送。" });
    }
    if (useComposerDraft && uploaded.length > 0) {
      removeUnregisteredUploads(uploaded);
      return res.status(400).json({ error: "服务器草稿附件无需重复上传。" });
    }
    const composerDraft = useComposerDraft ? db.getComposerDraft(conversation.id) : undefined;
    if (useComposerDraft && req.body?.draftReceipt !== undefined && (!composerDraft
        || !matchesDraftReceipt(req.body.draftReceipt,composerDraft)
        || composerDraft.content.trim() !== prompt || (composerDraft.quote_excerpt??"") !== (quoteExcerpt??""))) {
      return res.status(412).json({code:"DRAFT_CHANGED",composerDraft:composerDraft??null,
        error:"草稿或附件已变化，本次没有发送。请核对草稿和待发送队列。"});
    }
    const attachmentCount = uploaded.length + (composerDraft?.files.length ?? 0);
    if (!prompt && !quoteExcerpt && attachmentCount === 0) return res.status(400).json({ error: "请输入内容、添加引用或上传文件。" });
    let selection: AgentSelection;
    try {
      const currentSelection = conversationAgentSelection(conversation);
      const hasRequestSelection = typeof req.body?.model === "string" || typeof req.body?.reasoningEffort === "string";
      selection = hasRequestSelection
        ? resolveAgentSelection(
            optionsForConversation(conversation),
            typeof req.body?.model === "string" ? req.body.model : currentSelection.model,
            typeof req.body?.reasoningEffort === "string" ? req.body.reasoningEffort : currentSelection.reasoningEffort,
          )
        : currentSelection;
    } catch (error) {
      removeUnregisteredUploads(uploaded);
      return res.status(400).json({ error: error instanceof Error ? error.message : "模型选项无效。" });
    }
    const accepted = (sourceId: string, pending: boolean) => {
      attachVoiceTranscriptions(voiceTranscriptionIds, session, conversation.id,
        pending ? { pendingPromptId: sourceId } : { messageId: sourceId });
      receipt.record?.(sourceId);
    };
    const editingPrompt = db.listPendingPrompts(conversation.id, "editing")[0];

    if (useComposerDraft && editingPrompt) return res.status(409).json({ error: "请先完成或取消正在编辑的待发送任务。" });


    if (editingPrompt) {
      if (editingPrompt.voice_editor || editingPrompt.content.trim() || editingPrompt.quote_excerpt) {
        removeUnregisteredUploads(uploaded);
        return res.status(409).json({ error: "请先完成或取消正在编辑的待发送任务。" });
      }
      if (editingPrompt.files.length + uploaded.length > 12) {
        removeUnregisteredUploads(uploaded);
        return res.status(400).json({ error: "单条任务最多包含 12 个附件。" });
      }
      const rows = pendingUploadRows(conversation.id, editingPrompt.id, uploaded);
      let updated: PendingPromptWithFiles | undefined;
      try {
        updated = db.updatePendingPromptWithFiles({
          id: editingPrompt.id, expectedUpdatedAt: editingPrompt.updated_at, content: prompt, quoteExcerpt,
          selection, nextStatus: "queued", newFiles: rows, accepted: () => accepted(editingPrompt.id, true),
          userId: session.user_id, maximumStoredBytes: maximumStoredBytesForUser(session.user_id),
        });
      } catch (error) { removeUnregisteredUploads(uploaded); throw error; }
      if (!updated) { removeUnregisteredUploads(uploaded); return res.status(409).json({ error: "等待指令的文件状态已经变化，请刷新后重试。" }); }
      if (config.queueAutoStart) await pumpQueue();
      return res.status(202).json({ pendingPrompt: db.getPendingPrompt(updated.id) ?? null, queued: true, ...maintenanceQueueMetadata() });
    }

    if (conversation.external_status === "running"
      || db.sqlite.prepare("SELECT 1 FROM jobs WHERE conversation_id=? AND status='delivering'").get(conversation.id)
      || db.listActiveJobsForConversation(conversation.id).length > 0
      || db.listPendingPrompts(conversation.id).length > 0
      || db.getActiveWakePlan(conversation.id)) {
      const pendingId = newId();
      if (useComposerDraft) {
        const pendingPrompt = db.materializeComposerDraftAsPending(pendingId, conversation.id, prompt, selection, quoteExcerpt,
          "queued", () => accepted(pendingId, true));
        if (config.queueAutoStart) scheduleQueuePump();
        return res.status(202).json({ pendingPrompt, queued: true, externalRunning: conversation.external_status === "running", guidance: conversation.external_status === "running" ? "任务正在本机客户端中执行；再次刷新项目确认空闲后，新指令会自动开始。" : undefined, ...maintenanceQueueMetadata() });
      }
      try {
        db.sqlite.exec("BEGIN IMMEDIATE");
        db.createPendingPrompt(pendingId, conversation.id, prompt, selection, quoteExcerpt);
        registerPendingUploads(session.user_id, conversation.id, pendingId, uploaded);
        accepted(pendingId, true);
        db.sqlite.exec("COMMIT");
      } catch (error) {
        if (db.sqlite.isTransaction) db.sqlite.exec("ROLLBACK");
        removeUnregisteredUploads(uploaded);
        throw error;
      }
      if (config.queueAutoStart) scheduleQueuePump();
      return res.status(202).json({ pendingPrompt: db.getPendingPrompt(pendingId), queued: true, externalRunning: conversation.external_status === "running", guidance: conversation.external_status === "running" ? "任务正在本机客户端中执行；再次刷新项目确认空闲后，新指令会自动开始。" : undefined, ...maintenanceQueueMetadata() });
    }

    const messageId = newId();
    const createdAt = new Date().toISOString();
    if (useComposerDraft) {
      const job = db.materializeComposerDraftAsJob(messageId, newId(), conversation.id, prompt, selection, quoteExcerpt,
        () => accepted(messageId, false));
      scheduleConversationTitle(conversation.id, messageId, prompt, job.id);
      const queuePosition = db.getQueuePosition(job.id) ?? 1;
      publishQueuePositions();
      res.status(202).json({ job: { ...job, queuePosition }, message: { id: messageId }, queued: true, ...maintenanceQueueMetadata() });
      if (config.queueAutoStart) scheduleQueuePump();
      return;
    }
    const userMessage = { id: messageId, conversation_id: conversation.id, role: "user" as const, content: prompt, quote_excerpt: quoteExcerpt, created_at: createdAt };
    const fileRows: FileRow[] = uploaded.map((file) => ({
        id: newId(), conversation_id: conversation.id, message_id: messageId, pending_prompt_id: null,
        original_name: safeUploadName(file.originalname).displayName,
        relative_path: path.posix.join("uploads", file.filename), mime_type: file.mimetype || "application/octet-stream",
        size: file.size, kind: "upload" as const, created_at: createdAt,
    }));
    let job: JobRow;
    try { job = db.createJobWithMessageAndFiles(newId(), userMessage, fileRows, selection, session.user_id,
      maximumStoredBytesForUser(session.user_id), undefined, () => accepted(messageId, false)); }
    catch (error) { removeUnregisteredUploads(uploaded); throw error; }
    scheduleConversationTitle(conversation.id, messageId, prompt, job.id);
    const queuePosition = db.getQueuePosition(job.id) ?? 1;
    publishQueuePositions();
    res.status(202).json({ job: { ...job, queuePosition }, message: { id: messageId }, queued: true, ...maintenanceQueueMetadata() });
    if (config.queueAutoStart) scheduleQueuePump();
  });

  api.put("/conversations/:id/pending-prompts/order", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) return res.status(409).json({ code: "COLD_STORAGE_RESTORE_REQUIRED", state: conversation.cold_storage_state, error: "历史正在恢复，请恢复完成后再调整待发送任务。" });
    db.touchConversationActivity(conversation.id);
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((id: unknown): id is string => typeof id === "string") : [];
    try { return res.json({ pendingPrompts: db.reorderPendingPrompts(conversation.id, ids).map(p=>publicVoicePending(db,p)) }); }
    catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "调整顺序失败。" }); }
  });

  const legacySteersInFlight = new Set<string>();
  api.use('/conversations/:id/pending-prompts/:promptId', (req, res, next) => {
    const session = res.locals.session as SessionRow;
    const id = String(req.params.promptId);
    if (legacySteersInFlight.has(id) && db.getPendingPromptForUser(id, session.user_id)) {
      return res.status(409).json({ error: '正在发送引导，请等待发送结果后再编辑或重发。' });
    }
    next();
  });

  api.post("/conversations/:id/pending-prompts/:promptId/voice-edit", transcriptionLimiter, voiceEditUpload, (req, res) => {
    const session = res.locals.session as SessionRow;
    const uploaded = (req.files ?? []) as (Express.Multer.File & {sha256:string})[];
    let cleanup: Express.Multer.File[] = uploaded;
    try {
      const conversation = db.getConversationForUser(String(req.params.id),session.user_id);
      const pendingId = String(req.params.promptId);
      if (!conversation || deletingConversations.has(conversation.id) || conversation.archived_at ||
          (!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local"))
        return res.status(409).json({error:"请恢复会话后再编辑。"});
      if (isVoicePending(db,pendingId)) return res.status(409).json({error:"请通过新消息或语音补充要求。"});
      const {submission,audio,attachments}=voiceBatch(req.body,uploaded,true);
      let removeFileIds: string[];
      try {
        removeFileIds=JSON.parse(req.body.removedFileIds ?? "[]");
        if (!Array.isArray(removeFileIds) || removeFileIds.length>12 || removeFileIds.some(id=>typeof id!=="string")) throw Error();
      } catch { return res.status(400).json({error:"待移除附件列表无效。"}); }
      const result = voiceSubmissions.acceptEdit({
        conversation,pendingId,...submission,expectedUpdatedAt:String(req.body.expectedUpdatedAt ?? ""),
        quote:submittedQuoteExcerpt(req.body.quoteExcerpt), voiceIds:submittedVoiceTranscriptionIds(req.body.voiceTranscriptionIds),
        maximumBytes:maximumStoredBytesForUser(session.user_id),files:pendingUploadRows(conversation.id,pendingId,attachments),
        fileHashes:attachments.map(file=>file.sha256),removeFileIds,
      });
      if (!result.replay) {
        cleanup=audio;
        const workspace=ensureTenantWorkspace(config.tenantRoot,session.user_id,conversation.id);
        for (const file of result.removed) {
          try { fs.rmSync(resolveInside(workspace,file.relative_path),{force:true}); } catch {}
          db.deleteCompletedResumableUploadForFile(file.id);
        }
        db.touchConversationActivity(conversation.id);
      }
      res.status(202).json({accepted:true,pendingPrompt:result.pendingPrompt,...(result.replay?{replay:true}:{})});
      scheduleBackground("pending_voice_edit", () => voiceSubmissions.pump());
    } catch(error) {
      if(error instanceof VoiceSubmissionError || error instanceof TranscriptionError)return res.status(error.status).json({error:error.message});
      throw error;
    } finally { removeUnregisteredUploads(cleanup); }
  });

  api.post("/conversations/:id/pending-prompts/:promptId/edit", (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) return res.status(409).json({ code: "COLD_STORAGE_RESTORE_REQUIRED", state: conversation.cold_storage_state, error: "历史正在恢复，请恢复完成后再编辑待发送任务。" });
    db.touchConversationActivity(conversation.id);
    const prompt = db.getPendingPromptForUser(String(req.params.promptId), session.user_id);
    if (!prompt || prompt.conversation_id !== conversation.id) return res.status(404).json({ error: "待发送任务不存在。" });
    if (db.listPendingPrompts(conversation.id, "editing").length > 0) return res.status(409).json({ error: "请先完成或取消正在编辑的待发送任务。" });
    if(isVoicePending(db,prompt.id))return res.status(409).json({error:"请通过新消息或语音补充要求。"});
    const editingPrompt = db.beginEditingPendingPrompt(prompt.id);
    if (editingPrompt && (prompt.steer_state || prompt.voiceSubmission?.slot_at)) scheduleBackground("voice_after_edit", () => voiceSubmissions.pump());
    return editingPrompt ? res.json({ editingPrompt }) : res.status(409).json({ error: "待发送队列已经变化，请刷新后重试。" });
  });

  api.post("/conversations/:id/pending-prompts/:promptId/restore", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) return res.status(409).json({ code: "COLD_STORAGE_RESTORE_REQUIRED", state: conversation.cold_storage_state, error: "历史正在恢复，请恢复完成后再继续任务。" });
    db.touchConversationActivity(conversation.id);
    const prompt = db.getPendingPromptForUser(String(req.params.promptId), session.user_id);
    if (!prompt || prompt.conversation_id !== conversation.id) return res.status(404).json({ error: "待发送任务不存在。" });
    if (req.body?.expectedUpdatedAt !== undefined && req.body.expectedUpdatedAt !== prompt.updated_at) {
      return res.status(409).json({ error: "任务已在其他页面更新，请核对最新内容后再操作。" });
    }
    if (!prompt.voice_editor && !prompt.content.trim() && !prompt.quote_excerpt && !prompt.files.length) return res.status(409).json({ error: "请输入内容、添加引用或上传文件。" });
    const restored = db.restorePendingPrompt(prompt.id);
    if (!restored) return res.status(409).json({ error: "该任务当前不在编辑状态。" });
    if (config.queueAutoStart) await pumpQueue();
    const pending = db.getPendingPrompt(prompt.id);
    return res.json({ pendingPrompt: pending ? publicVoicePending(db, pending) : null, activeJob: currentPublicJob(conversation.id), queued: true, ...maintenanceQueueMetadata() });
  });

  api.put("/conversations/:id/pending-prompts/:promptId", upload, async (req, res) => {
    const session = res.locals.session as SessionRow;
    const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) { removeUnregisteredUploads(uploaded); return res.status(404).json({ error: "会话不存在。" }); }
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) { removeUnregisteredUploads(uploaded); return res.status(409).json({ code: "COLD_STORAGE_RESTORE_REQUIRED", state: conversation.cold_storage_state, error: "历史正在恢复，请恢复完成后再编辑任务。" }); }
    db.touchConversationActivity(conversation.id);
    const pending = db.getPendingPromptForUser(String(req.params.promptId), session.user_id);
    if (!pending || pending.conversation_id !== conversation.id) { removeUnregisteredUploads(uploaded); return res.status(404).json({ error: "待发送任务不存在。" }); }
    if (pending.status !== "editing") { removeUnregisteredUploads(uploaded); return res.status(409).json({ error: "请先点击编辑。" }); }
    if(isVoicePending(db,pending.id)){removeUnregisteredUploads(uploaded);return res.status(409).json({error:"请通过新消息或语音补充要求。"});}
    const capacityRejection = rejectUploadsOutsideCapacity(res, session.user_id, uploaded);
    if (capacityRejection) return capacityRejection;
    const text = typeof req.body?.message === "string" ? req.body.message.replace(/\r\n?/g, "\n") : "";
    if (pending.voice_editor && text.length > 100_000) {
      removeUnregisteredUploads(uploaded);
      return res.status(400).json({ error: "请精简已编辑的文字后再试。" });
    }
    const prompt = pending.voice_editor ? text : text.trim().slice(0, 100_000);
    const quoteExcerpt = submittedQuoteExcerpt(req.body?.quoteExcerpt);
    const voiceTranscriptionIds = submittedVoiceTranscriptionIds(req.body?.voiceTranscriptionIds);
    if (voiceTranscriptionIds.length > 0 && !db.canSubmitVoiceTranscriptions(voiceTranscriptionIds, session.user_id, conversation)) {
      removeUnregisteredUploads(uploaded);
      return res.status(400).json({ error: "语音转写记录无效或已经发送。" });
    }
    let removedFileIds: string[] = [];
    try {
      const raw = typeof req.body?.removedFileIds === "string" ? JSON.parse(req.body.removedFileIds) : [];
      if (Array.isArray(raw)) removedFileIds = raw.filter((id): id is string => typeof id === "string");
    } catch { removeUnregisteredUploads(uploaded); return res.status(400).json({ error: "待移除文件列表无效。" }); }
    const removed = pending.files.filter((file) => removedFileIds.includes(file.id));
    const retainedCount = pending.files.length - removed.length;
    if (retainedCount + uploaded.length > 12) {
      removeUnregisteredUploads(uploaded);
      return res.status(400).json({ error: "单条任务最多包含 12 个附件。" });
    }
    if (!pending.voice_editor && !prompt && !quoteExcerpt && retainedCount === 0 && uploaded.length === 0) {
      removeUnregisteredUploads(uploaded);
      return res.status(400).json({ error: "请至少保留一个文件，或者输入具体操作。" });
    }
    const selection = conversationAgentSelection(conversation);
    const rows = pendingUploadRows(conversation.id, pending.id, uploaded);
    let updated: PendingPromptWithFiles | undefined;
    try {
      updated = db.updatePendingPromptWithFiles({
        id: pending.id, expectedUpdatedAt: typeof req.body.expectedUpdatedAt === "string" ? req.body.expectedUpdatedAt : pending.updated_at, content: prompt || quoteExcerpt ? prompt : "", quoteExcerpt,
        selection, nextStatus: "queued", newFiles: rows,
        accepted: () => attachVoiceTranscriptions(voiceTranscriptionIds, session, conversation.id, { pendingPromptId: pending.id }),
        removeFileIds: removed.map((file) => file.id),
        userId: session.user_id, maximumStoredBytes: maximumStoredBytesForUser(session.user_id),
      });
    } catch (error) { removeUnregisteredUploads(uploaded); throw error; }
    if (!updated) { removeUnregisteredUploads(uploaded); return res.status(409).json({ error: "待发送队列已经变化，请刷新后重试。" }); }
    const workspace = ensureTenantWorkspace(config.tenantRoot, session.user_id, conversation.id);
    for (const file of removed) {
      try { fs.rmSync(resolveInside(workspace, file.relative_path), { force: true }); } catch {}
    }
    if (config.queueAutoStart) await pumpQueue();
    return res.json({ pendingPrompt: db.getPendingPrompt(pending.id) ?? null, activeJob: currentPublicJob(conversation.id), queued: true, ...maintenanceQueueMetadata() });
  });

  api.delete("/conversations/:id/pending-prompts/:promptId", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) return res.status(409).json({ code: "COLD_STORAGE_RESTORE_REQUIRED", state: conversation.cold_storage_state, error: "历史正在恢复，请恢复完成后再删除待发送任务。" });
    db.touchConversationActivity(conversation.id);
    const pending = db.getPendingPromptForUser(String(req.params.promptId), session.user_id);
    if (!pending || pending.conversation_id !== conversation.id) return res.status(404).json({ error: "待发送任务不存在。" });
    if (req.body?.expectedUpdatedAt !== undefined && req.body.expectedUpdatedAt !== pending.updated_at) {
      return res.status(409).json({ error: "任务已在其他页面更新，请核对最新内容后再操作。" });
    }
    if (pending.steer_state === "sending" || pending.voiceSubmission?.steer_state === "sending") return res.status(409).json({ error: "正在自动发送，请等待结果后再操作。" });
    removePendingPromptFiles(pending, session.user_id);
    db.deletePendingPrompt(pending.id);
    if (pending.steer_state || pending.voiceSubmission?.slot_at) scheduleBackground("voice_after_delete", () => voiceSubmissions.pump());
    if (config.queueAutoStart) await pumpQueue();
    return res.status(204).end();
  });

  async function deliverPendingPrompt(pending: PendingPromptWithFiles) {
    if (pending.files.some(file => file.conversation_id !== pending.conversation_id || file.pending_prompt_id !== pending.id || file.message_id))
      throw new Error("附件归属已经变化，请核对待发送内容。");
    const voice = pending.voiceSubmission;
    const targetId = pending.target_job_id ?? voice?.target_job_id;
    const running = targetId ? db.getJob(targetId) : undefined;
    if (!running || running.conversation_id !== pending.conversation_id || !["queued","running"].includes(running.status)
        || !db.workflows.ownsJob(pending.conversation_id, running.id)) throw new ExpiredSteerTarget();
    if (running.status === "queued") throw new Error(steerNotReady);
    const unavailable = liveSteeringUnavailableReason(activeJobSelection(db.sqlite, running), pending);
    if (unavailable) throw new Error(unavailable);
    const turnId = await runner.steer(running.id, agentPrompt(pending.content, pending.quote_excerpt), pending.files);
    const message = db.materializeSteeredPrompt(pending.id, newId(), {jobId:running.id,turnId});
    if (!message) throw new Error("引导已送达，但本地记录队列发生变化，请刷新确认。");
    publishConversationChanged(db.getConversation(pending.conversation_id)!);
    publishQueuePositions();
    return { ok: true, mode: "steer", turnId, message: message.is_internal ? {id:message.id} : message };
  }

  api.post('/conversations/:id/final-choice', (req, res) => {
    const conversation = db.getConversationForUser(String(req.params.id), (res.locals.session as SessionRow).user_id);
    if (!conversation) return res.status(404).json({ error: '会话不存在。' });
    if (deletingConversations.has(conversation.id) || conversation.archived_at ||
      (!config.storageLifecycleEnabled && conversation.cold_storage_state !== 'local'))
      return res.status(409).json({ error: '当前会话不可发送。' });
    try {
      const result = sendFinalChoice(db, conversation, conversationAgentSelection(conversation), req.body ?? {});
      if (result.created) {
        db.touchConversationActivity(conversation.id);
        publishConversationChanged(db.getConversation(conversation.id)!);
        publishQueuePositions();
        if (config.queueAutoStart) scheduleQueuePump();
      }
      return res.status(result.created ? 202 : 200).json({ message: result.message });
    } catch (error) {
      if (error instanceof FinalChoiceExpired) return res.status(409).json({ error: '这道问题已失效，请查看当前回复。' });
      throw error;
    }
  });

  const choiceReplies = new ConversationChoiceReplies(db, (jobId, text) => runner.steer(jobId, text, []), id => publishConversationChanged(db.getConversation(id)!));
  api.get('/jobs/:id/choice-session', (req, res) => {
    res.setHeader('Cache-Control','private, no-store');
    try { return res.json(choiceReplies.session((res.locals.session as SessionRow).user_id, String(req.params.id))); }
    catch (error) { return res.status(409).json({error:error instanceof Error ? error.message : '选项不可用。'}); }
  });
  api.post('/jobs/:id/choice', async (req, res) => {
    try { return res.json({message:await choiceReplies.reply((res.locals.session as SessionRow).user_id, String(req.params.id), req.body ?? {})}); }
    catch (error) { return res.status(409).json({error:error instanceof Error ? error.message : '发送结果未确认，请核对当前任务；不会自动重发。'}); }
  });

  api.post("/conversations/:id/pending-prompts/:promptId/steer", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation) return res.status(404).json({ error: "会话不存在。" });
    if (deletingConversations.has(conversation.id) || conversation.archived_at)
      return res.status(409).json({ error: "当前会话不可发送。" });
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) return res.status(409).json({ code: "COLD_STORAGE_RESTORE_REQUIRED", state: conversation.cold_storage_state, error: "历史正在恢复，请恢复完成后再引导任务。" });
    db.touchConversationActivity(conversation.id);
    const pendingId = String(req.params.promptId);
    // Explicit null meant standalone insertion on older clients. It is
    // incompatible even if a different client has already sent a guide.
    const incompatibleReceipt = (messageId: string) => req.body?.targetJobId === null
      || (req.body?.action && req.body.action !== "steer")
      || ((req.body?.targetJobId || req.body?.targetPendingId) && !matchesSteerReceipt(db, messageId, conversation.id, req.body));
    const originalOnly = () => res.status(409).json({ error: "这条内容已按原操作送达，请核对记录。未再次发送。" });
    try {
      // Historical Gemini receipts used a separate, generated message ID.
      const receipt = geminiSteerReceipt(db, pendingId, conversation.id);
      if (receipt) return incompatibleReceipt(receipt.message.id) ? originalOnly() : res.json(receipt);
    } catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "Gemini 引导状态未确认。" }); }
    const pending = db.getPendingPromptForUser(pendingId, session.user_id);
    if (!pending) {
      const message = db.getMessage(pendingId);
      if (message?.conversation_id === conversation.id && (message.voice_delivery === "steer" ||
          matchesSteerReceipt(db, message.id, conversation.id, {}))) {
        if (incompatibleReceipt(message.id)) return originalOnly();
        const delivery = db.sqlite.prepare("SELECT turn_id FROM remote_steered_inputs WHERE message_id=?").get(message.id);
        return res.json({ ok: true, mode: "steer", turnId: delivery?.turn_id,
          message: delivery && !message.is_internal ? message : { id: message.id } });
      }
    }
    if (!pending || pending.conversation_id !== conversation.id) return res.status(404).json({ error: "待发送任务不存在。" });
    if (!pendingOwnerMatches(db,conversation.id,pending.id))
      return res.status(409).json({ error: "该消息的历史任务归属已变化，记录已保留，请核对原会话。" });
    if (isVoicePending(db,pending.id) || db.sqlite.prepare(`SELECT 1 FROM wake_plans WHERE pending_prompt_id=?
        UNION ALL SELECT 1 FROM recurring_runs WHERE pending_prompt_id=? LIMIT 1`).get(pending.id,pending.id))
      return res.status(409).json({ error: "该消息已有专用投递安排，请通过本会话补充要求。" });
    const { action, targetJobId: targetId, targetPendingId, targetSlotAt, expectedSteerVersion } = req.body ?? {};
    const idField = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 128;
    if ((expectedSteerVersion !== undefined && (!Number.isSafeInteger(expectedSteerVersion) || expectedSteerVersion < 0))
        || (action !== undefined && action !== "insert" && action !== "steer")
        || (targetId != null && !idField(targetId)) || (targetPendingId !== undefined && !idField(targetPendingId))
        || (targetSlotAt !== undefined && (!targetPendingId || !idField(targetSlotAt)))
        || (targetId && targetPendingId))
      return res.status(400).json({ error: "引导目标无效，请刷新后重新选择。" });
    const alreadyAccepted = pending.steer_state === "requested" || pending.steer_state === "sending" || db.pendingVoiceActionBusy(pending.id);
    if (alreadyAccepted) {
      const previous = pending.voiceSubmission?.steer_action ?? "steer";
      const originalId = pending.target_job_id ?? pending.voiceSubmission?.target_job_id;
      if (targetId === null || (action && (action !== "steer" || action !== previous)) || (targetId && targetId !== originalId) ||
          (targetPendingId && targetPendingId !== pending.target_pending_id) ||
          (targetSlotAt && targetSlotAt !== pending.target_slot_at))
        return res.status(409).json({ error: "这条内容已预约其他操作，请先核对原目标。" });
      scheduleBackground("voice_deferred_steer", () => voiceSubmissions.pump());
      return res.status(202).json({ ok: true, mode: "deferred", pendingPrompt: publicVoicePending(db,pending) });
    }
    // Recognition and queue reordering can change updated_at. Only a fresh
    // action, retry or user edit invalidates this optimistic delivery version.
    const failed = pending.steer_state === "failed" || pending.voiceSubmission?.steer_state === "failed";
    const priorTarget = pending.target_job_id ?? pending.voiceSubmission?.target_job_id;
    const changedRetry = failed && !pending.steer_expired && (pending.target_pending_id
      ? pending.target_pending_id !== targetPendingId || pending.target_slot_at !== targetSlotAt
      : !priorTarget || priorTarget !== targetId);
    if ((expectedSteerVersion !== undefined && expectedSteerVersion !== pending.steer_version)
        || (failed && expectedSteerVersion === undefined) || changedRetry)
      return res.status(409).json({ error: "这条消息已有操作记录，未重复发送。请核对结果后再决定是否重试。" });
    if (pending.voice_editor || (pending.status === "editing" && !pending.steer_state &&
        (!pending.voiceSubmission || pending.voiceSubmission.state === "completed")))
      return res.status(409).json({ error: "请先完成编辑。" });
    const active = db.listActiveJobsForConversation(conversation.id);
    const running = active.find(job => job.status === "running");
    const legacy = action === undefined && targetId === undefined && !targetPendingId;
    const specified = targetId ? db.getJobForUser(targetId, session.user_id) : undefined;
    const auto = !targetPendingId && targetId === undefined && (legacy || action === "steer");
    let target = auto ? running ?? active[0] : specified?.conversation_id === conversation.id ? specified : undefined;
    let destination = targetPendingId && targetPendingId !== pending.id
      ? pendingSteerDestination(db, session.user_id, conversation.id, targetPendingId, targetSlotAt) : undefined;
    if (auto && !target) {
      const prior = db.listPendingPrompts(conversation.id).filter(candidate => candidate.position < pending.position);
      prior.sort((a,b) => {
        const first = a.voiceSubmission?.slot_at, second = b.voiceSubmission?.slot_at;
        if (first && second && first !== second) return first < second ? -1 : 1;
        return Number(!!second) - Number(!!first) || a.position - b.position;
      });
      for (const candidate of prior) {
        destination = pendingSteerDestination(db, session.user_id, conversation.id, candidate.id);
        if (destination) break;
      }
      // Only the current client explicitly asking to continue may select a
      // previous round in an idle conversation. Historical null/empty posts
      // must not accidentally interrupt a timer or start another operation.
      if (!destination && !legacy && !db.getActiveWakePlan(conversation.id)) target = db.getLatestJobForConversation(conversation.id);
    }
    if (destination) target = destination.job;
    const previousGuide = pending.steer_state === "failed" || !!pending.voiceSubmission?.steer_action;
    const selection = target?.status === "running" ? activeJobSelection(db.sqlite, target) : destination?.selection ?? target;
    const unavailable = selection && liveSteeringUnavailableReason(selection, pending);
    const reverse = destination && !pending.steer_expired && (
      (pending.voiceSubmission?.slot_at && pending.voiceSubmission.slot_at <= destination.anchor.slotAt)
      || ("position" in destination.selection && destination.selection.position >= pending.position));
    const invalid = action === "insert" || targetId === null || reverse || !selection
      || (target && !db.workflows.ownsJob(conversation.id, target.id));
    if (invalid || unavailable) {
      // A rejection must also prevent ordinary dispatch from consuming this
      // input while its owner reviews it. No fallback destination is guessed.
      if (!previousGuide) {
        try { voiceSubmissions.requestSteer(session.user_id, pending.id, "steer", null, undefined, true); }
        catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "请先核对待发送内容。" }); }
      }
      return res.status(409).json({ code: unavailable ? "LIVE_STEERING_UNAVAILABLE" : "STEER_TARGET_CHANGED",
        error: unavailable ? "当前执行的模型不匹配，内容已保留，请核对后继续。"
          : "尚无法确认原会话的引导目标，消息和附件已保留，请核对后继续。" });
    }
    // Legacy pages expect synchronous receipts and a temporary editor
    // lock. Use the same durable queue as every other guide. An ordinary
    // editing row would disappear from the workflow's completion check.
    const legacyLock = legacy && !pending.voiceSubmission && running
      && ["antigravity","claude"].includes(engineForModel(running.agent_model));
    try {
      const pendingPrompt = voiceSubmissions.requestSteer(session.user_id, pending.id, "steer",
        target?.id ?? null, destination?.anchor);
      if (legacy && running && (!pending.voiceSubmission || pending.voiceSubmission.state === "completed")) {
        if (legacyLock) legacySteersInFlight.add(pending.id);
        try {
          const delivered = await voiceSubmissions.dispatchRequested(pending.voiceSubmission?.id ?? pending.id);
          if (delivered) return res.json(delivered);
        } catch (error) {
          if (legacyLock) return res.status(409).json({ error: "引导送达未确认，内容和附件已保留为草稿，不会自动重发。请先核对当前任务。" });
          throw error;
        } finally {
          if (legacyLock) legacySteersInFlight.delete(pending.id);
          scheduleBackground("voice_deferred_steer", () => voiceSubmissions.pump());
        }
      } else {
        scheduleBackground("voice_deferred_steer", () => voiceSubmissions.pump());
      }
      return res.status(202).json({ ok: true, mode: "deferred", pendingPrompt: publicVoicePending(db,pendingPrompt) });
    } catch (error) { return res.status(409).json({ error: error instanceof Error ? error.message : "预约引导失败。" }); }
  });

  api.get('/jobs/:id/history',async(req,res)=>{
    const session=res.locals.session as SessionRow,job=db.getJobForUser(String(req.params.id),session.user_id);
    if(!job)return res.status(404).json({error:'任务不存在。'});
    if(!config.storageLifecycleEnabled)return res.status(409).json({error:'尚未启用历史分段读取。'});
    try{
      const result=await runner.readStorageEvents(session.user_id,{jobId:job.id,afterSeq:req.query.afterSeq===undefined?undefined:Number(req.query.afterSeq),
        limit:req.query.limit===undefined?undefined:Number(req.query.limit),batchId:typeof req.query.batchId==='string'?req.query.batchId:undefined,
        offsetBytes:req.query.offsetBytes===undefined?undefined:Number(req.query.offsetBytes)});
      res.setHeader('Cache-Control','private, no-store');return res.status(result.state==='cold'?202:result.state==='expired'?410:200).json(result);
    }catch(error){return res.status(409).json({error:error instanceof Error?error.message:'历史分段读取暂不可用。'});}
  });

  api.get("/jobs/:id/events", (req, res) => {
    const session = res.locals.session as SessionRow;
    const job = db.getJobForUser(String(req.params.id), session.user_id);
    if (!job) return res.status(404).json({ error: "任务不存在。" });
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("Content-Encoding", "identity");
    res.flushHeaders();
    const after = Number(req.get("last-event-id") ?? req.query.after ?? 0) || 0;
    let lastSent = after;
    res.write("retry: 2000\n\n");
    const replayFrom = (cursor: number) => {
      for (const event of db.listEvents(job.id, cursor)) {
        writeSse(res, event.seq, event.event_type, { created_at: event.created_at, ...JSON.parse(event.payload) });
        lastSent = event.seq;
      }
    };
    replayFrom(after);
    const replayComplete = () => res.write(`data: ${JSON.stringify({ type: "replay_complete", lastEventId: lastSent })}\n\n`);
    const terminalStatuses = ["completed", "failed", "cancelled", "interrupted", "delivering"];
    if (terminalStatuses.includes(db.getJob(job.id)?.status ?? "interrupted")) {
      replayFrom(lastSent);
      replayComplete();
      return res.end();
    }
    const set = subscribers.get(job.id) ?? new Set<Response>();
    set.add(res);
    subscribers.set(job.id, set);
    // Subscribe before the second replay. Node and SQLite execute this block
    // synchronously, so no persisted event can fall between snapshot replay and
    // live delivery without being covered by one of the two paths.
    replayFrom(lastSent);
    replayComplete();
    const checkedJob = db.getJob(job.id);
    if (!checkedJob || terminalStatuses.includes(checkedJob.status)) {
      replayFrom(lastSent);
      set.delete(res);
      if (set.size === 0) subscribers.delete(job.id);
      return res.end();
    }
    const heartbeat = setInterval(() => res.write(": keepalive\n\n"), 20_000);
    req.on("close", () => {
      clearInterval(heartbeat);
      set.delete(res);
      if (set.size === 0) subscribers.delete(job.id);
    });
  });

  api.post("/jobs/:id/result/:action", (req, res) => {
    const job = db.getJobForUser(String(req.params.id), (res.locals.session as SessionRow).user_id);
    if (!job) return res.status(404).json({ error: "任务不存在。" });
    if (req.params.action !== "retry" && req.params.action !== "stop") return res.sendStatus(404);
    if (job.status === "completed") return res.json({ ok: true, status: job.status });
    const accepted = req.params.action === "retry" ? remoteWorkers.results.retry(job.id, req.body?.generation)
      : remoteWorkers.results.stop(job.id, "cancelled", req.body?.generation);
    if (!accepted) return res.status(409).json({ error: "当前交付状态已变化，请检查原任务的回传提示。" });
    return res.json({ ok: true, status: db.getJob(job.id)?.status });
  });

  api.post("/jobs/:id/cancel", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const job = db.getJobForUser(String(req.params.id), session.user_id);
    if (!job) return res.status(404).json({ error: "任务不存在。" });
    if (job.status === "queued" && db.cancelQueuedJob(job.id)) {
      recordUserCancelledJob(job);
      publish(job.id, "done", { status: "cancelled", message: "任务已停止" });
      publishQueuePositions();
      if (config.queueAutoStart) scheduleQueuePump();
      return res.json({ ok: true });
    }
    if (job.status !== "running" || !runner.cancel(job.id)) return res.status(409).json({ error: "任务已经结束。" });
    const deadline = Date.now() + 15_000;
    while (db.getJob(job.id)?.status === "running") {
      if (Date.now() >= deadline) return res.status(503).json({ error: "任务未能在限定时间内停止，请稍后重试。" });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    recordUserCancelledJob(job);
    return res.json({ ok: true });
  });

  api.post("/conversations/:id/messages/:messageId/remote-file", async (req, res) => {
    const session = res.locals.session as SessionRow;
    if (!isHostRootUser(session.user_id)) return res.status(403).json({ error: "当前账号不能获取远程机器文件。" });
    const conversation = db.getConversationForUser(String(req.params.id), session.user_id);
    if (!conversation || !conversation.project_id) return res.status(404).json({ error: "任务不存在。" });
    if ((!config.storageLifecycleEnabled && conversation.cold_storage_state !== "local")) return res.status(409).json({ code: "COLD_STORAGE_RESTORE_REQUIRED", state: conversation.cold_storage_state, error: "历史正在恢复，请恢复完成后再获取文件。" });
    db.touchConversationActivity(conversation.id);
    const message = db.getMessage(String(req.params.messageId));
    if (!message || message.conversation_id !== conversation.id || message.role !== "assistant") {
      return res.status(404).json({ error: "消息不存在。" });
    }
    const project = db.getProjectForUser(conversation.project_id, session.user_id);
    if (!project || !workerIdFromExecutor(project.executor_id)) return res.status(400).json({ error: "该任务不属于远程机器项目。" });
    const delivery = remoteWorkers.results.view(message.id);
    if (delivery && !["expired", "cancelled"].includes(delivery.state)) return res.status(409).json({ error: "该条回复正在回传，请使用原任务的回传操作。" });
    const sourcePath = normalizeRemoteSourcePath(req.body?.path);
    if (!sourcePath) return res.status(400).json({ error: "远程文件路径无效。" });
    if (sourcePath.endsWith(PRESENTATION_SUFFIX)) return res.status(400).json({ error: "展示声明是协议文件，请获取对应 HTML 成品。" });
    try {
      const result = await remoteFileDelivery.fetch({ conversationId: conversation.id, messageId: message.id,
        userId: session.user_id, sourcePath, executorId: project.executor_id, projectRoot: project.root_path,
        maximumStoredBytes: maximumStoredBytesForUser(session.user_id) });
      return res.status(result.alreadyFetched ? 200 : 201).json(result);
    } catch (error) {
      return res.status(409).json({ error: error instanceof Error ? error.message : "远程文件获取失败。" });
    }
  });

  function shareMetadata(file: FileRow, req: Request) {
    return { file: { id: file.id, original_name: file.original_name, mime_type: file.mime_type, size: file.size, kind: file.kind, presentation_mode: file.presentation_mode ?? "reader", previous_file_id: file.previous_file_id },
      share: publicShareState(req, file.id), conversationId: file.conversation_id,
      storageState: config.storageLifecycleEnabled?(fs.existsSync(resolveExistingFilePath(file,db.getConversation(file.conversation_id)!.user_id))?'local':'cold'):
        db.getConversationStorage(file.conversation_id)?.state ?? "local" };
  }
  api.get('/files/:id/storage-progress',(req,res)=>{
    const user=(res.locals.session as SessionRow).user_id,file=db.getFileForUser(String(req.params.id),user);
    if(!file)return res.status(404).json({error:'文件不存在。'});
    res.setHeader('Cache-Control','private, no-store');return res.json(fileRestoreProgress(file,user));
  });
  api.get("/files/:id/share", (req, res) => {
    const file = db.getFileForUser(String(req.params.id), (res.locals.session as SessionRow).user_id);
    if (!file) return res.status(404).json({ error: "文件不存在。" });
    res.setHeader("Cache-Control", "private, no-store");
    return res.json(shareMetadata(file, req));
  });
  api.post("/files/:id/restore", (req, res) => {
    const session = res.locals.session as SessionRow;
    const file = db.getFileForUser(String(req.params.id), session.user_id);
    if (!file) return res.status(404).json({ error: "文件不存在。" });
    try {
      const state = storageAccess?storageAccess.ensure(file,session.user_id):activateConversation(db.getConversationForUser(file.conversation_id, session.user_id)!).state;
      if(state==='error')return storageRequestError(res,new Error('storage_restore_failed'));
      return res.status(state === "restoring" ? 202 : 200).json({ ...shareMetadata(file, req), restoring: state === "restoring" });
    } catch (error) { return readerRequestError(res, error); }
  });
  api.get("/files/:id/web-session", (req, res) => {
    const session = res.locals.session as SessionRow;
    const file = db.getFileForUser(String(req.params.id), session.user_id);
    if (!file || file.presentation_mode !== "web") return res.status(404).json({ error: "不是已登记的交互网页。" });
    res.setHeader("Cache-Control", "private, no-store");
    try {
      if (reader.ensureOriginalFileAvailable(file, session.user_id) === "restoring") return res.status(202).json({ restoring: true });
      verifiedWebBody(file, resolveFilePath(file, session.user_id));
      const ticket = webTickets.issue(file, null, session.token_hash);
      return res.json({ title: JSON.parse(file.presentation_manifest!).title, ticket, src: `${config.basePath}/api/web-runtime/${ticket}` });
    } catch (error) { return readerRequestError(res, error); }
  });
  api.post("/files/:id/presentation-version", (req, res) => {
    const session = res.locals.session as SessionRow;
    const original = db.getFileForUser(String(req.params.id), session.user_id);
    if (!original) return res.status(404).json({ error: "文件不存在。" });
    const mode = req.body?.presentation_mode;
    if (!["reader", "web"].includes(mode) || publicShareDocumentKind(original) !== "html") return res.status(400).json({ error: "请选择 HTML 的阅读文档或交互网页类型。" });
    const storage = db.getConversationStorage(original.conversation_id);
    if (storage && storage.state !== "local") return res.status(409).json({ error: "请先恢复来源会话，再重新交付。" });
    if (original.size > PUBLIC_FILE_READER_MAX_BYTES) return res.status(413).json({ error: "重新交付仅支持 5 MiB 以内的 HTML。" });
    let destination: string | undefined;
    try {
      const sourcePath = resolveFilePath(original, session.user_id);
      const sourceStat = fs.lstatSync(sourcePath);
      if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.size !== original.size) throw new Error("原版本文件不完整。");
      const body = fs.readFileSync(sourcePath);
      if (body.length > PUBLIC_FILE_READER_MAX_BYTES) return res.status(413).json({ error: "重新交付仅支持 5 MiB 以内的 HTML。" });
      const manifest = mode === "web" ? JSON.stringify(validateWebDocument(body, original.original_name, false)) : null;
      const id = newId();
      const file: FileRow = { ...original, id, kind: "output", relative_path: path.posix.join("deliverables", id, original.original_name),
        pending_prompt_id: null, composer_draft_id: null, mime_type: mode === "web" ? "text/html" : original.mime_type,
        presentation_mode: mode, presentation_manifest: manifest, previous_file_id: original.id,
        size: body.length, sha256: crypto.createHash("sha256").update(body).digest("hex"), created_at: new Date().toISOString() };
      destination = resolveFilePath(file, session.user_id);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, body, { flag: "wx", mode: 0o600 });
      db.addFiles([file], session.user_id, maximumStoredBytesForUser(session.user_id));
      return res.status(201).json({ ...shareMetadata(file, req), file });
    } catch (error) {
      if (destination) fs.rmSync(path.dirname(destination), { recursive: true, force: true });
      return res.status(422).json({ error: error instanceof Error ? error.message : "重新交付失败。" });
    }
  });

  api.get("/files/:id/preview/content", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const file = db.getFileForUser(String(req.params.id), session.user_id);
    if (!file) return res.status(404).json({ error: "文件不存在。" });
    if (file.presentation_mode === "web" || !publicShareDocumentKind(file)) return res.status(415).json({ error: "该文件不支持正文预览。" });
    try {
      const absolute = resolveExistingFilePath(file, session.user_id);
      if (!fs.existsSync(absolute) && reader.ensureOriginalFileAvailable(file, session.user_id) === "restoring") {
        return readerRequestError(res, new ReaderUnavailableError());
      }
      const content = await readerTextResources.content(absolute, (revision, index) =>
        `${config.basePath}/api/files/${encodeURIComponent(file.id)}/preview/images/${revision}/${index}`);
      res.setHeader("Cache-Control", "private, no-store");
      return res.json({ content });
    } catch { return res.status(422).json({ error: "正文暂时无法读取，请稍后重新打开。" }); }
  });

  api.get("/files/:id/preview/images/:revision/:index", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const file = db.getFileForUser(String(req.params.id), session.user_id);
    if (!file || file.presentation_mode === "web" || !publicShareDocumentKind(file)) return res.status(404).end();
    if (!/^\d+$/.test(String(req.params.index)) || !/^[a-f0-9]{24}$/.test(String(req.params.revision))) return res.status(404).end();
    try {
      const image = await readerTextResources.image(resolveExistingFilePath(file, session.user_id), String(req.params.revision), Number(req.params.index));
      if (!image) return res.status(404).end();
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
      return res.type(image.mime).send(image.body);
    } catch { return res.status(404).end(); }
  });

  api.get("/files/:id/preview", (req, res) => {
    const session = res.locals.session as SessionRow;
    const file = db.getFileForUser(String(req.params.id), session.user_id);
    if (!file) return res.status(404).json({ error: "文件不存在。" });
    db.touchConversationActivity(file.conversation_id);
    res.setHeader("Cache-Control", "private, no-store");
    const conversation = db.getConversationForUser(file.conversation_id, session.user_id);
    if (!conversation) return res.status(404).json({ error: "所属会话不存在。" });
    return res.json({
      file: {
        id: file.id,
        original_name: file.original_name,
        relative_path: file.relative_path,
        source_path: file.source_path,
        presentation_mode: file.presentation_mode ?? "reader",
        mime_type: file.mime_type,
        size: file.size,
        kind: file.kind,
      },
      share: publicShareState(req, file.id),
      conversation: {
        id: conversation.id,
        title: conversation.title,
        status: conversation.status,
        external_status: conversation.external_status,
        has_unread_result: conversation.has_unread_result,
        has_pending_work: conversation.has_pending_work,
      },
    });
  });

  api.get("/public-shares", (req, res) => {
    const session = res.locals.session as SessionRow;
    const shares = db.listPublicFileShares(session.user_id).flatMap((share) => {
      const documentKind = publicShareDocumentKind({ original_name: share.current_file_name, mime_type: share.mime_type });
      if (!documentKind) return [];
      return [{
        id: share.id,
        fileId: share.file_id,
        fileName: share.current_file_name || share.file_name_snapshot,
        documentKind,
        mimeType: share.mime_type,
        size: share.size,
        conversationId: share.conversation_id,
        conversationTitle: share.conversation_title,
        enabled: Boolean(share.enabled),
        presentationMode: share.presentation_mode,
        storageState: share.storage_state,
        enabledAt: share.enabled_at,
        expiresAt: share.expires_at,
        publicUrl: publicPreviewUrl(req, share.file_id),
      }];
    });
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ shares });
  });

  api.post("/files/:id/share", (req, res) => {
    const session = res.locals.session as SessionRow;
    const file = db.getFileForUser(String(req.params.id), session.user_id);
    if (!file) return res.status(404).json({ error: "文件不存在。" });
    const kind = publicShareDocumentKind(file);
    if (file.kind !== "output" || !kind || !isPersistedDeliverablePath(file.relative_path)) {
      return res.status(400).json({ error: "只有已完成的 Markdown 或 HTML 成品可以公开分享。" });
    }
    if (file.size > PUBLIC_FILE_READER_MAX_BYTES) return res.status(413).json({ error: "超过 5 MiB 的文件不能在线公开分享。" });
    const storage = db.getConversationStorage(file.conversation_id);
    if (storage && !["local", "cold"].includes(storage.state)) return res.status(409).json({ error: new PublicShareStorageBusyError().message });
    let absolute: string;
    try { absolute = resolveFilePath(file, session.user_id); }
    catch { return res.status(404).json({ error: "文件不存在。" }); }
    let content: string;
    try {
      const stat = fs.statSync(absolute);
      if (!stat.isFile() || stat.size !== file.size) return res.status(404).json({ error: "文件不存在。" });
      content = fs.readFileSync(absolute, "utf8").replace(/^\uFEFF/, "");
    } catch { return res.status(409).json({ error: "文件已冷存储，请先恢复完整版本，再开启分享。", code: "RESTORE_REQUIRED" }); }
    try {
      const siblings = file.message_id ? db.listFilesForMessage(file.message_id) : [];
      if (file.presentation_mode === "web") verifiedWebBody(file, absolute);
      const assets = file.presentation_mode === "web" ? [] : resolvePublicShareAssets(kind, content, siblings);
      for (const reference of assets) {
        const asset = db.getFileForUser(reference.assetFileId, session.user_id);
        if (!asset || asset.message_id !== file.message_id || asset.kind !== "output" || !isPublicShareImage(asset)
          || !isPersistedDeliverablePath(asset.relative_path)) {
          throw new PublicShareAssetError(`图片“${reference.sourceRef}”不是同次交付的安全成品图片。`);
        }
        const assetPath = resolveFilePath(asset, session.user_id);
        const stat = fs.statSync(assetPath);
        if (!stat.isFile() || stat.size !== asset.size) throw new PublicShareAssetError(`图片“${reference.sourceRef}”已经不存在。`);
      }
      db.enablePublicFileShare({ id: newId(), file, userId: session.user_id, assets });
      return res.json({ share: publicShareState(req, file.id) });
    } catch (error) {
      if (error instanceof PublicShareStorageBusyError) return res.status(409).json({ error: error.message });
      if (error instanceof PublicShareAssetError) return res.status(422).json({ error: error.message });
      return res.status(500).json({ error: "公开分享创建失败。" });
    }
  });

  api.delete("/files/:id/share", (req, res) => {
    const session = res.locals.session as SessionRow;
    const file = db.getFileForUser(String(req.params.id), session.user_id);
    if (!file) return res.status(404).json({ error: "文件不存在。" });
    db.disablePublicFileShare(file.id, session.user_id);
    return res.json({ share: publicShareState(req, file.id) });
  });

  api.get("/files/:id/thumbnail", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const file = db.getFileForUser(String(req.params.id), session.user_id);
    if (!file) return res.status(404).json({ error: "文件不存在。" });
    db.touchConversationActivity(file.conversation_id);
    if (!file.mime_type.startsWith("image/")) return res.status(415).json({ error: "该文件不是图片。" });
    let absolute: string;
    try { absolute = resolveFilePath(file, session.user_id); }
    catch { return res.status(400).json({ error: "文件路径无效。" }); }
    let stat: ReturnType<typeof fs.statSync>;
    try { stat = fs.statSync(absolute); }
    catch { return res.status(404).json({ error: "文件已不存在。" }); }
    if (!stat.isFile()) return res.status(404).json({ error: "文件已不存在。" });
    try {
      const thumbnail = await imageThumbnails.render(file.id, absolute, `${stat.size}:${stat.mtimeMs}`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Type", "image/webp");
      res.setHeader("Content-Length", String(thumbnail.length));
      return res.end(thumbnail);
    } catch {
      return res.status(422).json({ error: "无法生成该图片的缩略图。" });
    }
  });

  api.get("/files/:id", async (req, res) => {
    const session = res.locals.session as SessionRow;
    const file = db.getFileForUser(String(req.params.id), session.user_id);
    if (!file) return res.status(404).json({ error: "文件不存在。" });
    try{await storageAccess?.read(file,session.user_id);}catch(error){return storageRequestError(res,error);}
    db.touchConversationActivity(file.conversation_id);
    let absolute: string;
    try { absolute = resolveFilePath(file, session.user_id); }
    catch { return res.status(400).json({ error: "文件路径无效。" }); }
    if (!fs.existsSync(absolute)) return res.status(404).json({ error: "文件已不存在。" });
    const inline = req.query.download !== "1" && (/^image\//.test(file.mime_type) || file.mime_type === "application/pdf" || /^text\/(plain|markdown|csv)/.test(file.mime_type));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", fileResponseContentType(file.mime_type));
    res.setHeader("Content-Disposition", contentDisposition(inline ? "inline" : "attachment", file.original_name));
    return res.sendFile(path.basename(absolute), { root: path.dirname(absolute) });
  });

  router.use("/api", api);
  const sendIndex: express.RequestHandler = (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.type("html").send(client?.html ?? renderInstanceHtml(fs.readFileSync(path.join(distPath, "index.html"), "utf8"), config.instance));
  };
  if (fs.existsSync(distPath)) {
    router.get(["/", "/index.html"], sendIndex);
    router.use(express.static(distPath, {
      index: false,
      maxAge: "1h",
      setHeaders: (res, filePath) => {
        if (/^pp-dot-(audio|playback)-worklet\.js$/.test(path.basename(filePath))) {
          res.setHeader("Cache-Control", "no-store");
        }
        if (filePath.startsWith(path.join(distPath, "assets") + path.sep)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    }));
  }
  router.use((req, res, next) => {
    if (req.method !== "GET" || !req.accepts("html") || !fs.existsSync(path.join(distPath, "index.html"))) return next();
    return sendIndex(req, res, next);
  });
  if (config.basePath) app.get(config.basePath, (_req, res) => res.redirect(308, `${config.basePath}/`));
  app.use(config.basePath || "/", router);
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if(isSqliteBusy(error)){res.setHeader('Retry-After','2');return res.status(503).json({code:'DATABASE_BUSY',retryable:true,error:'数据库暂时繁忙，请稍后重试。'});}
    const requestId = String(res.locals.requestId ?? crypto.randomUUID());
    const capacityProblem=uploadCapacityProblem(error);
    if(capacityProblem)return res.status(capacityProblem.status).json({code:capacityProblem.code,requestId,error:capacityProblem.message});
    if (error instanceof multer.MulterError) {
      const partial = [
        ...(((req.files as Express.Multer.File[] | undefined) ?? [])),
        ...(req.file ? [req.file] : []),
      ];
      removeUnregisteredUploads(partial);
      return res.status(413).json({ code: "UPLOAD_REJECTED", requestId, error: "上传失败，请检查文件数量和大小。" });
    }
    if (error instanceof StorageQuotaExceededError) {
      return res.status(413).json({ code: error.code, requestId, error: "该账号的文件存储已达到安全上限，请先删除不再需要的文件。" });
    }
    if (isMalformedJsonError(error)) return res.status(400).json({ code: "INVALID_JSON", requestId, error: "请求 JSON 格式无效。" });
    const internalMessage = redactInternalError(error instanceof Error ? error.message : String(error ?? "Unknown error"));
    console.error(JSON.stringify({ level: "error", event: "http_request_failed", requestId, method: req.method, path: req.path, errorName: error instanceof Error ? error.name : "UnknownError", message: internalMessage }));
    return res.status(500).json({ code: "INTERNAL_ERROR", requestId, error: "服务器内部错误。" });
  });

  // External work starts only after every synchronous initialization step has
  // succeeded. A metadata retry cannot launch a second restore/model/tool run.
  for (const storage of db.listConversationStorageByState("restoring")) {
    const conversation = db.getConversation(storage.conversation_id);
    if (conversation) scheduleColdRestore(conversation.id, conversation.user_id);
  }
  const hostRootUser = db.listUsers().find((user) => isHostRootUser(user.id));
  if (hostRootUser) {
    void runner.refreshExecutorRuntime(hostRootUser.id, HOST_EXECUTOR_ID, true)
      .then((runtime) => { db.upsertExecutorRuntime(HOST_EXECUTOR_ID, runtime); remoteWorkers.emit("status", HOST_EXECUTOR_ID); })
      .catch(() => undefined);
  }
  scheduleBackground("startup_gc_and_orphan_sweep", async () => {
      db.prunePublicShareAccessEvents(new Date(Date.now() - 180 * 24 * 60 * 60 * 1_000).toISOString());
      for (const candidate of db.listConversationCleanupCandidates()) {
        if (deletingConversations.has(candidate.id)) continue;
        const conversation = db.beginConversationDeletion(candidate.id, candidate.user_id);
        if (!conversation) continue;
        deletingConversations.add(conversation.id);
        try { await garbageCollectConversation(conversation); }
        catch (error) { db.markConversationCleanupFailed(conversation.id, error instanceof Error ? error.message : "启动清理失败"); }
        finally { deletingConversations.delete(conversation.id); }
      }
      const registeredUploads = new Set<string>();
      for (const file of db.listFiles()) {
        if (file.kind !== "upload" || !file.relative_path.startsWith("uploads/")) continue;
        const conversation = db.getConversation(file.conversation_id);
        if (!conversation) continue;
        try { registeredUploads.add(uploadOwnershipKey(conversation.user_id, conversation.id, path.posix.basename(file.relative_path))); }
        catch { /* Legacy non-UUID names are preserved but never selected by the strict sweeper. */ }
      }
      const swept = await sweepUploadOrphans(config.tenantRoot, registeredUploads);
      if (swept.removed.length || swept.failed.length) console.warn(JSON.stringify({
        event: "upload_orphan_sweep", removed: swept.removed.length, failed: swept.failed.length,
      }));
  });

  if (autoResetEnabled) {
    autoResetTimer = setInterval(() => scheduleBackground("codex_auto_reset", () => autoReset.tick()), AUTO_RESET_INTERVAL_MS);
    autoResetTimer.unref();
    scheduleBackground("codex_auto_reset_startup", () => autoReset.tick());
  }
  wakeSchedulerTimer = config.queueAutoStart ? setInterval(() => void processDueWakePlans(), 1_000) : undefined;
  wakeSchedulerTimer?.unref();
  if (config.queueAutoStart) {
    scheduleBackground("wake_scheduler_startup", processDueWakePlans);
    scheduleBackground("voice_submission_recovery", () => voiceSubmissions.pump());
    scheduleBackground("opportunity_voice_recovery", () => opportunityVoice.pump());
    scheduleQueuePump();
    personalMemory.start();
    if (VOICE_LEXICON_CODEX_MODEL) voiceLexicon.start();
  }
  if (config.queueAutoStart) resumableUploads.start();
  return {
    app, db, runner, dotLive, dotStore, conversationTitles, personalMemory, voiceLexicon, voiceSubmissions, opportunityVoice, config, pumpQueue, remoteWorkers, nodeTransfers, resumableUploads, waitForBackgroundTasks,
    beginShutdown: () => {
      shuttingDown = true;
      autoReset.stop();
      if (autoResetTimer) clearInterval(autoResetTimer);
      coldRestoreScheduler.stop();
      nodeTransfers.close();
      reader.stop();
      personalMemory.stop();
      voiceLexicon.stop();
      voiceSubmissions.stop();
      opportunityVoice.stop();
      resumableUploads.stop();
      if (wakeSchedulerTimer) clearInterval(wakeSchedulerTimer);
      wakeSchedulerTimer = undefined;
      if (memoryQueueWakeTimer) clearTimeout(memoryQueueWakeTimer);
    if (capacityQueueWakeTimer) clearTimeout(capacityQueueWakeTimer);
      capacityQueueWakeTimer = undefined;
      if (maintenanceQueueWakeTimer) clearTimeout(maintenanceQueueWakeTimer);
      maintenanceQueueWakeTimer = undefined;
      if (systemStatusTimer) clearInterval(systemStatusTimer);
      systemStatusTimer = undefined;
      for (const immediate of backgroundImmediates) clearImmediate(immediate);
      backgroundImmediates.clear();
    },
  };
}

function isMalformedJsonError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "type" in error && (error as { type?: unknown }).type === "entity.parse.failed");
}

function redactInternalError(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/([?&](?:token|eventToken|authorization)=)[^&\s]+/gi, "$1[REDACTED]")
    .slice(0, 2_000);
}

export function migrateExistingOutputFiles(config: AppConfig, db: AppDatabase, persist: (operation: () => void) => void = operation => operation()): number {
  let migrated = 0;
  for (const file of db.listFiles()) {
    if (file.kind !== "output" || isPersistedDeliverablePath(file.relative_path)) continue;
    const conversation = db.getConversation(file.conversation_id);
    if (!conversation) continue;
    const workspace = ensureTenantWorkspace(config.tenantRoot, conversation.user_id, file.conversation_id);
    let source: string;
    try { source = resolveInside(workspace, file.relative_path); }
    catch { continue; }
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) continue;
    const storedPath = persistDeliverableSync(config.dataRoot, workspace, file.relative_path, file.id);
    persist(() => db.updateFilePath(file.id, storedPath));
    migrated += 1;
  }
  return migrated;
}

function hashToken(token: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(token).digest("hex");
}

function readSession(req: Request, db: AppDatabase, config: AppConfig): SessionRow | undefined {
  const token = req.cookies?.[COOKIE_NAME];
  if (typeof token !== "string" || !token) return undefined;
  return db.getSession(hashToken(token, config.sessionSecret));
}

function writeSse(res: Response, seq: number, eventType: string, payload: unknown): void {
  res.write(`id: ${seq}\ndata: ${JSON.stringify({ type: eventType, ...(payload && typeof payload === "object" ? payload : { payload }) })}\n\n`);
}

function normalizeRemoteSourcePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let normalized = value.trim().replace(/^<|>$/g, "");
  for (let index = 0; index < 2; index += 1) {
    try {
      const decoded = decodeURIComponent(normalized);
      if (decoded === normalized) break;
      normalized = decoded;
    } catch { break; }
  }
  normalized = normalized
    .replace(/^file:\/\/\/(?=[a-z]:)/i, "")
    .replace(/^file:\/\//i, "")
    .replace(/\\/g, "/");
  if (/^\/[a-z]:\//i.test(normalized)) normalized = normalized.slice(1);
  normalized = normalized.replace(/^\.\//, "").replace(/\/{2,}/g, "/");
  if (!normalized || normalized.length > 4096 || normalized.includes("\0")) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(normalized) && !/^[a-z]:\//i.test(normalized)) return null;
  return normalized;
}

function contentDisposition(disposition: "inline" | "attachment", originalName: string): string {
  const extension = path.extname(originalName).replace(/[^.a-z0-9]/gi, "").slice(0, 16);
  const sourceStem = path.basename(originalName, path.extname(originalName)).normalize("NFKD");
  const asciiStem = sourceStem.replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "_").replace(/[^a-z0-9._ -]/gi, "_").trim().slice(0, 80);
  const fallback = `${asciiStem || "download"}${extension}`;
  const encoded = encodeURIComponent(originalName).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function fileResponseContentType(mimeType: string): string {
  const normalized = mimeType.trim() || "application/octet-stream";
  if (/;\s*charset=/i.test(normalized)) return normalized;
  const baseType = normalized.split(";", 1)[0].trim().toLowerCase();
  if (baseType.startsWith("text/") || baseType === "application/json" || baseType.endsWith("+json") || baseType === "application/xml" || baseType.endsWith("+xml")) {
    return `${normalized}; charset=utf-8`;
  }
  return normalized;
}
