import type {DraftReceipt} from "./draft-submit";
import type { PendingVoiceEdit } from "./conversation/voice-draft-store";
import type { ClaudeAccount, ClaudeAccountsState, ClaudeLogin as ClaudeAccountLogin } from '../server/claude-account-types';
export type { ClaudeAccount, ClaudeAccountsState, ClaudeLogin as ClaudeAccountLogin } from '../server/claude-account-types';
import { instance } from "./instance";
import type { RecurringInput, RecurringTask, RecurringRun, Recurrence, RecurrencePreview } from "./recurring-types";
import type { TranscriptionProvider } from "../server/transcription-config";
import type { VoiceRetryProgress } from "../server/transcription-retry";
export type { TranscriptionProvider, VoiceRetryProgress };
import type { FeatureSelection } from "./feature-selection";
export const BASE_PATH = instance.basePath;

export type MaintenancePhase = "idle" | "preparing" | "active";
export type DeploymentPhase = "idle" | "queued" | "building" | "candidate_ready" | "waiting_for_jobs" | "promoting" | "health_check" | "deployed" | "superseded" | "conflict" | "deferred" | "failed";
export type DeploymentStatus = {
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
  stepHistory?: import("../server/deployment-progress").DeploymentStepStatus[];
  runningJobCount?: number;
  blockers?: import("../server/deployment-progress").DeploymentBlocker[];
};
export type Session = { authenticated: boolean; accountId?: string; username?: string; displayName?: string; csrfToken?: string; chatFontSize?: number; features?: FeatureSelection; projectMode?: boolean; dotEligible?: boolean; maintenance?: boolean; maintenancePhase?: MaintenancePhase };
export type SystemStatus = {
  instanceId: string;
  clientRevision?: string;
  maintenance: boolean;
  maintenancePhase: MaintenancePhase;
  message: string | null;
  maintenanceWait: { runningJobs: number; taskTitle: string | null; lastActivityAt: string | null; stalled: boolean } | null;
  deployment: DeploymentStatus | null;
};
export type CodexAccount = {
  id: string;
  label: string;
  email: string | null;
  accountHint: string;
  active: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  autoResetEnabled?: boolean;
  quotaRemainingPercent?: number | null;
  quotaResetAt?: string | null;
  quotaUpdatedAt?: string | null;
  resetCredits?: import("../remote-worker/src/codex-reset-credits.js").CodexResetCredits | null;
};
export type CodexAccountLogin = {
  id: string;
  status: "starting" | "waiting_for_user" | "succeeded" | "failed" | "cancelled";
  verificationUrl: string | null;
  userCode: string | null;
  error: string | null;
  account: CodexAccount | null;
  createdAt: string;
  expiresAt: string;
};
export type CodexAccountsState = { accounts: CodexAccount[]; activeAccountId: string };
export type GeminiAccount = {
  id: string;
  label: string;
  email: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  active: boolean;
  authenticated: boolean;
};
export type GeminiAccountsState = { accounts: GeminiAccount[]; activeAccountId: string | null; runtimeAvailable: boolean; loginAvailable?: boolean; error?: string };
export type { AntigravityUsage } from "../remote-worker/src/antigravity-usage-types.js";
export type GeminiAccountLogin = {
  id: string;
  label: string;
  status: "starting" | "waiting" | "completed" | "failed" | "cancelled";
  verificationUrl: string | null;
  requiresCode: boolean;
  message: string | null;
  accountId: string | null;
  createdAt: string;
  expiresAt: string;
};
export type Conversation = {
  // Queued work is always visible; explicit completion states apply only with a finite cap.
  workflow_state?: "queued" | "active" | "blocked" | "closing" | "completed" | "aborted" | null;
  is_dot_coordinator?: number;
  id: string; project_id: string | null; title: string; title_source: "default" | "ai" | "manual" | "legacy"; status: "idle" | "running"; external_status: "idle" | "running"; sync_origin: "codex_web" | "codex_app"; remote_updated_at: number; pinned_at: string | null; sidebar_order: number; has_unread_result: number; latest_reply_status?: "success" | "failure" | "pending" | null; latest_reply_message_id?: string | null; unread_anchor_message_id: string | null; has_pending_work: number; active_wake_count: number; next_wake_at: string | null; active_wake_mode: WakePlan["mode"] | null; active_wake_label: string | null; project_move_blocked: number; rollout_bytes: number | null; last_active_at: string; cold_storage_state: "local" | "uploading" | "remote_verified" | "evicting" | "cold" | "restoring" | "error"; cold_storage_generation: number; cold_storage_revision: number; cold_storage_manifest_sha256: string | null; cold_storage_archive_sha256: string | null; cold_storage_archive_bytes: number | null; cold_storage_remote_path: string | null; cold_storage_error: string | null; archived_at: string | null; created_at: string; updated_at: string;
};
export type Executor = {
  id: string;
  machineName: string;
  kind: "host_root" | "remote_worker" | "tenant_container";
  status: "online" | "offline" | "disabled";
  platform: string;
  capacity: number;
  activeJobs: number;
  lastSeenAt: string | null;
  runtime: ExecutorRuntimeStatus | null;
  securityBoundary: {
    mode: "danger_full_access" | "workspace_write";
    label: string;
    description: string;
  };
  retryCapability: {
    transparentBeforeStart: true;
    replayAfterStart: false;
    idempotencyReceipts: false;
  };
  codexAccountManagementCapable: boolean;
  geminiSteeringCapable?: boolean;
  worker: {
    installedVersion: string;
    installedRef: string | null;
    installedCommit: string | null;
    credentialState?: "active" | "pending" | "revoked" | "unregistered";
    credentialRotationCapable?: boolean;
    updaterCapable: boolean;
    capacityConfigurable: boolean;
    targetVersion: string;
    targetRef: string;
    update: {
      requestId: string;
      state: "queued" | "dispatching" | "updating" | "succeeded" | "failed";
      requestedAt: string;
      dispatchedAt: string | null;
      completedAt: string | null;
      error: string | null;
    } | null;
  } | null;
};
export type ExecutorRuntimeStatus = {
  installedVersion: string;
  latestVersion: string | null;
  versionCheckedAt: string | null;
  catalogUpdatedAt: string | null;
  updateState: "idle" | "checking" | "updating" | "failed";
  updateError: string | null;
  agentOptions: Omit<AgentOptions, "selection"> | null;
};
export type RemoteWorkerBootstrap = {
  version: string | null;
  platforms: Array<{ platform: "win32-x64" | "darwin-universal"; label: string; url: string; expiresAt: string }>;
};
export type Project = {
  has_dot_coordinator?: boolean;
  id: string;
  name: string;
  root_path: string;
  executor_id: string;
  machine_name: string;
  executor_status: "online" | "offline" | "disabled";
  gemini_steering_capable?: boolean;
  executor_last_seen_at: string | null;
  display_name: string;
  is_default: number;
  sort_order: number;
  sidebar_collapsed: number;
  archived_at: string | null;
  conversation_count: number;
  created_at: string;
  updated_at: string;
};
export type ProjectDirectoryPage = { directory: string; parent: string | null; directories: Array<{ name: string; path: string }> };
export type ProjectSkill = { name: string; description: string; enabled: boolean; updatedAt: string; size: number };
export type ProjectSkillDetail = ProjectSkill & { content: string };
export type ConversationPage = { conversations: Conversation[]; total: number; hasMore: boolean; nextOffset: number | null };
export type WorkFile = {
  id: string; original_name: string; relative_path: string; source_path?: string | null; presentation_mode?: "reader" | "web"; previous_file_id?: string | null; mime_type: string; size: number; kind: "upload" | "output";
};
export type FileShareState = { status?: "private" | "active" | "expired" | "closed"; enabled: boolean; expired: boolean; expiresAt: string | null; publicUrl: string };
export type ManagedPublicShare = {
  id: string;
  fileId: string;
  fileName: string;
  documentKind: "markdown" | "html";
  mimeType: string;
  size: number;
  conversationId: string;
  conversationTitle: string;
  enabled: boolean;
  presentationMode: "reader" | "web";
  storageState: string;
  enabledAt: string | null;
  expiresAt: string;
  publicUrl: string;
};
export type FileShareMetadata = { file: Pick<WorkFile, "id" | "original_name" | "mime_type" | "size" | "kind" | "presentation_mode" | "previous_file_id">; share: FileShareState; conversationId: string; storageState: string };
export type FilePreviewConversation = Pick<Conversation, "id" | "title" | "status" | "external_status" | "has_unread_result" | "has_pending_work">;
export type FilePreviewMetadata = { file: WorkFile; share: FileShareState; conversation: FilePreviewConversation };
export type ReaderFormat = "markdown" | "html" | "pdf" | "epub";
export type ReaderCapability = "vertical-flow" | "pagination" | "text-selection" | "highlight" | "note" | "agent-ask" | "range-fetch" | "nearby-prefetch";
export type ReaderManifest = {
  source: { id: string; fileId: string; title: string; author: string | null; format: ReaderFormat };
  version: { id: string; versionNo: number; derivedKind: "original" | "normalized" | "ocr"; status: "ready" | "processing" | "failed" | "cold" | "restoring"; parserVersion: string; sourceBytes: number; lastAccessedAt: string; error: string | null };
  capabilities: ReaderCapability[];
  units: Array<{ id: string; ordinal: number; kind: "spine" | "page"; href: string; title: string | null; media_type: string; byte_size: number }>;
  endpoints: { bytes: string; manifest: string };
};
export type ReaderUnitResponse = { unit: { id: string; ordinal: number; href: string; title: string | null; mediaType: string }; content: string };
export type ReaderProgress = { user_id: string; version_id: string; unit_id: string | null; position_json: string; updated_at: string };
export type ReaderAnnotation = { id: string; user_id: string; version_id: string; unit_id: string | null; type: "highlight" | "note"; quote_text: string; note_text: string | null; color: string; locator_json: string; created_at: string; updated_at: string; deleted_at: string | null };
export type PublicFilePreview = {
  file: Pick<WorkFile, "id" | "original_name" | "mime_type" | "size" | "kind" | "presentation_mode">;
  content: string | null;
};
export type Message = {
  agent_model?: string;
  reasoning_effort?: string;
  resultDelivery?: {
    jobId: string; retryAllowed?: boolean; generation: number; received: number; total: number; attempt: number; reason?: string; expiresAt: number;
    state: "waiting" | "uncertain" | "sending" | "retrying" | "offline" | "paused" | "requested" | "blocked" | "missing" | "verifying" | "cancelled" | "expired";
  };
  voice_delivery?: "direct" | "steer" | "insert" | null;
  voice_playback?: "confirmed" | "unconfirmed";
  id: string; role: "user" | "assistant" | "system"; content: string; quote_excerpt: string | null; is_scheduled?: number; attachment_references: string[]; created_at: string; files: WorkFile[];
};
export type VoiceProgress = {
  retry?: VoiceRetryProgress | null;
  provider?: TranscriptionProvider | null;
  state: "processing" | "succeeded" | "failed" | "unknown";
};
export type PendingAction = { action: "steer"; targetJobId: string }
  | { action: "steer"; targetPendingId: string; targetSlotAt: string }
  | { action: "steer"; targetJobId?: never; targetPendingId?: never; targetSlotAt?: never };
export type PendingPrompt = {
  steer_state?: "requested" | "sending" | "failed" | null;
  steer_error?: string | null;
  target_job_id?: string | null;
  target_pending_id?: string | null;
  target_slot_at?: string | null;
  steer_expired?: number;
  steer_continuation?: number;
  steer_version?: number;
  voice_editor?: number;
  steer_slot_at?: string | null;
  voiceDelegation?: boolean;
  voiceSubmission?: Pick<VoiceProgress, "retry" | "provider"> & {
    clipProgress?: { completed: number; total: number };
    id: string; editable?: number; state: "queued" | "processing" | "failed" | "completed" | "cancelled";
    error: string | null; canSwitch?: boolean | number; retryVersion?: number;
    steer_state: "requested" | "sending" | "failed" | null; steer_action: "steer" | "insert" | null;
    target_job_id?: string | null;
    steer_error: string | null; slot_at?: string | null;
  };
  id: string;
  conversation_id: string;
  content: string;
  quote_excerpt: string | null;
  agent_model: string;
  reasoning_effort: string;
  position: number;
  status: "queued" | "editing";
  files: WorkFile[];
  created_at: string;
  updated_at: string;
};
export type ComposerDraft = {
  voice_transcription_ids_json?: string;
  conversation_id: string;
  content: string;
  quote_excerpt: string | null;
  files: WorkFile[];
  created_at: string;
  updated_at: string;
};
export type Job = { id: string; message_id?: string | null; status: string; conversation_id: string; agent_model?: string; reasoning_effort?: ReasoningEffort; error?: string | null; updated_at?: string; queuePosition?: number };
export type WakePlan = {
  id: string;
  conversation_id: string;
  created_by_job_id: string | null;
  mode: "time" | "event_or_deadline";
  state: "armed" | "triggered" | "cancelled";
  revision: number;
  label: string;
  run_id: string | null;
  deadline_at: string;
  success_prompt: string;
  failure_prompt: string;
  timeout_prompt: string;
  agent_model: string;
  reasoning_effort: string;
  new_conversation: number;
  target_conversation_id: string | null;
  trigger_cause: "success" | "failure" | "deadline" | "manual" | null;
  triggered_at: string | null;
  cancelled_at: string | null;
  pending_prompt_id: string | null;
  job_id: string | null;
  last_heartbeat_at: string | null;
  last_event_at: string | null;
  last_event_kind: string | null;
  last_event_summary: string | null;
  created_at: string;
  updated_at: string;
};
export type WakeEvent = { wake_plan_id: string; event_id: string; kind: string; summary: string | null; accepted: number; created_at: string };
// Each engine's online catalog is authoritative. Keep this open so a newer CLI can
// expose a new reasoning level without requiring a front-end release first.
export type ReasoningEffort = string;
export type AgentModelOption = {
  id: string;
  label: string;
  description: string;
  engineId?: "codex" | "antigravity" | "claude";
  providerLabel?: string;
  reasoningEfforts: ReasoningEffort[];
  reasoningEffortOptions?: Array<{ id: ReasoningEffort; label: string }>;
  defaultReasoningEffort?: ReasoningEffort;
};
export type AgentOptions = {
  models: AgentModelOption[];
  reasoningEfforts: Array<{ id: ReasoningEffort; label: string }>;
  defaults: { model: string; reasoningEffort: ReasoningEffort };
  selection: AgentSelection;
};
export type AgentSelection = { model: string; reasoningEffort: ReasoningEffort };
export type PersonalMemoryReviewAction = "accept" | "reject" | "correct" | "forget";
export type PersonalMemoryEvidence = {
  message_id: string;
  conversation_id: string;
  conversation_title: string;
  evidence_kind: "direct" | "inferred" | "correction" | "forget";
  evidence_date: string;
  source_excerpt: string;
  created_at: string;
};
export type PersonalMemoryEntry = {
  id: string;
  kind: "identity" | "preference" | "knowledge_level" | "current_focus" | "project_pointer";
  canonical_key: string;
  statement: string;
  scope: string;
  status: "candidate" | "active" | "conflicted" | "forgotten" | "stale";
  confidence: "explicit" | "high" | "medium" | "low";
  review_state: "unreviewed" | "accepted" | "rejected" | "corrected" | "forgotten";
  reviewed_at: string | null;
  first_seen_at: string;
  last_seen_at: string;
  expires_at: string | null;
  evidence_count: number;
  conversation_count: number;
  evidence_date_count: number;
  evidence: PersonalMemoryEvidence[];
};
export type PersonalMemoryManagedFile = {
  name: string;
  content: string;
  editable: boolean;
  updatedAt: string | null;
  maxCharacters: number;
};
export type PersonalMemoryManagement = {
  enabled: boolean;
  configured: boolean;
  revision: number;
  last_published_at: string | null;
  last_successful_run_at: string | null;
  pending: number;
  processed: number;
  active: number;
  candidates: number;
  conflicted: number;
  forgotten: number;
  failedAttempts: number;
  entries: PersonalMemoryEntry[];
  files: PersonalMemoryManagedFile[];
};
export type VoiceLexiconTerm = {
  id: string;
  project_id: string | null;
  project_name: string | null;
  canonical_key: string;
  canonical_text: string;
  aliases: string[];
  term_kind: string;
  status: "candidate" | "active" | "conflicted" | "suppressed";
  pinned: boolean;
  usage_score: number;
  voice_opportunities: number;
  weighted_errors: number;
  reliable_error_rate: number;
  rank_index: number;
  evidence_count: number;
  error_evidence_count: number;
  last_used_at: string | null;
  last_error_at: string | null;
  created_at: string;
  updated_at: string;
};
export type VoiceLexiconRunSummary = {
  model: string;
  prompt_version: string;
  status: "succeeded" | "failed";
  candidate_count: number;
  created_at: string;
  completed_at: string;
};
export type VoiceLexiconManagement = {
  model: string;
  maxSelectedTerms: number;
  tokenBudget: number;
  batchThreshold: number;
  delayMs: number;
  activeCount: number;
  candidateCount: number;
  conflictedCount: number;
  suppressedCount: number;
  pending: number;
  submitted_pending: number;
  suspended_reviews: number;
  processing: number;
  processed: number;
  failed_attempts: number;
  run_count: number;
  successful_runs: number;
  failed_runs: number;
  lastRun: VoiceLexiconRunSummary | null;
  selectedTerms: VoiceLexiconTerm[];
  candidateTerms: VoiceLexiconTerm[];
  suppressedTerms: VoiceLexiconTerm[];
};
export type SubagentStatus = "pending" | "running" | "completed" | "failed" | "interrupted";
export type SubagentEventState = {
  id: string;
  path?: string;
  status: SubagentStatus;
  summary?: string;
};
export type JobEvent = {
  questions?: Array<{title:string;options:string[]}>;
  choiceEligible?: boolean;
  seq?: number;
  type?: string;
  created_at?: string;
  kind?: "status" | "reasoning" | "update" | "command" | "file" | "search" | "tool" | "todo" | "error" | "retry" | string;
  label?: string;
  detail?: string;
  files?: string[];
  items?: Array<{ text: string; completed: boolean }>;
  status?: string;
  queuePosition?: number;
  jobsAhead?: number;
  inputAccepted?: boolean;
  starting?: boolean;
  message?: string;
  agents?: SubagentEventState[];
};
export type FinalChoiceSource = { jobId: string; messageId: string; questions: { title: string; options: string[] }[] };
export type ConversationDetail = {
  finalChoices?: FinalChoiceSource | null;
  conversation: Conversation;
  conversationStatus: Conversation["status"];
  externalStatus: Conversation["external_status"];
  hasUnreadResult: boolean;
  hasPendingWork: boolean;
  rolloutBytes: number | null;
  contextUsage: { inputTokens: number; modelContextWindow: number | null; updatedAt: string | null; engineId?: "codex" | "antigravity" | "claude" } | null;
  packageQuota: { remainingPercent: number; updatedAt: string } | null;
  agentSelection: AgentSelection;
  messages: Message[];
  messagePage: MessagePage;
  pendingPrompts: PendingPrompt[];
  editingPrompt: PendingPrompt | null;
  composerDraft: ComposerDraft | null;
  workflow?: {waitDetails?:{id:string;title:string;phase:string;reason:string;updatedAt:string;external:boolean;continuation:{owner_label:string;conversation_url:string;state:string;attempts:number;updated_at:string;detail:string}|null}|null;waitingFor?:string|null; id:string; state:string; phase:string; reason:string; seq:number; title:string; recovery?:{validation?:{checkpoint:string;ready:number;condition_state:string}|null;phase:"waiting_validation"|"terminal"|"executing"|"exit_unverified"|"waiting_capacity"|"pending_acceptance"|"waiting_continuation"|"ready_to_resume"}} | null;
  voiceDelivery?: Record<string,string>;
  voiceWait?: string | null;
  workflowCapacity?: number;
  wakePlan: WakePlan | null;
  wakeEvents: WakeEvent[];
  activeJob: Job | null;
  latestJob: Job | null;
  jobEvents: JobEvent[];
  remoteTurnId: string | null;
  remoteActivities: JobEvent[];
};
export type ConversationRestorePending = { restoring: true; state: Conversation["cold_storage_state"]; conversation: Conversation };
export type ConversationActivation = { state: "local" | "metadata" | "restoring" | "error"; restoring: boolean; conversation: Conversation };
export type ConversationActivity = {
  workflow?: ConversationDetail["workflow"];
  voiceDelivery?: Record<string,string>;
  voiceWait?: string | null;
  workflowCapacity?: number;
  conversationStatus: Conversation["status"];
  externalStatus: Conversation["external_status"];
  hasUnreadResult: boolean;
  hasPendingWork: boolean;
  activeJob: Job | null;
  latestJob: Job | null;
  jobEvents: JobEvent[];
  remoteTurnId: string | null;
  remoteActivities: JobEvent[];
};
export type MessagePage = { hasMore: boolean; nextCursor: string | null };
export type ConversationMessagesPage = { messages: Message[]; messagePage: MessagePage };
export type PendingMutationResponse = {
  job?: Job;
  pendingPrompt?: PendingPrompt | null;
  editingPrompt?: PendingPrompt | null;
  activeJob?: Job | null;
  queued?: boolean;
  maintenance?: boolean;
  maintenancePhase?: MaintenancePhase;
  needsInstruction?: boolean;
  guidance?: string;
  externalRunning?: boolean;
};
export type ProjectSyncResult = { ok: true; scanned: number; created: number; updated: number; importedMessages: number; importedActivities: number; running: number; truncated: boolean; syncedAt: string };

let csrfToken = "";
export function setCsrf(value?: string) { csrfToken = value ?? ""; }
export function resumableUploadEndpoint(): string { return `${BASE_PATH}/api/uploads`; }
export function resumableUploadHeaders(): Record<string, string> { return csrfToken ? { "X-CSRF-Token": csrfToken } : {}; }

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterSeconds?: number, readonly changedDraft?: ComposerDraft|null,
    readonly transcription?: { provider?: TranscriptionProvider; canSwitch?: boolean }) {
    super(message);
    this.name = "ApiError";
  }
}

export function isApiErrorStatus(reason: unknown, status: number): boolean {
  return reason instanceof ApiError && reason.status === status;
}

function waitForReaderRetry(signal: AbortSignal | undefined, delayMs: number): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException("The operation was aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener("abort", abort);
      resolve();
    };
    const abort = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(new DOMException("The operation was aborted", "AbortError"));
    };
    const timer = window.setTimeout(finish, delayMs);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function isReaderRetryBody(value: unknown): value is { code?: string; restoring?: boolean; error?: string } {
  return Boolean(value && typeof value === "object" && !("source" in value) && !("unit" in value));
}

type RequestOptions = { allowStatuses?: readonly number[]; timeoutMs?: number };

// Composer mutations must settle even when the browser keeps a connection open.
// Large multipart uploads retain a separate, longer budget.
const COMPOSER_REQUEST_TIMEOUT_MS = 45_000;
const COMPOSER_UPLOAD_TIMEOUT_MS = 600_000;

export type VoiceUploadOptions = {
  clips?: ReadonlyArray<{id:string; fileName:string; blob:Blob; insertAt:number; providerOverride?:TranscriptionProvider}>;
  // Only an explicit selection for this recording. Never use the account default here.
  provider?: TranscriptionProvider;
  recordingDurationMs?: number;
  onUploadProgress?: (percent: number | null) => void;
  onUploadComplete?: () => void;
};

function appendVoiceClips(body: FormData, field: "files" | "audio", audio: Blob, fileName: string, upload: VoiceUploadOptions) {
  if (!upload.clips?.length) {
    body.append(field, audio, fileName);
    return;
  }
  for (const clip of upload.clips) body.append(field, clip.blob, clip.fileName);
  body.set("clips", JSON.stringify(upload.clips.map(clip => ({
    clientRecordingId: clip.id, insertAt: clip.insertAt, provider: clip.providerOverride,
  }))));
}

// Byte transfer is distinct from server acceptance and cloud recognition.
function voiceRequestWithUploadProgress<T>(path: string, body: FormData, options: VoiceUploadOptions): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${BASE_PATH}/api${path}`);
    xhr.withCredentials = true;
    xhr.timeout = COMPOSER_UPLOAD_TIMEOUT_MS;
    if (csrfToken) xhr.setRequestHeader("X-CSRF-Token", csrfToken);
    xhr.upload.onprogress = (event) => options.onUploadProgress?.(event.lengthComputable && event.total > 0
      ? Math.min(100, Math.max(0, Math.floor(event.loaded / event.total * 100))) : null);
    xhr.upload.onload = () => {
      // Direct dictation keeps this request open through recognition. The
      // asynchronous send path only waits for its durable queue receipt.
      const duration = options.recordingDurationMs;
      if (path === "/transcriptions" && body.has("requestId")) {
        // Six calls at the two-minute minimum plus five waits already
        // exceed the old ten-minute timeout, even for a short dictation.
        const length = duration && Number.isFinite(duration) ? Math.max(0, duration) : 0;
        const attempt = Math.max(120_000, Math.ceil(length * 3) + 30_000);
        xhr.timeout = Math.min(3_600_000, 6 * attempt + 90_000);
      } else if (path === "/transcriptions" && duration && Number.isFinite(duration)) {
        xhr.timeout = Math.max(COMPOSER_UPLOAD_TIMEOUT_MS, Math.min(3_600_000, Math.ceil(duration * 3) + 60_000));
      }
      options.onUploadProgress?.(100);
      options.onUploadComplete?.();
    };
    xhr.onload = () => {
      let data: { error?: string; code?:string; composerDraft?:ComposerDraft|null; provider?: TranscriptionProvider; canSwitch?: boolean } = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* Report the response status below. */ }
      if (xhr.status < 200 || xhr.status >= 300) reject(new ApiError(data.error || `请求失败 (${xhr.status})`, xhr.status, undefined,
        data.code==="DRAFT_CHANGED" ? data.composerDraft : undefined,
        path === "/transcriptions" ? { provider: data.provider, canSwitch: data.canSwitch } : undefined));
      else resolve(data as T);
    };
    xhr.onerror = () => reject(new Error("语音上传连接中断，录音已保留，请重试。"));
    xhr.ontimeout = () => reject(new Error("语音识别确认超时，录音已保留，请重试。"));
    xhr.onabort = () => reject(new Error("语音请求已中止，录音已保留。"));
    options.onUploadProgress?.(0);
    xhr.send(body);
  });
}

export async function request<T>(path: string, init: RequestInit = {}, options: RequestOptions = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (init.method && !["GET", "HEAD"].includes(init.method.toUpperCase()) && csrfToken) headers.set("X-CSRF-Token", csrfToken);
  // Authenticated API responses are dynamic.  Do not let a browser or an
  // intermediary turn a fresh request into a conditional GET (304), which is
  // not a JSON API response and used to be surfaced as a loading error.
  const controller = options.timeoutMs ? new AbortController() : null;
  const signal = controller
    ? init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal
    : init.signal;
  const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs) : null;
  try {
    const response = await fetch(`${BASE_PATH}/api${path}`, {
      ...init,
      signal,
      cache: init.cache ?? "no-store",
      headers,
      credentials: "same-origin",
    });
    if (response.status === 204) return undefined as T;
    const body = await response.json().catch((reason) => {
      if (signal?.aborted) throw reason;
      return {};
    });
    if (!response.ok && !options.allowStatuses?.includes(response.status)) {
      const retryAfter = Number(response.headers.get("Retry-After") ?? body.retryAfterSeconds);
      throw new ApiError(body.error || `请求失败 (${response.status})`, response.status,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
        body.code==="DRAFT_CHANGED" ? body.composerDraft : undefined,
        path === "/transcriptions" ? { provider: body.provider, canSwitch: body.canSwitch } : undefined);
    }
    return body as T;
  } catch (reason) {
    if (controller?.signal.aborted && !init.signal?.aborted) {
      const writing = init.method && !["GET", "HEAD"].includes(init.method.toUpperCase());
      throw new Error(writing
        ? "请求确认超时，输入已保留。请先核对消息和待发送队列，再决定是否重试；系统未自动重发。"
        : "状态刷新超时，请稍后重试。");
    }
    throw reason;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function requestConversationPage(path: string): Promise<ConversationPage> {
  const page = await request<ConversationPage | null>(path, {}, { timeoutMs: 30_000 });
  if (!Array.isArray(page?.conversations)
    || !page.conversations.every(item => item && typeof item.id === "string" && typeof item.title === "string")
    || !Number.isInteger(page.total) || page.total < 0 || typeof page.hasMore !== "boolean"
    || !(page.nextOffset === null || (Number.isInteger(page.nextOffset) && page.nextOffset >= 0))) {
    throw new Error("任务列表数据不完整，请重试。");
  }
  return page;
}

export const api = {
  setRecurringState: (id: string, revision: number, state: "active" | "paused") => request<{ task: RecurringTask }>(`/recurring-tasks/${encodeURIComponent(id)}/state`, { method: "POST", body: JSON.stringify({ revision, state }) }),
  projectScheduledWaits: (id: string) => request<{ waits: Array<{ id: string; label: string; deadline_at: string; conversation_id: string }> }>(`/projects/${encodeURIComponent(id)}/scheduled-waits`),
  previewRecurrence: (schedule: Recurrence) => request<RecurrencePreview>("/recurring-tasks/preview", { method: "POST", body: JSON.stringify({ schedule }) }),
  recurringTasks: () => request<{ tasks: RecurringTask[] }>("/recurring-tasks"),
  recurringTask: (id: string, signal?: AbortSignal) => request<{ task: RecurringTask }>(`/recurring-tasks/${encodeURIComponent(id)}?includeRuns=false`, { signal }),
  recurringRuns: (id: string, before: string | null, signal?: AbortSignal) => request<{ runs: RecurringRun[]; nextCursor: string | null }>(`/recurring-tasks/${encodeURIComponent(id)}/runs?${new URLSearchParams({ limit: "5", ...(before ? { before } : {}) })}`, { signal }),
  createRecurringTask: (projectId: string, input: RecurringInput) => request<{ task: RecurringTask }>(`/projects/${encodeURIComponent(projectId)}/recurring-tasks`, { method: "POST", body: JSON.stringify(input) }),
  updateRecurringTask: (id: string, input: RecurringInput & { revision: number; state: "active" | "paused" }) => request<{ task: RecurringTask }>(`/recurring-tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteRecurringTask: (id: string, revision: number) => request<{ ok: true }>(`/recurring-tasks/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ revision }) }),
  session: (signal?: AbortSignal) => request<Session>("/auth/session", { cache: "no-store", signal }),
  login: (username: string, password: string) => request<Session>("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  logout: () => request<{ ok: true }>("/auth/logout", { method: "POST" }),
  systemStatus: () => request<SystemStatus>("/system/status", {}, { timeoutMs: 10000 }),
  setCodexAutoReset: (executorId: string, accountId: string, enabled: boolean) => request<{ enabled: boolean }>(`/codex-accounts/${encodeURIComponent(accountId)}/auto-reset`, { method: "PATCH", body: JSON.stringify({ executorId, enabled }) }),
  codexResetHistory: (executorId: string) => request<{ records: import("../server/codex-reset-auto-use.js").AutoResetRecord[]; enabled: boolean; supported: boolean }>(`/codex-accounts/reset-history?executorId=${encodeURIComponent(executorId)}`),
  consumeCodexResetCredit: (executorId: string, accountId: string, attemptId: string) => request<import("../remote-worker/src/codex-reset-consumer.js").ResetConsumption>(`/codex-accounts/${encodeURIComponent(accountId)}/reset-credit`, { method: "POST", body: JSON.stringify({ executorId, attemptId }) }),
  refreshCodexAccountUsage: (executorId: string) => request<CodexAccountsState>("/codex-accounts/refresh-usage", { method: "POST", body: JSON.stringify({ executorId }) }),
  codexAccounts: (executorId: string) => request<CodexAccountsState>(`/codex-accounts?executorId=${encodeURIComponent(executorId)}`),
  beginCodexAccountLogin: (executorId: string, label: string) => request<{ login: CodexAccountLogin }>("/codex-accounts/logins", { method: "POST", body: JSON.stringify({ executorId, label }) }),
  codexAccountLoginStatus: (executorId: string, loginId: string) => request<{ login: CodexAccountLogin }>(`/codex-accounts/logins/${encodeURIComponent(loginId)}?executorId=${encodeURIComponent(executorId)}`),
  cancelCodexAccountLogin: (executorId: string, loginId: string) => request<{ login: CodexAccountLogin }>(`/codex-accounts/logins/${encodeURIComponent(loginId)}?executorId=${encodeURIComponent(executorId)}`, { method: "DELETE" }),
  activateCodexAccount: (executorId: string, accountId: string) => request<CodexAccountsState>(`/codex-accounts/${encodeURIComponent(accountId)}/activate`, { method: "POST", body: JSON.stringify({ executorId }) }),
  deleteCodexAccount: (executorId: string, accountId: string) => request<CodexAccountsState>(`/codex-accounts/${encodeURIComponent(accountId)}?executorId=${encodeURIComponent(executorId)}`, { method: "DELETE" }),
  geminiAccounts: (executorId: string) => request<GeminiAccountsState>(`/gemini-accounts?executorId=${encodeURIComponent(executorId)}`),
  geminiUsage: (executorId: string, accountId?: string, refresh = false) => request<import("../remote-worker/src/antigravity-usage-types.js").AntigravityUsage>(`/gemini-accounts/usage?${new URLSearchParams({ executorId, ...(accountId ? { accountId } : {}), ...(refresh ? { refresh: "1" } : {}) })}`),
  beginGeminiAccountLogin: (executorId: string, label: string) => request<{ login: GeminiAccountLogin }>("/gemini-accounts/logins", { method: "POST", body: JSON.stringify({ executorId, label }) }),
  geminiAccountLoginStatus: (executorId: string, loginId: string) => request<{ login: GeminiAccountLogin }>(`/gemini-accounts/logins/${encodeURIComponent(loginId)}?executorId=${encodeURIComponent(executorId)}`),
  submitGeminiAccountLoginCode: (executorId: string, loginId: string, code: string) => request<{ login: GeminiAccountLogin }>(`/gemini-accounts/logins/${encodeURIComponent(loginId)}/code`, { method: "POST", body: JSON.stringify({ executorId, code }) }),
  cancelGeminiAccountLogin: (executorId: string, loginId: string) => request<{ login: GeminiAccountLogin }>(`/gemini-accounts/logins/${encodeURIComponent(loginId)}?executorId=${encodeURIComponent(executorId)}`, { method: "DELETE" }),
  activateGeminiAccount: (executorId: string, accountId: string) => request<GeminiAccountsState>(`/gemini-accounts/${encodeURIComponent(accountId)}/activate`, { method: "POST", body: JSON.stringify({ executorId }) }),
  deleteGeminiAccount: (executorId: string, accountId: string) => request<GeminiAccountsState>(`/gemini-accounts/${encodeURIComponent(accountId)}?executorId=${encodeURIComponent(executorId)}`, { method: "DELETE" }),
  claudeAccounts: (executorId: string) => request<ClaudeAccountsState>(`/claude-accounts?executorId=${encodeURIComponent(executorId)}`),
  claudeUsage: (executorId: string, refresh = false) => request<import("../server/claude-usage-types.js").ClaudeUsage>(`/claude-accounts/usage?${new URLSearchParams({ executorId, ...(refresh ? { refresh: "1" } : {}) })}`),
  beginClaudeAccountLogin: (executorId: string, label: string) => request<{ login: ClaudeAccountLogin }>("/claude-accounts/logins", { method: "POST", body: JSON.stringify({ executorId, label }) }),
  claudeAccountLoginStatus: (executorId: string, loginId: string) => request<{ login: ClaudeAccountLogin }>(`/claude-accounts/logins/${encodeURIComponent(loginId)}?executorId=${encodeURIComponent(executorId)}`),
  submitClaudeAccountLoginCode: (executorId: string, loginId: string, code: string) => request<{ login: ClaudeAccountLogin }>(`/claude-accounts/logins/${encodeURIComponent(loginId)}/code`, { method: "POST", body: JSON.stringify({ executorId, code }) }),
  cancelClaudeAccountLogin: (executorId: string, loginId: string) => request<{ login: ClaudeAccountLogin }>(`/claude-accounts/logins/${encodeURIComponent(loginId)}?executorId=${encodeURIComponent(executorId)}`, { method: "DELETE" }),
  activateClaudeAccount: (executorId: string, accountId: string) => request<ClaudeAccountsState>(`/claude-accounts/${encodeURIComponent(accountId)}/activate`, { method: "POST", body: JSON.stringify({ executorId }) }),
  deleteClaudeAccount: (executorId: string, accountId: string) => request<ClaudeAccountsState>(`/claude-accounts/${encodeURIComponent(accountId)}?executorId=${encodeURIComponent(executorId)}`, { method: "DELETE" }),
  personalMemory: () => request<PersonalMemoryManagement>("/personal-memory"),
  voiceLexicon: () => request<VoiceLexiconManagement>("/voice-lexicon"),
  setVoiceKeywordDisabled: (termId: string, disabled: boolean) => request<VoiceLexiconManagement>(
    `/voice-lexicon/terms/${encodeURIComponent(termId)}`,
    { method: "PATCH", body: JSON.stringify({ disabled }) },
  ),
  reviewPersonalMemory: (entryId: string, action: PersonalMemoryReviewAction, statement?: string) => request<PersonalMemoryManagement>(
    `/personal-memory/entries/${encodeURIComponent(entryId)}/review`,
    { method: "POST", body: JSON.stringify({ action, statement }) },
  ),
  updatePersonalMemoryFile: (fileName: string, content: string, expectedRevision: number) => request<PersonalMemoryManagement>(
    `/personal-memory/files/${encodeURIComponent(fileName)}`,
    { method: "PUT", body: JSON.stringify({ content, expectedRevision }) },
  ),
  projects: () => request<{ projects: Project[]; canManageProjects: boolean; defaultProjectId: string | null }>("/projects"),
  executors: () => request<{ executors: Executor[] }>("/executors"),
  projectDirectories: (executorId: string, path = "") => request<ProjectDirectoryPage>(
    `/executors/${encodeURIComponent(executorId)}/project-directories${path ? `?path=${encodeURIComponent(path)}` : ""}`,
  ),
  createProjectDirectory: (executorId: string, parent: string, name: string) => request<ProjectDirectoryPage>(
    `/executors/${encodeURIComponent(executorId)}/project-directories`,
    { method: "POST", body: JSON.stringify({ parent, name }) },
  ),
  createProject: (name: string, rootPath: string, executorId: string) => request<{ project: Project; restored?: boolean }>(
    "/projects", { method: "POST", body: JSON.stringify({ name, rootPath, executorId }) },
  ),
  renameProject: (id: string, name: string) => request<{ project: Project }>(`/projects/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  archiveProject: (id: string) => request<{ project: Project }>(`/projects/${id}/archive`, { method: "POST" }),
  markProjectSeen: (id: string) => request<{ updatedCount: number }>(`/projects/${id}/seen`, { method: "POST" }),
  reorderProjects: (projectIds: string[]) => request<{ ok: true }>("/projects/order", { method: "PUT", body: JSON.stringify({ projectIds }) }),
  updateProjectSidebarCollapsed: (id: string, collapsed: boolean) => request<{ project: Project }>(`/projects/${id}/sidebar-collapsed`, {
    method: "PUT", body: JSON.stringify({ collapsed }),
  }),
  syncProject: (id: string) => request<ProjectSyncResult>(`/projects/${id}/sync`, { method: "POST" }),
  projectSkills: (id: string) => request<{ supported: true; skills: ProjectSkill[] }>(`/projects/${encodeURIComponent(id)}/skills`),
  projectSkill: (id: string, name: string) => request<{ skill: ProjectSkillDetail }>(`/projects/${encodeURIComponent(id)}/skills/${encodeURIComponent(name)}`),
  createProjectSkill: (id: string, name: string, content: string, enabled = true) => request<{ skill: ProjectSkillDetail }>(`/projects/${encodeURIComponent(id)}/skills`, { method: "POST", body: JSON.stringify({ name, content, enabled }) }),
  updateProjectSkill: (id: string, name: string, content: string) => request<{ skill: ProjectSkillDetail }>(`/projects/${encodeURIComponent(id)}/skills/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ content }) }),
  setProjectSkillEnabled: (id: string, name: string, enabled: boolean) => request<{ skill: ProjectSkillDetail }>(`/projects/${encodeURIComponent(id)}/skills/${encodeURIComponent(name)}/${enabled ? "enable" : "disable"}`, { method: "POST" }),
  deleteProjectSkill: (id: string, name: string) => request<{ ok: true }>(`/projects/${encodeURIComponent(id)}/skills/${encodeURIComponent(name)}`, { method: "DELETE" }),
  conversations: (options: { projectId?: string; query?: string; limit?: number; offset?: number } = {}) => {
    const params = new URLSearchParams();
    if (options.projectId) params.set("projectId", options.projectId);
    if (options.query) params.set("query", options.query);
    params.set("limit", String(options.limit ?? 20));
    params.set("offset", String(options.offset ?? 0));
    return requestConversationPage(`/conversations?${params}`);
  },
  conversationBodyMatches: (options: { projectId?: string; query: string; limit?: number; offset?: number }) => {
    const params = new URLSearchParams({ query: options.query });
    if (options.projectId) params.set("projectId", options.projectId);
    params.set("limit", String(options.limit ?? 1));
    params.set("offset", String(options.offset ?? 0));
    return requestConversationPage(`/conversations/search-body?${params}`);
  },
  activateConversation: (id: string) => request<ConversationActivation>(`/conversations/${encodeURIComponent(id)}/activate`, { method: "POST" }),
  conversationNavigation: (id: string) => request<{ conversation: Conversation }>(`/conversations/${encodeURIComponent(id)}/navigation`),
  validateConversationSelection: (conversationId: string, projectId: string) => {
    const params = new URLSearchParams({ conversationId, projectId });
    return request<{ valid: boolean; conversationId: string | null; projectId: string | null }>(`/conversation-selection?${params}`);
  },
  archivedConversations: (options: { query?: string; limit?: number; offset?: number } = {}) => {
    const params = new URLSearchParams();
    if (options.query) params.set("query", options.query);
    params.set("limit", String(options.limit ?? 100));
    params.set("offset", String(options.offset ?? 0));
    return requestConversationPage(`/conversations/archived?${params}`);
  },
  agentOptions: (options: { projectId?: string; executorId?: string; conversationId?: string } = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (options.projectId) params.set("projectId", options.projectId);
    if (options.executorId) params.set("executorId", options.executorId);
    if (options.conversationId) params.set("conversationId", options.conversationId);
    return request<AgentOptions>(`/agent-options${params.size ? `?${params}` : ""}`, { signal });
  },
  updateAgentSelection: (selection: AgentSelection, conversationId?: string, executorId?: string) => request<{ selection: AgentSelection }>(
    conversationId ? `/conversations/${conversationId}/agent-selection` : "/agent-selection",
    { method: "PUT", body: JSON.stringify({ ...selection, executorId }) },
  ),
  refreshExecutorRuntime: (executorId: string) => request<{ runtime: ExecutorRuntimeStatus }>(
    `/executors/${encodeURIComponent(executorId)}/runtime/refresh`, { method: "POST" },
  ),
  upgradeExecutorCodex: (executorId: string) => request<{ accepted: boolean; runtime: ExecutorRuntimeStatus }>(
    `/executors/${encodeURIComponent(executorId)}/codex/upgrade`, { method: "POST" },
  ),
  upgradeRemoteWorker: (executorId: string) => request<{ accepted: boolean; executor: Executor }>(
    `/executors/${encodeURIComponent(executorId)}/worker/upgrade`, { method: "POST" },
  ),
  updateWorkerCredential: (executorId: string, action: "rotate" | "revoke") => request<{ executor: Executor }>(
    `/executors/${encodeURIComponent(executorId)}/worker/credential/${action}`, { method: "POST" },
  ),
  createRemoteWorkerBootstrap: () => request<RemoteWorkerBootstrap>("/remote-worker-bootstrap", { method: "POST" }),
  featureSelection: (signal?: AbortSignal) => request<FeatureSelection>("/user-settings/features", { signal, cache: "no-store" }),
  updateFeatureSelection: (selection: FeatureSelection, signal?: AbortSignal) => request<FeatureSelection>("/user-settings/features", { method: "PUT", body: JSON.stringify(selection), signal }),
  transcriptionProvider: (signal?: AbortSignal) => request<{ provider: TranscriptionProvider; available?: TranscriptionProvider[] }>("/user-settings/transcription-provider", { cache: "no-store", signal }, { timeoutMs: 10_000 }),
  transcriptionProgress: (recordingId: string, signal?: AbortSignal) => request<VoiceProgress>(
    `/transcriptions/${encodeURIComponent(recordingId)}/progress`, { signal }, { timeoutMs: 4_000 }),
  updateTranscriptionProvider: (provider: TranscriptionProvider) => request<{ provider: TranscriptionProvider }>("/user-settings/transcription-provider", { method: "PUT", body: JSON.stringify({ provider }) }),
  updateChatFontSize: (chatFontSize: number) => request<{ chatFontSize: number }>("/user-settings/chat-font-size", {
    method: "PUT", body: JSON.stringify({ chatFontSize }),
  }),
  createConversation: (projectId?: string, reuseEmpty = true, requestId?: string) => request<{ conversation: Conversation; agentSelection: AgentSelection; reused: boolean }>("/conversations", { method: "POST", body: JSON.stringify({ projectId, reuseEmpty, requestId }) }, { timeoutMs: COMPOSER_REQUEST_TIMEOUT_MS }),
  conversationRolloutSize: (id: string) => request<{ rolloutBytes: number | null }>(`/conversations/${id}/rollout-size`),
  conversation: (id: string, limit?: number) => request<ConversationDetail | ConversationRestorePending>(`/conversations/${id}${limit ? `?limit=${encodeURIComponent(String(limit))}` : ""}`),
  conversationActivity: (id: string) => request<ConversationActivity>(`/conversations/${id}/activity`),
  conversationMessages: (id: string, before: string, limit?: number) => request<ConversationMessagesPage>(
    `/conversations/${id}/messages?before=${encodeURIComponent(before)}${limit ? `&limit=${encodeURIComponent(String(limit))}` : ""}`,
  ),
  fetchRemoteFile: (conversationId: string, messageId: string, path: string) => request<{ file: WorkFile; alreadyFetched: boolean; warnings?: Array<{ fileName: string; reason: string }> }>(
    `/conversations/${conversationId}/messages/${messageId}/remote-file`,
    { method: "POST", body: JSON.stringify({ path }) },
  ),
  renameConversation: (id: string, title: string) => request<{ conversation: Conversation }>(`/conversations/${id}`, { method: "PATCH", body: JSON.stringify({ title }) }),
  setConversationPinned: (id: string, pinned: boolean) => request<{ conversation: Conversation }>(`/conversations/${id}/pin`, { method: "PUT", body: JSON.stringify({ pinned }) }),
  moveConversation: (id: string, targetId: string, placement: "before" | "after") => request<{ ok: true }>(`/conversations/${id}/sidebar-position`, {
    method: "PUT", body: JSON.stringify({ targetId, placement }),
  }),
  moveConversationToProject: (id: string, projectId: string) => request<{ conversation: Conversation; fromProjectId: string; toProjectId: string; moved: boolean }>(`/conversations/${id}/project`, {
    method: "PUT", body: JSON.stringify({ projectId }),
  }),
  markConversationSeen: (id: string) => request<{ conversation: Conversation }>(`/conversations/${id}/seen`, { method: "POST" }),
  archiveConversation: (id: string) => request<{ conversation: Conversation }>(`/conversations/${id}/archive`, { method: "POST" }),
  restoreConversation: (id: string) => request<{ conversation: Conversation }>(`/conversations/${id}/restore`, { method: "POST" }),
  deleteConversation: (id: string) => request<void>(`/conversations/${id}`, { method: "DELETE" }),
  cancelConversation: (id: string) => request<{ ok: true }>(`/conversations/${id}/cancel`, { method: "POST" }),
  createTimeWake: (id: string, input: { delaySeconds: number; label?: string; prompt: string; newConversation: boolean; model: string; reasoningEffort: string }) => request<{
    wakePlan: WakePlan;
    targetConversation?: { id: string; title: string; projectId: string | null };
  }>(
    `/conversations/${id}/wake-plans`, { method: "POST", body: JSON.stringify(input) },
  ),
  activeWake: (id: string) => request<{ wakePlan: WakePlan | null }>(`/conversations/${id}/wake-plans/active`),
  cancelWake: (conversationId: string, wakePlanId: string) => request<{ wakePlan: WakePlan }>(
    `/conversations/${conversationId}/wake-plans/${wakePlanId}/cancel`, { method: "POST" },
  ),
  rescheduleWake: (conversationId: string, wakePlanId: string, delaySeconds: number) => request<{ wakePlan: WakePlan }>(
    `/conversations/${conversationId}/wake-plans/${wakePlanId}/reschedule`, { method: "POST", body: JSON.stringify({ delaySeconds }) },
  ),
  rescheduleWakeAt: (conversationId: string, wakePlanId: string, deadlineAt: string) => request<{ wakePlan: WakePlan; triggered: boolean }>(
    `/conversations/${conversationId}/wake-plans/${wakePlanId}/reschedule`, { method: "POST", body: JSON.stringify({ deadlineAt }) },
  ),
  updateWakePrompts: (conversationId: string, wakePlanId: string, input: {
    revision: number;
    successPrompt: string;
    failurePrompt?: string;
    timeoutPrompt?: string;
    model?: string;
    reasoningEffort?: string;
  }) => request<{ wakePlan: WakePlan }>(
    `/conversations/${conversationId}/wake-plans/${wakePlanId}/prompts`, { method: "PATCH", body: JSON.stringify(input) },
  ),
  triggerWake: (conversationId: string, wakePlanId: string) => request<{ status: string; wakePlan: WakePlan }>(
    `/conversations/${conversationId}/wake-plans/${wakePlanId}/trigger`, { method: "POST" },
  ),
  saveConversationDraft: (id: string, content: string, quoteExcerpt = "", keepalive = false, voiceTranscriptionIds: string[] = [], expectedUpdatedAt?: string | null) => request<{ composerDraft: ComposerDraft | null; conflict?: boolean }>(
    `/conversations/${id}/draft`,
    { method: "PUT", body: JSON.stringify({ content, quoteExcerpt, voiceTranscriptionIds, expectedUpdatedAt }), keepalive }, { timeoutMs: COMPOSER_REQUEST_TIMEOUT_MS, allowStatuses:[412] },
  ),
  uploadConversationDraftFiles: (id: string, files: File[], signal?: AbortSignal) => {
    const body = new FormData();
    files.forEach((file) => body.append("files", file));
    return request<{ composerDraft: ComposerDraft; uploadedFiles: WorkFile[] }>(
      `/conversations/${id}/draft/files`, { method: "POST", body, signal },
    );
  },
  resumableUploadResult: (uploadUrl: string) => {
    const id = new URL(uploadUrl, window.location.href).pathname.split("/").filter(Boolean).at(-1) ?? "";
    return request<{ composerDraft: ComposerDraft; uploadedFiles: WorkFile[] }>(`/uploads/${encodeURIComponent(id)}/result`);
  },
  deleteConversationDraftFile: (id: string, fileId: string) => request<{ composerDraft: ComposerDraft | null }>(
    `/conversations/${id}/draft/files/${fileId}`, { method: "DELETE" },
  ),
  deleteConversationDraft: (id: string) => request<void>(`/conversations/${id}/draft`, { method: "DELETE" }, { timeoutMs: COMPOSER_REQUEST_TIMEOUT_MS }),
  sendMessage: async (id: string, message: string, files: File[], quoteExcerpt = "", useComposerDraft = false, voiceTranscriptionIds: string[] = [], selection?: AgentSelection, receipt?:DraftReceipt) => {
    const body = new FormData();
    // Network replays use the same body. A deliberate, identical follow-up
    // gets a new ID, even when it references the same attachments.
    body.set("requestId", crypto.randomUUID());
    body.set("message", message);
    body.set("quoteExcerpt", quoteExcerpt);
    if (useComposerDraft) body.set("useComposerDraft", "true");
    if (useComposerDraft && receipt) body.set("draftReceipt",JSON.stringify(receipt));
    body.set("voiceTranscriptionIds", JSON.stringify(voiceTranscriptionIds));
    if (selection) {
      body.set("model", selection.model);
      body.set("reasoningEffort", selection.reasoningEffort);
    }
    files.forEach((file) => body.append("files", file));
    const result = await request<PendingMutationResponse>(`/conversations/${id}/messages`, { method: "POST", body }, { timeoutMs: files.length ? COMPOSER_UPLOAD_TIMEOUT_MS : COMPOSER_REQUEST_TIMEOUT_MS });
    if (!result?.queued && !result?.needsInstruction && !result?.job?.id && !result?.pendingPrompt?.id)
      throw new Error("发送回执未确认，请先核对本会话和待发送消息，避免重复发送。");
    return result;
  },
  sendPendingVoiceEdit: (id:string, promptId:string, edit:PendingVoiceEdit, audio:Blob, fileName:string,
    recording:string, message:string, quoteExcerpt:string, upload:VoiceUploadOptions) => {
    const body=new FormData();
    appendVoiceClips(body, "files", audio, fileName, upload);
    if (upload.provider) body.set("provider", upload.provider);
    edit.files.forEach(file=>body.append("files",file));
    body.set("clientRecordingId",recording);
    body.set("message",message);
    body.set("quoteExcerpt",quoteExcerpt);
    body.set("expectedUpdatedAt",edit.expectedUpdatedAt);
    body.set("insertAt",String(edit.insertAt));
    body.set("removedFileIds",JSON.stringify(edit.removedFileIds));
    body.set("voiceTranscriptionIds",JSON.stringify(edit.transcriptionIds));
    return voiceRequestWithUploadProgress<{accepted:boolean; pendingPrompt:PendingPrompt|null}>(
      "/conversations/"+id+"/pending-prompts/"+promptId+"/voice-edit",body,upload);
  },
  sendVoiceMessage: (id: string, audio: Blob, fileName: string, clientRecordingId: string, message: string, quoteExcerpt: string, voiceTranscriptionIds: string[], upload: VoiceUploadOptions = {}, receipt?:DraftReceipt) => {
    const body = new FormData();
    if(receipt) body.set("draftReceipt",JSON.stringify(receipt));
    appendVoiceClips(body, "audio", audio, fileName, upload); body.set("clientRecordingId", clientRecordingId);
    if (upload.provider) body.set("provider", upload.provider);
    body.set("message", message); body.set("quoteExcerpt", quoteExcerpt);
    body.set("voiceTranscriptionIds", JSON.stringify(voiceTranscriptionIds));
    if (upload.onUploadProgress || upload.onUploadComplete) return voiceRequestWithUploadProgress<{ accepted: boolean; pendingPrompt: PendingPrompt | null; replay?:boolean; composerDraft?:ComposerDraft|null }>(`/conversations/${id}/voice-messages`, body, upload);
    return request<{ accepted: boolean; pendingPrompt: PendingPrompt | null; replay?:boolean; composerDraft?:ComposerDraft|null }>(`/conversations/${id}/voice-messages`, { method: "POST", body }, { timeoutMs: COMPOSER_UPLOAD_TIMEOUT_MS });
  },
  retryVoiceMessage: (id: string, pendingId: string, submission: Pick<NonNullable<PendingPrompt["voiceSubmission"]>, "id" | "retryVersion">, provider?: TranscriptionProvider) =>
    request<{ accepted: boolean }>(`/conversations/${id}/pending-prompts/${pendingId}/retry-voice`,
      { method: "POST", body: JSON.stringify({ submissionId: submission.id, retryVersion: submission.retryVersion, provider }) },
      { timeoutMs: COMPOSER_REQUEST_TIMEOUT_MS }),
  transcribeAudio: (audio: Blob, fileName: string, context: { conversationId?: string; projectId?: string; draftText?: string; attachmentNames?: string[]; purpose?: "composer" | "search"; clientRecordingId?: string } & VoiceUploadOptions = {}) => {
    const body = new FormData();
    body.set("audio", audio, fileName);
    body.set("conversationId", context.conversationId ?? "");
    body.set("projectId", context.projectId ?? "");
    if (context.provider) body.set("provider", context.provider);
    body.set("draftText", context.provider ? "" : context.draftText ?? "");
    body.set("purpose", context.purpose ?? "composer");
    body.set("attachmentNames", JSON.stringify(context.provider ? [] : context.attachmentNames ?? []));
    body.set("clientRecordingId", context.clientRecordingId ?? "");
    // A browser replay carries the original multipart bytes. A user retry
    // creates a new request for the same recording and therefore a new ID.
    if (context.clientRecordingId && (context.purpose ?? "composer") === "composer")
      body.set("requestId", crypto.randomUUID());
    if (context.onUploadProgress || context.onUploadComplete) return voiceRequestWithUploadProgress<{ text: string; transcriptionId: string }>("/transcriptions", body, context);
    return request<{ text: string; transcriptionId: string }>("/transcriptions", { method: "POST", body });
  },
  reorderPendingPrompts: (conversationId: string, ids: string[]) => request<{ pendingPrompts: PendingPrompt[] }>(
    `/conversations/${conversationId}/pending-prompts/order`,
    { method: "PUT", body: JSON.stringify({ ids }) },
  ),
  editPendingPrompt: (conversationId: string, promptId: string) => request<{ editingPrompt: PendingPrompt }>(
    `/conversations/${conversationId}/pending-prompts/${promptId}/edit`, { method: "POST" }, { timeoutMs: COMPOSER_REQUEST_TIMEOUT_MS },
  ),
  restorePendingPrompt: (conversationId: string, promptId: string, expectedUpdatedAt?: string) => request<{ pendingPrompt: PendingPrompt | null; activeJob: Job | null }>(
    `/conversations/${conversationId}/pending-prompts/${promptId}/restore`, { method: "POST", body: JSON.stringify({ expectedUpdatedAt }) }, { timeoutMs: COMPOSER_REQUEST_TIMEOUT_MS },
  ),
  updatePendingPrompt: (conversationId: string, promptId: string, message: string, files: File[], removedFileIds: string[], quoteExcerpt = "", voiceTranscriptionIds: string[] = [], expectedUpdatedAt?: string) => {
    const body = new FormData();
    body.set("message", message);
    body.set("quoteExcerpt", quoteExcerpt);
    body.set("removedFileIds", JSON.stringify(removedFileIds));
    if (expectedUpdatedAt) body.set("expectedUpdatedAt",expectedUpdatedAt);
    body.set("voiceTranscriptionIds", JSON.stringify(voiceTranscriptionIds));
    files.forEach((file) => body.append("files", file));
    return request<PendingMutationResponse>(
      `/conversations/${conversationId}/pending-prompts/${promptId}`, { method: "PUT", body }, { timeoutMs: files.length ? COMPOSER_UPLOAD_TIMEOUT_MS : COMPOSER_REQUEST_TIMEOUT_MS },
    );
  },
  deletePendingPrompt: (conversationId: string, promptId: string, expectedUpdatedAt?: string) => request<void>(
    `/conversations/${conversationId}/pending-prompts/${promptId}`, { method: "DELETE", body: JSON.stringify({ expectedUpdatedAt }) }, { timeoutMs: COMPOSER_REQUEST_TIMEOUT_MS },
  ),
  choiceSession: (jobId: string) => request<{ token: string; replies: Array<{id:string;content:string}> }>(`/jobs/${jobId}/choice-session`),
  replyFinalChoice: (conversationId: string, jobId: string, messageId: string, question: number, option: string) =>
    request<{ message: Message }>(`/conversations/${conversationId}/final-choice`, {
      method: "POST", body: JSON.stringify({ jobId, messageId, question, option }),
    }),
  replyChoice: (jobId: string, seq: number, question: number, option: string, token: string) => request<{ message: Message }>(`/jobs/${jobId}/choice`, { method: "POST", body: JSON.stringify({ seq, question, option, token }) }),
  steerPendingPrompt: async (conversationId: string, promptId: string, intent: PendingAction, expectedSteerVersion: number) => {
    if (intent?.action !== "steer" || ("targetJobId" in intent && !intent.targetJobId)
        || ("targetPendingId" in intent && (!intent.targetPendingId || !intent.targetSlotAt || intent.targetPendingId === promptId)))
      throw new Error("引导目标已变化，请核对原会话后再试。");
    const receipt = await request<{ ok: true; mode: "steer" | "deferred"; pendingPrompt?: PendingPrompt }>(
      `/conversations/${conversationId}/pending-prompts/${promptId}/steer`, { method: "POST", keepalive: true,
        body: JSON.stringify({ ...intent, expectedSteerVersion }) }, { timeoutMs: COMPOSER_REQUEST_TIMEOUT_MS },
    );
    if (!receipt?.ok || (receipt.mode !== "steer" && receipt.mode !== "deferred") ||
        (receipt.pendingPrompt && (receipt.pendingPrompt.id !== promptId || receipt.pendingPrompt.conversation_id !== conversationId)))
      throw new Error("引导回执未确认，请先核对本会话，避免重复发送。");
    return receipt;
  },
  cancelJob: (id: string) => request<{ ok: true }>(`/jobs/${id}/cancel`, { method: "POST" }),
  filePreview: (id: string, signal?: AbortSignal) => request<FilePreviewMetadata>(
    `/files/${encodeURIComponent(id)}/preview`, { signal },
  ),
  readerFileManifest: async (id: string, signal?: AbortSignal): Promise<ReaderManifest> => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const body = await request<ReaderManifest | { code?: string; restoring?: boolean; error?: string }>(
        `/reader/files/${encodeURIComponent(id)}/manifest`, { signal }, { allowStatuses: [202] },
      );
      if (body && typeof body === "object" && "source" in body && body.source?.format) return body as ReaderManifest;
      if (isReaderRetryBody(body) && (body.restoring || body.code === "READER_RESTORE_IN_PROGRESS")) {
        await waitForReaderRetry(signal, 1_000);
        continue;
      }
      throw new ApiError("阅读资源清单无效。", 202);
    }
    throw new ApiError("阅读资源仍在恢复，请稍后重试。", 202);
  },
  readerManifest: async (versionId: string, signal?: AbortSignal): Promise<ReaderManifest> => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const body = await request<ReaderManifest | { code?: string; restoring?: boolean; error?: string }>(
        `/reader/versions/${encodeURIComponent(versionId)}/manifest`, { signal }, { allowStatuses: [202] },
      );
      if (body && typeof body === "object" && "source" in body && body.source?.format) return body as ReaderManifest;
      if (isReaderRetryBody(body) && (body.restoring || body.code === "READER_RESTORE_IN_PROGRESS")) {
        await waitForReaderRetry(signal, 1_000);
        continue;
      }
      throw new ApiError("阅读资源清单无效。", 202);
    }
    throw new ApiError("阅读资源仍在恢复，请稍后重试。", 202);
  },
  readerUnit: async (versionId: string, unitId: string, signal?: AbortSignal): Promise<ReaderUnitResponse> => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const body = await request<ReaderUnitResponse | { code?: string; restoring?: boolean; error?: string }>(
        `/reader/versions/${encodeURIComponent(versionId)}/units/${encodeURIComponent(unitId)}`, { signal }, { allowStatuses: [202] },
      );
      if (body && typeof body === "object" && "unit" in body && "content" in body) return body as ReaderUnitResponse;
      if (isReaderRetryBody(body) && (body.restoring || body.code === "READER_RESTORE_IN_PROGRESS")) {
        await waitForReaderRetry(signal, 1_000);
        continue;
      }
      throw new ApiError("阅读单元暂不可用。", 202);
    }
    throw new ApiError("阅读单元仍在处理中，请稍后重试。", 202);
  },
  readerProgress: (versionId: string, signal?: AbortSignal) => request<{ progress: ReaderProgress | null }>(
    `/reader/versions/${encodeURIComponent(versionId)}/progress`, { signal },
  ),
  saveReaderProgress: (versionId: string, unitId: string | null, position: Record<string, unknown>) => request<{ progress: ReaderProgress }>(
    `/reader/versions/${encodeURIComponent(versionId)}/progress`, { method: "PUT", body: JSON.stringify({ unitId, position }) },
  ),
  readerAnnotations: (versionId: string, signal?: AbortSignal) => request<{ annotations: ReaderAnnotation[] }>(
    `/reader/versions/${encodeURIComponent(versionId)}/annotations`, { signal },
  ),
  createReaderAnnotation: (versionId: string, input: { unitId: string | null; type: "highlight" | "note"; quoteText: string; noteText?: string | null; color?: string; locator: Record<string, unknown> }) => request<{ annotation: ReaderAnnotation }>(
    `/reader/versions/${encodeURIComponent(versionId)}/annotations`, { method: "POST", body: JSON.stringify(input) },
  ),
  updateReaderAnnotation: (id: string, input: { noteText?: string; color?: string }) => request<{ annotation: ReaderAnnotation }>(
    `/reader/annotations/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) },
  ),
  deleteReaderAnnotation: (id: string) => request<void>(`/reader/annotations/${encodeURIComponent(id)}`, { method: "DELETE" }),
  fileShare: (id: string) => request<FileShareMetadata>(`/files/${encodeURIComponent(id)}/share`),
  restoreSharedFile: (id: string, signal?:AbortSignal) => request<FileShareMetadata & { restoring: boolean }>(`/files/${encodeURIComponent(id)}/restore`, { method: "POST", signal }, { allowStatuses: [202] }),
  fileStorageProgress: (id:string,publicView=false,signal?:AbortSignal)=>request<RestoreProgress>(`/files/${encodeURIComponent(id)}/storage-progress${publicView?'/public':''}`,{signal}),
  conversationStorageProgress:(id:string,signal?:AbortSignal)=>request<RestoreProgress>(`/conversations/${encodeURIComponent(id)}/storage-progress`,{signal}),
  restoreConversationStorage:(id:string)=>request<{restoring:boolean}>(`/conversations/${encodeURIComponent(id)}/restore`,{method:'POST'},{allowStatuses:[202]}),
  redeliverPresentation: (id: string, presentation_mode: "reader" | "web") => request<FileShareMetadata>(`/files/${encodeURIComponent(id)}/presentation-version`, { method: "POST", body: JSON.stringify({ presentation_mode }) }),
  webSession: async (id: string, publicView: boolean, signal?: AbortSignal): Promise<{ title: string; ticket: string; src: string }> => {
    for (let attempt = 0; attempt < 180; attempt++) {
      const result = await request<{ title?: string; ticket?: string; src?: string; restoring?: boolean }>(`/files/${encodeURIComponent(id)}/web-session${publicView ? "/public" : ""}`, { signal }, { allowStatuses: [202] });
      if (result.ticket && result.src) return { title: result.title || "交互网页", ticket: result.ticket, src: result.src };
      if (!result.restoring) throw new Error("网页版本不可用。");
      await waitForReaderRetry(signal, 1000);
    }
    throw new Error("仍在从阿里云盘恢复，请稍后重新打开。");
  },
  enableFileShare: (id: string) => request<{ share: FileShareState }>(
    `/files/${encodeURIComponent(id)}/share`, { method: "POST" },
  ),
  disableFileShare: (id: string) => request<{ share: FileShareState }>(
    `/files/${encodeURIComponent(id)}/share`, { method: "DELETE" },
  ),
  publicShares: () => request<{ shares: ManagedPublicShare[] }>("/public-shares"),
  publicFilePreview: async (id: string, viewId: string, signal?: AbortSignal):Promise<PublicFilePreview> => {
    for(let attempt=0;attempt<180;attempt++){
      const body=await request<PublicFilePreview|{restoring:boolean}>(`/files/${encodeURIComponent(id)}/preview/public`,{signal,headers:{'X-Codex-View-ID':viewId}},{allowStatuses:[202]});
      if('file' in body)return body;
      if(!body.restoring)break;
      await waitForReaderRetry(signal,1000);
    }
    throw new Error('文件仍在恢复，请稍后重新打开。');
  },
  verifyPublicFileShare: async (id: string, signal?: AbortSignal) => {
    const response = await fetch(`${BASE_PATH}/api/files/${encodeURIComponent(id)}/preview/public`, {
      method: "HEAD", credentials: "same-origin", cache: "no-store", signal,
    });
    if (!response.ok) throw new Error("公开分享已到期、关闭或文件不存在。");
  },
  fileText: async (file: WorkFile, signal?: AbortSignal) => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const body = await request<{ content?: string; restoring?: boolean }>(
        `/files/${encodeURIComponent(file.id)}/preview/content`, { signal }, { allowStatuses: [202] },
      );
      if (typeof body.content === "string") return body.content;
      if (!body.restoring) throw new Error("正文暂时无法读取，请稍后重新打开。");
      await waitForReaderRetry(signal, 1_000);
    }
    throw new Error("原文件仍在恢复，请稍后重试。");
  },
};

export type RestoreProgress = {state:'idle'|'queued'|'restoring'|'complete'|'error';stage:string;percent:number|null;estimated:boolean;updatedAt:number;error:string|null};

export function fileUrl(file: WorkFile, download = false): string {
  return `${BASE_PATH}/api/files/${file.id}${download ? "?download=1" : ""}`;
}

export function fileThumbnailUrl(file: WorkFile): string {
  return `${BASE_PATH}/api/files/${file.id}/thumbnail`;
}
