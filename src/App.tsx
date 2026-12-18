import { browserStorage } from "./browser-storage";
import {draftReceipt, sameDraftFiles, type DraftReceipt} from "./draft-submit";
import { RemoteResult } from "./RemoteResult";
import { rememberDraft, forgetDraft, recoverDraft, draftAfterEdit, markDraftWrite, matchesDraftWrite, draftConflict, keepDraftConflict, discardDraftConflict, type DraftText } from "./conversation/tab-draft";
import { AgentSelectionQueue } from "./conversation/agentSelectionQueue";
import { bindOpeningVoiceDraft } from "./conversation/voice-draft-store";
import { forgetOpeningDraft, readOpeningDraft, writeOpeningDraft } from "./conversation/openingDraft";
import { DraftAttachmentLabel, DraftImagePreview, type DraftAttachment } from "./conversation/DraftImagePreview";
import { replyStatusDescription, parseReplyStatus } from "../server/reply-status";
import { ReplyStatusLink } from "./reply-status-label";
import {CallPreview,openCallPreview} from './call-preview';
import {ClaudeUsagePanel} from './claude-usage-panel';
import { FinalChoices } from "./FinalChoices";
import { ProcessChoices } from "./ProcessChoices";
import { instance, BrandIcon } from "./instance";
import {ConversationVoiceProvider,ConversationVoiceWorkspace,ConversationCallControl,useConversationCallActive} from './conversation-voice';
import { DotEntry, DotProvider, DotLedgerMenuItem } from "./dot";
import { contextUsageForModel, hasMultipleEngines, modelMenuOptions, modelReasoningOptions, pendingPromptActionMode, reasoningForModel } from "./agent-model-options";
import { AntigravityUsagePanel, clearAntigravityUsageSnapshots } from "./antigravity-usage-panel";
import { TransientNotice, useNoticeState } from "./transient-notice";
import { JudgmentWorkspace, JudgmentSidebar } from "./judgments";
import { isTransientRestoreBlock } from "./conversation-restore-state";
import { WebPresentation } from "./web-presentation";
import { FileShareDialog } from "./file-share-dialog";
import {FileRestoreStatus,ConversationRestoreStatus,RestoreDownloadButton} from "./storage-restore-progress";
import { ExtensionsSidebar } from './extensions-sidebar';
import { OpportunityWorkspace } from "./opportunities";
import { OpportunitySidebar } from "./opportunity-sidebar";
import { RecurringSidebar } from "./recurring-sidebar";
import { WorkspaceLoadBoundary } from "./workspace-load-boundary";
import type { RecurringTask } from "./recurring-types";
import { NodeTransfersDialog } from "./node-transfers-dialog";
import { FeatureSelectionProvider, useFeatureSelection } from "./feature-selection-context";
import { FeatureSelectionDialog } from "./feature-selection-dialog";
import type { FeatureSelection } from "./feature-selection";
import { ParaSidebar, ParaWorkspace, NewProjectChoice, ParaConversationProjectsDialog, ParaCollectButton } from "./para";
import { DeploymentStatusPanel, deploymentPhaseIsActive } from "./deployment-progress";
import { createContext, useContext, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ClipboardEvent, type CSSProperties, type Dispatch, type DragEvent, type FormEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Archive, ArrowUp, AudioLines, BookOpen, Bot, Check, ChevronDown, CircleAlert, Clock, Download, Eye, File as FileIcon, FileImage, FileText, Folder, FolderArchive, FolderOpen, Gauge, HardDrive,
  Copy, CornerUpLeft, GripVertical, KeyRound, LayoutDashboard, LoaderCircle, LogOut, Menu, Mic, Minus, Monitor, MonitorUp, Moon, MoreHorizontal, Paperclip, Pause, Pencil, Pin, PinOff, Play, Plus, RefreshCw, RotateCcw, Search, Settings2, Share2, Square, SquarePen, Sun,
  Trash2, X,
} from "lucide-react";
import { TranscriptionProviderDialog } from "./transcription-provider-setting";
import { api, ApiError, BASE_PATH, fileThumbnailUrl, fileUrl, isApiErrorStatus, resumableUploadEndpoint, resumableUploadHeaders, setCsrf, type AgentOptions, type ComposerDraft, type Conversation, type ConversationActivity, type ConversationDetail, type ConversationPage, type DeploymentPhase, type Executor, type FileShareState, type Job, type JobEvent, type MaintenancePhase, type PendingPrompt, type Project, type ProjectDirectoryPage, type ReaderAnnotation, type ReasoningEffort, type RemoteWorkerBootstrap, type Session, type SystemStatus, type WakePlan, type WorkFile } from "./api";
import { filePreviewIdFromPath, filePreviewUrl, fileReaderKind, isBrowserPreviewable, isLocalMarkdownUrl, publicFilePreviewIdFromPath, remoteMessageFileReferences, resolveMessageFileLink } from "./file-links";
import { sanitizeAgentMarkdown } from "./agent-content";
import { chooseComposerPrimaryAction } from "./composer-action";
import { chooseSelectedConversation, mergeJobEvents, voiceDeliveryLabel, voiceDeliveryProgress } from "./recovery";
import { conversationLocation, readConversationLocation } from "./conversation-location";
import { resolveAccountIdentity } from "./account-identity";
import { accountSelectionStorageKeys, chooseSelectedProject, clearLegacySelectionStorage, readStoredSelection, writeStoredSelection } from "./account-selection-storage";
import { CHAT_FONT_SIZE_DEFAULT, CHAT_FONT_SIZE_MAX, CHAT_FONT_SIZE_MIN, normalizeChatFontSize } from "./chat-font-size";
import { observeMessageLayout, resolveScrollFollow } from "./scroll-follow";
import { applyThemePreference, GUEST_READER_THEME_PREFERENCE_KEY, readStoredThemePreference, resolveTheme, THEME_PREFERENCE_KEY, type ResolvedTheme, type ThemePreference } from "./theme";
import { ASK_AGENT_SELECTION_MAX_CHARS, normalizeAskAgentSelection, visibleSelectionBounds } from "./ask-agent-selection";
import { mergeMessagePages, preservePrependedScrollTop, resolveUnreadScrollTarget } from "./message-history";
import { useAsyncMarkdownMath } from "./markdown-math";
import { buildProcessJournal, isNarrativeActivity } from "./process-journal";
import { resolveProcessStatus } from "./process-status";
import { conversationWaitingLabel } from "./conversation-waiting";
import { buildSubagentActivity, subagentStatusLabel, type SubagentActivitySummary, type SubagentView } from "./subagent-activity";
import { resetProjectConversationPage } from "./project-conversation-page";
import { formatContextUsage, formatRolloutBytes, ROLLOUT_WARNING_BYTES, shouldWarnAboutRollout } from "./rollout-capacity";
import { conversationProjectMoveBlockReason, type ConversationProjectDrag } from "./conversation-project-move";
import { formatRemoteWorkerCapacity } from "./remote-worker-capacity";
import { recoverBrowserSession } from "./session-recovery";
import { usePageTitle } from "./page-title";
import { mergeConversationMatches, removeConversationFromPage, retainSelectedConversation, sortConversationsByActivity } from "./conversation-search";
import { buildHandoffFirstTurn, CONTEXT_HANDOFF_PROMPT, latestContextHandoff } from "./context-handoff";
import { PersonalMemoryDialog } from "./personal-memory-dialog";
import { VoiceLexiconDialog } from "./voice-lexicon-dialog";
import { PublicSharesDialog } from "./public-shares-dialog";
import { watchClientUpdate } from "./client-update";
import { canApplyDeferredInstanceReload } from "./reload-protection";
import { AccountAuthDialog } from "./account-auth-dialog";
import { DisplaySettingsDialog } from "./display-settings-dialog";
import { ProjectSkillsDialog } from "./project-skills-dialog";
import { ReaderAskBubble, ReaderSelectionAction, useReaderSelection } from "./reader-ask";
import { ReaderAnnotationPanel, ReaderNoteEditor, type ReaderAnnotationAnchor } from "./reader/ReaderAnnotations";
import { applyReaderTextHighlights, markReaderRange, readerAnnotationIdForRange, readerAnnotationMatchesAnchor, selectReaderAnnotation } from "./reader/annotation-dom";
import { captureReaderTextAnchor, readerTextAnchorsEqual } from "./reader/selection-anchor";
import type { ReaderSelection } from "./reader-ask";
import { handleReaderLinkClick, ReaderBackLink } from "./reader/navigation";
import { FileReaderLayout, preparedReaderDocument, useOutlineState } from "./reader/LegacyReader";
import { ConversationVoicePanel } from "./conversation/ConversationVoiceInput";
import { PendingVoiceStatus, VoiceTranscriptionStatus, type RetryVoice } from "./conversation/VoiceRecovery";
import { guideFor, pendingDestination, usePendingAction,
  type PendingDestination, type SubmitPendingAction } from "./conversation/pending-target";
import { useConversationState } from "./conversation/useConversationState";
import { mergeVoiceParts } from "./voice-edit-caret";
import { useVoiceInput, VOICE_INPUT_LIMIT_MS } from "./conversation/useVoiceInput";
import type { PendingAction } from "./api";
import type { VoiceInputContext } from "./conversation/useVoiceInput";
import type { VoiceUploadOptions } from "./api";
import { ExecutionLabel } from "./conversation/ExecutionLabel";
import { ConversationMessageList } from "./conversation/ConversationMessageList";
import { ConversationComposerReference } from "./conversation/ConversationComposer";
import { SettingMenu } from "./conversation/SettingMenu";
import { formatConversationFullDateTime as formatFullDateTime, formatConversationMessageDateTime as formatMessageDateTime } from "./conversation/conversation-format";

// Keep the PDF/EPUB reader out of the initial application graph. The module
// (and its PDF.js dynamic dependency) is fetched only after a private preview
// has resolved to one of those formats. HTML/Markdown continue to use the
// lightweight legacy adapter without pulling the paginated reader code.
const RecurringWorkspace = lazy(() => import("./recurring-tasks").then(module => ({ default: module.RecurringWorkspace })));
const LazyReaderDocument = lazy(() => import("./reader/ReaderDocument").then(({ ReaderDocument }) => ({ default: ReaderDocument })));

const SIDEBAR_WIDTH_KEY = "cww:sidebar-width";
const SIDEBAR_WIDTH_DEFAULT = 280;
const SIDEBAR_WIDTH_MIN = 220;
const SIDEBAR_WIDTH_MAX = 520;
const CONVERSATION_PAGE_SIZE = 20;
const PROJECT_CONVERSATION_PAGE_SIZE = 5;
const BODY_SEARCH_RESULT_LIMIT = 100;
const MAINTENANCE_QUEUE_GUIDANCE = "系统正在维护，任务已保存到等待队列，维护完成后将自动开始。";
const COMPOSER_DRAFT_SAVE_DELAY_MS = 1_500;
const SEARCH_VOICE_LONG_PRESS_DELAY_MS = 650;
const SEARCH_VOICE_LONG_PRESS_MOVE_TOLERANCE_PX = 12;
const READER_POSITION_SAVE_DELAY_MS = 2_000;
const READER_POSITION_SAVE_INTERVAL_MS = 5_000;
const READER_POSITION_RESTORE_ATTEMPTS = 10;
const FILE_READER_MAX_BYTES = 100 * 1024 * 1024;
const RESUMABLE_UPLOAD_THRESHOLD_BYTES = 64 * 1024 * 1024;
const RESUMABLE_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const HOST_ROOT_ACCOUNT_ID = "00000000-0000-4000-8000-000000000010";
const NEW_REMOTE_WORKER_OPTION = "__new_remote_worker__";

async function loadReaderAnnotationsWithRetry(versionId: string, signal: AbortSignal): Promise<{ annotations: ReaderAnnotation[] }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await api.readerAnnotations(versionId, signal);
    } catch (reason) {
      lastError = reason;
      if (signal.aborted || attempt === 2) break;
      await new Promise<void>((resolve) => window.setTimeout(resolve, 180 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("标注同步失败");
}

type DraftSaveState = "idle" | "unsaved" | "saving" | "saved" | "error";
type DraftUpload = { id: string; name: string; file: File; resumable: boolean; progress: number; status: "uploading" | "retrying" | "paused" | "error" };
type ProjectSearchState = {
  query: string;
  titleOffset: number;
  titleHasMore: boolean;
  bodyOffset: number;
  bodyHasMore: boolean;
};
type TusUploadClient = import("tus-js-client").Upload;
type CachedComposerDraft = { content: string; quoteExcerpt: string; composerDraft: ComposerDraft | null };
type DropPlacement = "before" | "after";
type ConversationDrag = ConversationProjectDrag & { pinned: boolean };
type ConversationProjectDropTarget = { projectId: string; allowed: boolean; reason: string | null };
type TouchDrag =
  | { kind: "project"; sourceId: string; targetId?: string; placement?: DropPlacement }
  | {
      kind: "conversation";
      sourceId: string;
      projectId: string;
      pinned: boolean;
      title: string;
      projectMoveBlocked: boolean;
      targetKind?: "conversation" | "project";
      targetId?: string;
      targetProjectId?: string;
      placement?: DropPlacement;
    };

function normalizedMaintenancePhase(phase: MaintenancePhase | undefined, maintenance: boolean | undefined): MaintenancePhase {
  return phase ?? (maintenance ? "active" : "idle");
}

function maintenanceStatusLabel(phase: MaintenancePhase, status: SystemStatus | null): string {
  if (phase === "active") return "维护中";
  if (phase !== "preparing") return "";
  const wait = status?.maintenanceWait;
  if (wait?.stalled) return "准备维护：任务可能停滞";
  if (wait?.taskTitle) return `准备维护：等待 ${wait.taskTitle}`;
  if (wait?.runningJobs) return `准备维护：等待 ${wait.runningJobs} 个任务`;
  return "准备维护";
}

function normalizeSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(value)));
}

function readStoredSidebarWidth(): number {
  try {
    const stored = browserStorage.getItem(SIDEBAR_WIDTH_KEY);
    return stored === null ? SIDEBAR_WIDTH_DEFAULT : normalizeSidebarWidth(Number(stored));
  } catch {
    return SIDEBAR_WIDTH_DEFAULT;
  }
}

function moveRelative<T extends { id: string }>(items: T[], id: string, targetId: string, placement: DropPlacement): T[] {
  if (id === targetId) return items;
  const moving = items.find((item) => item.id === id);
  if (!moving) return items;
  const next = items.filter((item) => item.id !== id);
  const targetIndex = next.findIndex((item) => item.id === targetId);
  if (targetIndex < 0) return items;
  next.splice(targetIndex + (placement === "after" ? 1 : 0), 0, moving);
  return next;
}

function dropPlacement(event: DragEvent<HTMLElement>): DropPlacement {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
}

function elementDropPlacement(element: HTMLElement, clientY: number): DropPlacement {
  const bounds = element.getBoundingClientRect();
  return clientY < bounds.top + bounds.height / 2 ? "before" : "after";
}

function projectDropPlacement(event: DragEvent<HTMLDivElement>): DropPlacement {
  const projectRow = event.currentTarget.querySelector<HTMLElement>(".project-row");
  return projectRow ? elementDropPlacement(projectRow, event.clientY) : dropPlacement(event);
}

function projectDisplayName(name: string, machineName: string, executorKind: Executor["kind"]): string {
  return executorKind === "remote_worker" ? `[${machineName}]${name}` : name;
}

function composerDraftSignature(content: string, quoteExcerpt: string): string {
  return `${content}\u0000${quoteExcerpt}`;
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => readStoredThemePreference());
  const [guestReaderThemePreference, setGuestReaderThemePreference] = useState<ThemePreference>(() => readStoredThemePreference(browserStorage, GUEST_READER_THEME_PREFERENCE_KEY));
  const [systemPrefersDark, setSystemPrefersDark] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  const publicPreviewFileId = publicFilePreviewIdFromPath(window.location.pathname);
  const previewFileId = publicPreviewFileId ? null : filePreviewIdFromPath(window.location.pathname);
  const expireSession = useCallback(() => {
    setCsrf();
    setSession({ authenticated: false });
  }, []);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const update = (event: MediaQueryListEvent) => setSystemPrefersDark(event.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const effectiveThemePreference = publicPreviewFileId ? guestReaderThemePreference : themePreference;
  useEffect(() => {
    applyThemePreference(effectiveThemePreference, systemPrefersDark);
    try {
      browserStorage.setItem(publicPreviewFileId ? GUEST_READER_THEME_PREFERENCE_KEY : THEME_PREFERENCE_KEY, effectiveThemePreference);
    } catch { /* Browser privacy settings may disable storage. */ }
  }, [effectiveThemePreference, publicPreviewFileId, systemPrefersDark]);

  const resolvedTheme = resolveTheme(effectiveThemePreference, systemPrefersDark);

  useEffect(() => {
    if (publicPreviewFileId) return;
    const controller = new AbortController();
    recoverBrowserSession(api.session, { signal: controller.signal }).then((value) => {
      setCsrf(value.csrfToken);
      setSession(value);
      setLoading(false);
    }).catch((error) => {
      if (!(error instanceof DOMException && error.name === "AbortError")) console.error("Session recovery failed", error);
    });
    return () => controller.abort();
  }, [publicPreviewFileId]);

  if (publicPreviewFileId) return <PublicFilePreviewPage key={publicPreviewFileId} fileId={publicPreviewFileId} resolvedTheme={resolvedTheme} themePreference={guestReaderThemePreference} onThemePreferenceChange={setGuestReaderThemePreference} />;
  if (loading) return <div className="boot"><div className="brand-mark"><BrandIcon size={20} /></div><LoaderCircle className="spin" /><span>正在恢复登录状态…</span></div>;
  if (!session?.authenticated) return <Login onLogin={(value) => { setCsrf(value.csrfToken); setSession(value); }} />;
  if (!session.accountId) return <div className="boot"><div className="brand-mark"><BrandIcon size={20} /></div><span>账号信息不完整，请刷新后重新登录。</span></div>;
  if (previewFileId) return <FeatureSelectionProvider key={session.accountId} initial={session.features}><FilePreviewPage key={previewFileId} fileId={previewFileId} userInitials={resolveAccountIdentity(session).initials} onSessionExpired={expireSession} resolvedTheme={resolvedTheme} themePreference={themePreference} onThemePreferenceChange={setThemePreference} /></FeatureSelectionProvider>;
  return <FeatureSelectionProvider key={session.accountId} initial={session.features}><Workspace key={session.accountId} session={session} onLogout={() => { setCsrf(); setSession({ authenticated: false }); }} themePreference={themePreference} onThemePreferenceChange={setThemePreference} /></FeatureSelectionProvider>;
}

function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault(); setError(""); setBusy(true);
    try { onLogin(await api.login(username, password)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "登录失败"); }
    finally { setBusy(false); }
  }

  return <main className="login-page">
    <section className="login-card">
      <div className="brand-mark large"><BrandIcon size={25} /></div>
      <div className="login-heading"><h1>{instance.productName}</h1><p>{instance.loginHint}</p></div>
      <form onSubmit={submit}>
        <label>用户名<input autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <label>密码<input autoComplete="current-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error && <div className="form-error">{error}</div>}
        <button className="primary-button" disabled={busy}>{busy ? <LoaderCircle className="spin" size={18} /> : "登录"}</button>
      </form>
      <p className="privacy-note">{instance.privacyNote}</p>
    </section>
  </main>;
}

function ReaderSelectionLayer({ rootRef, scopeKey, annotations, onAsk, onHighlight, onRemoveHighlight, onNote }: {
  rootRef: RefObject<HTMLElement | null>;
  scopeKey?: string;
  annotations?: ReaderAnnotation[];
  onAsk: (selection: ReaderSelection) => void;
  onHighlight?: (selection: ReaderSelection) => void;
  onRemoveHighlight?: (annotation: ReaderAnnotation, selection?: ReaderSelection) => void;
  onNote?: (selection: ReaderSelection) => void;
}) {
  const selection = useReaderSelection(rootRef, scopeKey);
  const annotationId = selection?.range ? readerAnnotationIdForRange(selection.range) : null;
  const selectedText = selection ? normalizeAskAgentSelection(selection.text) : "";
  const anchor = selection?.anchor;
  const existingHighlight = annotationId
    ? annotations?.find((annotation) => annotation.id === annotationId && annotation.type === "highlight")
    : anchor
      ? annotations?.find((annotation) => annotation.type === "highlight" && readerAnnotationMatchesAnchor(annotation, anchor))
      : annotations?.find((annotation) => annotation.type === "highlight" && normalizeAskAgentSelection(annotation.quote_text) === selectedText);
  const toggleHighlight = existingHighlight && onRemoveHighlight
    ? (current: ReaderSelection) => onRemoveHighlight(existingHighlight, current)
    : onHighlight;
  return selection ? <ReaderSelectionAction selection={selection} onAsk={() => onAsk(selection)} onHighlight={toggleHighlight} onNote={onNote} highlighted={Boolean(existingHighlight)} /> : null;
}

function ReaderSettingsMenu({ file, share, download, themePreference, onThemePreferenceChange, onShareChange }: {
  file: Pick<WorkFile, "id" | "original_name" | "mime_type">;
  share: FileShareState | null;
  download: string | null;
  themePreference: ThemePreference;
  onThemePreferenceChange: (preference: ThemePreference) => void;
  onShareChange: (share: FileShareState) => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [presentationOpen, setPresentationOpen] = useState(false);

  useEffect(() => {
    const closeOutside = (event: globalThis.PointerEvent) => {
      if (menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) menu.current.open = false;
    };
    const closeEscape = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape" && menu.current?.open) menu.current.open = false; };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => { document.removeEventListener("pointerdown", closeOutside); document.removeEventListener("keydown", closeEscape); };
  }, []);

  return <><details ref={menu} className="file-reader-settings-menu">
    <summary className="file-reader-settings-button" title="阅读器设置" aria-label="阅读器设置" aria-haspopup="menu"><Settings2 size={18} /></summary>
    <div className="file-reader-settings-popover" role="menu" aria-label="阅读器设置选项">
      {download && fileReaderKind(file) === "html" && <button className="file-reader-settings-item file-reader-web-action" type="button" role="menuitem" onClick={() => { if (menu.current) { menu.current.open = false; menu.current.querySelector("summary")?.focus(); } setPresentationOpen(true); }}><Play size={16} /><span>以交互网页打开</span></button>}
      {download && <ParaCollectButton fileId={file.id} menuItem onOpen={() => { if (menu.current) menu.current.open = false; }} />}
      {download && <RestoreDownloadButton file={file} className="file-reader-settings-item"><Download size={15}/><span>下载</span></RestoreDownloadButton>}
      {download && <div className="file-reader-settings-divider" />}
      <div className="file-reader-theme-label">颜色模式</div>
      <div className="file-reader-theme-options" role="group" aria-label="颜色模式">
        <button type="button" aria-label="使用浅色模式" aria-pressed={themePreference === "light"} className={themePreference === "light" ? "selected" : ""} onClick={() => onThemePreferenceChange("light")}><Sun size={14} /><span>浅色</span></button>
        <button type="button" aria-label="使用深色模式" aria-pressed={themePreference === "dark"} className={themePreference === "dark" ? "selected" : ""} onClick={() => onThemePreferenceChange("dark")}><Moon size={14} /><span>深色</span></button>
        <button type="button" aria-label="外观跟随系统" aria-pressed={themePreference === "system"} className={themePreference === "system" ? "selected" : ""} onClick={() => onThemePreferenceChange("system")}><Monitor size={14} /><span>系统</span></button>
      </div>
    </div>
  </details>{presentationOpen && <FileShareDialog fileId={file.id} intent="open-web" onClose={() => setPresentationOpen(false)} />}</>;
}

function FilePreviewPage({ fileId, userInitials, onSessionExpired, resolvedTheme, themePreference, onThemePreferenceChange }: { fileId: string; userInitials: string; onSessionExpired: () => void; resolvedTheme: ResolvedTheme; themePreference: ThemePreference; onThemePreferenceChange: (preference: ThemePreference) => void }) {
  const [file, setFile] = useState<WorkFile | null>(null);
  const [conversation, setConversation] = useState<import("./api").FilePreviewMetadata["conversation"] | null>(null);
  const [conversationActivity, setConversationActivity] = useState<import("./api").ConversationActivity | null>(null);
  const [share, setShare] = useState<FileShareState | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [readerManifest, setReaderManifest] = useState<import("./api").ReaderManifest | null>(null);
  const [readerDocumentTitle, setReaderDocumentTitle] = useState<string | null>(null);
  const [readerAnnotations, setReaderAnnotations] = useState<ReaderAnnotation[]>([]);
  const [readerAnnotationsReady, setReaderAnnotationsReady] = useState(false);
  const [readerAnnotationSyncError, setReaderAnnotationSyncError] = useState("");
  const [activeReaderAnnotationId, setActiveReaderAnnotationId] = useState<string | null>(null);
  const [activeReaderAnnotationAnchor, setActiveReaderAnnotationAnchor] = useState<ReaderAnnotationAnchor | null>(null);
  const [readerNoteSelection, setReaderNoteSelection] = useState<ReaderSelection | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [askOpen, setAskOpen] = useState(false);
  const [askClosing, setAskClosing] = useState(false);
  const [askQuote, setAskQuote] = useState("");
  const [askSelection, setAskSelection] = useState<ReaderSelection | null>(null);
  const readerBodyRef = useRef<HTMLElement>(null);
  const askCloseTimerRef = useRef<number | null>(null);
  const readerKind = file ? fileReaderKind(file) : null;
  const prepared = useMemo(() => preparedReaderDocument(file, content, resolvedTheme), [file, content, resolvedTheme]);
  const outline = useOutlineState(prepared);
  usePageTitle(!error ? prepared.title || readerDocumentTitle || readerManifest?.source.title || file?.original_name : null);

  function openReaderAsk(selection: ReaderSelection) {
    if (askCloseTimerRef.current !== null) window.clearTimeout(askCloseTimerRef.current);
    setAskSelection(selection);
    setAskQuote(normalizeAskAgentSelection(selection.text).slice(0, ASK_AGENT_SELECTION_MAX_CHARS + 1));
    setAskClosing(false); setAskOpen(true);
  }

  function askReaderAnnotation(annotation: ReaderAnnotation) {
    if (askCloseTimerRef.current !== null) window.clearTimeout(askCloseTimerRef.current);
    // An annotation can be in a pruned/off-screen PDF page or EPUB unit. The
    // quote is still a complete, durable Agent context even when its DOM mark
    // is not currently mounted, so asking from the panel must not depend on a
    // successful visual re-selection.
    setAskSelection(null);
    setAskQuote(normalizeAskAgentSelection(annotation.quote_text).slice(0, ASK_AGENT_SELECTION_MAX_CHARS + 1));
    setAskClosing(false); setAskOpen(true);
  }

  function clearReaderSelectionIfUnchanged(selection: ReaderSelection): void {
    const current = window.getSelection();
    if (!current || current.rangeCount === 0) return;
    // The annotation request is asynchronous. Do not clear a newer selection
    // the user made while the save was in flight. Boundary-node identity is
    // insufficient here: applying a mark can split/replace those text nodes
    // while preserving the same durable reader anchor.
    try {
      const live = current.getRangeAt(0);
      const root = readerBodyRef.current;
      if (selection.anchor && root) {
        const liveAnchor = captureReaderTextAnchor(root, live);
        if (!liveAnchor || !readerTextAnchorsEqual(liveAnchor, selection.anchor)) return;
      } else if (selection.range) {
        const saved = selection.range;
        const sameRange = live.startContainer === saved.startContainer
          && live.startOffset === saved.startOffset
          && live.endContainer === saved.endContainer
          && live.endOffset === saved.endOffset;
        if (!sameRange) return;
      } else if (normalizeAskAgentSelection(live.toString()) !== normalizeAskAgentSelection(selection.text)) return;
    } catch { return; }
    current.removeAllRanges();
  }

  function readerSelectionLocator(selection: ReaderSelection): Record<string, unknown> {
    const anchor = selection.anchor;
    return {
      unitId: selection.unitId ?? anchor?.unitId ?? null,
      page: selection.page ?? anchor?.page ?? null,
      rects: selection.rects ?? [],
      quote: selection.text,
      ...(anchor ? {
        startOffset: anchor.startOffset,
        endOffset: anchor.endOffset,
        textLength: anchor.textLength,
      } : {}),
    };
  }

  function applyReaderHighlight(selection: ReaderSelection): void {
    if (!readerManifest) return;
    void (async () => {
      try {
        const result = await api.createReaderAnnotation(readerManifest.version.id, {
          unitId: selection.unitId ?? selection.anchor?.unitId ?? null, type: "highlight", quoteText: selection.text,
          noteText: null, color: "orange", locator: readerSelectionLocator(selection),
        });
        setReaderAnnotations((current) => [...current, result.annotation]);
        const range = selection.range;
        if (range && !range.collapsed) {
          markReaderRange(range, result.annotation.id, result.annotation.color, result.annotation.type);
          clearReaderSelectionIfUnchanged(selection);
        }
      } catch (reason) { window.alert(reason instanceof Error ? reason.message : "保存标记失败。"); }
    })();
  }

  function applyReaderNote(selection: ReaderSelection): void {
    if (readerManifest) setReaderNoteSelection(selection);
  }

  function saveReaderNote(selection: ReaderSelection, note: string): void {
    if (!readerManifest || !note.trim()) return;
    void api.createReaderAnnotation(readerManifest.version.id, {
      unitId: selection.unitId ?? selection.anchor?.unitId ?? null, type: "note", quoteText: selection.text,
      noteText: note, color: "orange", locator: readerSelectionLocator(selection),
    }).then((result) => {
      setReaderAnnotations((current) => [...current, result.annotation]);
      if (selection.range && !selection.range.collapsed) {
        markReaderRange(selection.range, result.annotation.id, result.annotation.color, result.annotation.type);
        clearReaderSelectionIfUnchanged(selection);
      }
      setReaderNoteSelection(null);
    }).catch((reason) => window.alert(reason instanceof Error ? reason.message : "保存备注失败。"));
  }

  function focusReaderAnnotation(annotation: ReaderAnnotation, anchor?: ReaderAnnotationAnchor): void {
    setActiveReaderAnnotationId(annotation.id);
    setActiveReaderAnnotationAnchor(anchor ?? null);
    const root = readerBodyRef.current;
    if (root) selectReaderAnnotation(root, annotation.id);
  }

  function deleteReaderAnnotation(annotation: ReaderAnnotation): void {
    if (!window.confirm("删除这条标注？")) return;
    void api.deleteReaderAnnotation(annotation.id).then(() => {
      setReaderAnnotations((current) => current.filter((item) => item.id !== annotation.id));
      setActiveReaderAnnotationId((current) => current === annotation.id ? null : current);
      setActiveReaderAnnotationAnchor((current) => current && activeReaderAnnotationId === annotation.id ? null : current);
    }).catch((reason) => window.alert(reason instanceof Error ? reason.message : "删除标注失败。"));
  }

  function removeReaderHighlight(annotation: ReaderAnnotation, selection?: ReaderSelection): void {
    if (selection) clearReaderSelectionIfUnchanged(selection);
    void api.deleteReaderAnnotation(annotation.id).then(() => {
      setReaderAnnotations((current) => current.filter((item) => item.id !== annotation.id));
      setActiveReaderAnnotationId((current) => current === annotation.id ? null : current);
      setActiveReaderAnnotationAnchor((current) => current && activeReaderAnnotationId === annotation.id ? null : current);
    }).catch((reason) => window.alert(reason instanceof Error ? reason.message : "取消标记失败。"));
  }

  function closeReaderAsk() {
    if (!askOpen || askClosing) return;
    setAskClosing(true);
    askCloseTimerRef.current = window.setTimeout(() => { askCloseTimerRef.current = null; setAskOpen(false); setAskClosing(false); }, 230);
  }

  useEffect(() => () => {
    if (askCloseTimerRef.current !== null) window.clearTimeout(askCloseTimerRef.current);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(""); setReaderAnnotationSyncError(""); setContent(null); setReaderManifest(null); setReaderAnnotations([]); setReaderAnnotationsReady(false); setActiveReaderAnnotationId(null); setActiveReaderAnnotationAnchor(null); setReaderNoteSelection(null); setAskSelection(null);
    void (async () => {
      try {
        const metadata = await api.filePreview(fileId, controller.signal);
        if (controller.signal.aborted) return;
        setFile(metadata.file); setConversation(metadata.conversation); setShare(metadata.share);
        if (metadata.file.presentation_mode === "web") { setLoading(false); return; }
        setConversationActivity({
          conversationStatus: metadata.conversation.status,
          externalStatus: metadata.conversation.external_status,
          hasUnreadResult: Boolean(metadata.conversation.has_unread_result),
          hasPendingWork: Boolean(metadata.conversation.has_pending_work),
          activeJob: null,
          latestJob: null,
          jobEvents: [],
          remoteTurnId: null,
          remoteActivities: [],
        });
        if (!fileReaderKind(metadata.file)) { setError("这个文件不支持站内阅读，请下载后打开。"); return; }
        if (metadata.file.size > FILE_READER_MAX_BYTES) {
          setError(`文件大小为 ${formatSize(metadata.file.size)}，超过 ${formatSize(FILE_READER_MAX_BYTES)} 的在线阅读上限，请直接下载。`); return;
        }
        const kind = fileReaderKind(metadata.file);
        const isText = kind === "markdown" || kind === "html";
        const loadReadingMetadata = async () => {
          let manifestReady = false;
          try {
            const manifest = await api.readerFileManifest(metadata.file.id, controller.signal);
            if (controller.signal.aborted) return;
            setReaderManifest(manifest);
            manifestReady = true;
            if (!isText) setLoading(false);
            const annotations = await loadReaderAnnotationsWithRetry(manifest.version.id, controller.signal);
            if (controller.signal.aborted) return;
            setReaderAnnotations(annotations.annotations);
            setReaderAnnotationsReady(true);
          } catch (reason) {
            if (controller.signal.aborted) return;
            const message = reason instanceof Error ? reason.message : "阅读信息读取失败";
            if (message === "请先登录。") { setError(message); onSessionExpired(); }
            else if (isText || manifestReady) setReaderAnnotationSyncError("标注暂时未同步，请稍后重新打开此文件重试。");
            else setError(message);
            if (!isText) setLoading(false);
          }
        };
        // Text is independently readable while its manifest/annotations sync.
        if (isText) {
          void loadReadingMetadata();
          const text = await api.fileText(metadata.file, controller.signal);
          if (!controller.signal.aborted) setContent(text);
        } else await loadReadingMetadata();
      } catch (reason) {
        if (controller.signal.aborted) return;
        const message = reason instanceof Error ? reason.message : "文件读取失败";
        setError(message);
        if (message === "请先登录。") onSessionExpired();
      } finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [fileId, onSessionExpired]);

  useEffect(() => {
    const conversationId = conversation?.id;
    if (!conversationId) return;
    let stopped = false;
    const refreshActivity = async () => {
      try {
        const activity = await api.conversationActivity(conversationId);
        if (!stopped) setConversationActivity(activity);
      } catch { /* The reader remains usable during a transient status request failure. */ }
    };
    void refreshActivity();
    const interval = window.setInterval(() => void refreshActivity(), 2_500);
    return () => { stopped = true; window.clearInterval(interval); };
  }, [conversation?.id]);

  useEffect(() => {
    if (!readerManifest || !content || (readerManifest.source.format !== "markdown" && readerManifest.source.format !== "html")) return;
    const root = readerBodyRef.current;
    if (!root) return;
    // React commits the reader shell and the browser lays out the stitched
    // HTML in separate turns. Replay once per frame for a short bounded
    // window, plus one delayed pass, so annotations arriving with the
    // manifest cannot lose a race with innerHTML/layout initialization.
    let cancelled = false;
    let frame: number | null = null;
    let attempts = 0;
    let selectionPending = false;
    const replay = () => {
      if (cancelled) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.anchorNode && root.contains(selection.anchorNode)) {
        // Annotation synchronization may now finish after reading has begun.
        // Wait for native selection to end before splitting its text nodes.
        selectionPending = true;
        return;
      }
      selectionPending = false;
      applyReaderTextHighlights(root, readerAnnotations);
      attempts += 1;
      if (attempts < 4) frame = window.requestAnimationFrame(replay);
    };
    frame = window.requestAnimationFrame(replay);
    const delayed = window.setTimeout(replay, 180);
    const selectionChanged = () => { if (selectionPending) replay(); };
    document.addEventListener("selectionchange", selectionChanged);
    return () => { cancelled = true; if (frame !== null) window.cancelAnimationFrame(frame); window.clearTimeout(delayed); document.removeEventListener("selectionchange", selectionChanged); };
  }, [content, prepared.content, readerAnnotations, readerManifest]);

  useEffect(() => {
    if (!readerManifest || (readerManifest.source.format !== "markdown" && readerManifest.source.format !== "html")) return;
    const root = readerBodyRef.current;
    if (!root) return;
    const handleAnnotationClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const mark = target.closest<HTMLElement>("mark.reader-local-highlight[data-reader-annotation]");
      if (!mark || !root.contains(mark)) return;
      const annotation = readerAnnotations.find((item) => item.id === mark.dataset.readerAnnotation);
      if (!annotation) return;
      const rect = mark.getBoundingClientRect();
      if (annotation.type === "note") focusReaderAnnotation(annotation, { left: (rect.left + rect.right) / 2, top: rect.bottom + 8 });
      else {
        setActiveReaderAnnotationId(null);
        setActiveReaderAnnotationAnchor(null);
        selectReaderAnnotation(root, annotation.id);
      }
    };
    root.addEventListener("click", handleAnnotationClick);
    return () => root.removeEventListener("click", handleAnnotationClick);
  }, [readerAnnotations, readerManifest]);

  useEffect(() => {
    if (activeReaderAnnotationId && !readerAnnotations.some((annotation) => annotation.id === activeReaderAnnotationId)) {
      setActiveReaderAnnotationId(null);
      setActiveReaderAnnotationAnchor(null);
    }
  }, [activeReaderAnnotationId, readerAnnotations]);

  useEffect(() => {
    let checking = false;
    async function verifySession() {
      if (checking) return;
      checking = true;
      try {
        const current = await api.session();
        if (!current.authenticated) { setContent(null); setFile(null); onSessionExpired(); }
      } catch { /* A transient network failure must not clear an otherwise valid reader. */ }
      finally { checking = false; }
    }
    const verifyVisibleSession = () => { if (!document.hidden) void verifySession(); };
    const interval = window.setInterval(() => void verifySession(), 60_000);
    window.addEventListener("focus", verifyVisibleSession);
    document.addEventListener("visibilitychange", verifyVisibleSession);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", verifyVisibleSession);
      document.removeEventListener("visibilitychange", verifyVisibleSession);
    };
  }, [onSessionExpired]);

  const download = file ? fileUrl(file, true) : "";
  const taskRunning = Boolean(conversationActivity?.activeJob || conversationActivity?.externalStatus === "running" || conversationActivity?.conversationStatus === "running");
  const hasUnreadResult = Boolean(conversationActivity?.hasUnreadResult || conversation?.has_unread_result);
  if (file?.presentation_mode === "web") return <WebPresentation fileId={fileId} />;

  return <main className={`file-preview-page ${readerKind ?? ""}`}>
    <header className="file-preview-header">
      <div className="file-preview-header-start">
        <ReaderBackLink />
        {conversation && <button type="button" className={`file-reader-ask-launcher${askOpen ? " active" : ""}`} onClick={() => { if (askClosing) return; if (askOpen) closeReaderAsk(); else { setAskClosing(false); setAskOpen(true); } }} title={askOpen ? "收起询问 Agent" : "返回询问 Agent"} aria-label={askOpen ? "收起询问 Agent" : "返回询问 Agent"} aria-pressed={askOpen}><Bot size={17} />{taskRunning ? <LoaderCircle className="spin" size={10} /> : hasUnreadResult ? <i className="unread" /> : null}</button>}
        {outline.hasOutline && <button className={`file-preview-toc-toggle${outline.open ? " active" : ""}`} type="button" title={outline.open ? "收起文章目录" : "打开文章目录"} aria-label={outline.open ? "收起文章目录" : "打开文章目录"} aria-expanded={outline.open} aria-controls="file-reader-outline" onClick={() => outline.setOpen((value) => !value)}><Menu size={18} /></button>}
      </div>
      <div className="file-preview-title"><strong>{file?.original_name || "正在读取文件…"}</strong></div>
      <div className="file-preview-actions">
        {file && <ReaderSettingsMenu file={file} share={share} download={download} themePreference={themePreference} onThemePreferenceChange={onThemePreferenceChange} onShareChange={setShare} />}
      </div>
    </header>
    <section ref={readerBodyRef} className="file-preview-body">
      {loading && <div className="file-preview-state"><FileRestoreStatus fileId={fileId}/></div>}
      {!loading && error && <div className="file-preview-state error"><FileText size={28} /><strong>暂时无法在线阅读</strong><p>{error}</p>{file && <RestoreDownloadButton file={file}>下载原文件</RestoreDownloadButton>}</div>}
      {!loading && !error && readerAnnotationSyncError && <div className="reader-inline-error" role="alert">{readerAnnotationSyncError}</div>}
      {!loading && !error && readerManifest && file && (readerManifest.source.format === "pdf" || readerManifest.source.format === "epub") && <Suspense fallback={<div className="reader-document-loading"><LoaderCircle className="spin" size={24} />正在加载分页阅读器…</div>}><LazyReaderDocument manifest={readerManifest} onTitleChange={setReaderDocumentTitle} annotations={readerAnnotations} onDeleteAnnotation={deleteReaderAnnotation} onSelectAnnotation={focusReaderAnnotation} onAskAnnotation={askReaderAnnotation} /></Suspense>}
      {!loading && !error && content !== null && file && (readerKind === "markdown" || readerKind === "html") && <FileReaderLayout file={file} content={content} prepared={prepared} tocOpen={outline.open} activeAnchor={outline.activeAnchor} onSelect={outline.select} onActiveAnchorChange={outline.updateFromScroll} navigationToken={outline.navigationToken} />}
      {!loading && !error && readerManifest && (readerManifest.source.format === "markdown" || readerManifest.source.format === "html") && <ReaderAnnotationPanel annotations={readerAnnotations} onDelete={deleteReaderAnnotation} onSelect={focusReaderAnnotation} onAsk={askReaderAnnotation} activeAnnotationId={activeReaderAnnotationId} anchor={activeReaderAnnotationAnchor} onClose={() => { setActiveReaderAnnotationId(null); setActiveReaderAnnotationAnchor(null); }} />}
      <ReaderSelectionLayer rootRef={readerBodyRef} scopeKey={file?.id ?? ""} annotations={readerAnnotations} onAsk={openReaderAsk} onHighlight={readerAnnotationsReady ? applyReaderHighlight : undefined} onRemoveHighlight={removeReaderHighlight} onNote={readerAnnotationsReady ? applyReaderNote : undefined} />
      {readerNoteSelection && <ReaderNoteEditor selection={readerNoteSelection} onClose={() => setReaderNoteSelection(null)} onSave={(note) => saveReaderNote(readerNoteSelection, note)} />}
      {conversation && (askOpen || askClosing) && <ReaderAskBubble conversationId={conversation.id} conversationTitle={conversation.title} quoteExcerpt={askQuote} quoteLabel={file ? `${file.original_name}${askSelection?.page ? ` · 第 ${askSelection.page} 页` : ""}` : undefined} userInitials={userInitials} open={askOpen || askClosing} closing={askClosing} onClose={closeReaderAsk} />}
    </section>
  </main>;
}

function PublicFilePreviewPage({ fileId, resolvedTheme, themePreference, onThemePreferenceChange }: { fileId: string; resolvedTheme: ResolvedTheme; themePreference: ThemePreference; onThemePreferenceChange: (preference: ThemePreference) => void }) {
  const viewId = useRef(globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const [file, setFile] = useState<Pick<WorkFile, "id" | "original_name" | "mime_type" | "size" | "kind" | "presentation_mode"> | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const readerKind = file ? fileReaderKind(file) : null;
  const prepared = useMemo(() => preparedReaderDocument(file, content, resolvedTheme), [file, content, resolvedTheme]);
  const outline = useOutlineState(prepared);
  usePageTitle(!error ? prepared.title || file?.original_name : null);

  useEffect(() => {
    const controller = new AbortController();
    void api.publicFilePreview(fileId, viewId.current, controller.signal)
      .then((preview) => { setFile(preview.file); setContent(preview.content); })
      .catch((reason) => setError(reason instanceof Error ? reason.message : "公开文件读取失败"))
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [fileId]);

  useEffect(() => {
    let checking = false;
    async function verify() {
      if (checking || !content) return;
      checking = true;
      try { await api.verifyPublicFileShare(fileId); }
      catch (reason) { setContent(null); setError(reason instanceof Error ? reason.message : "公开分享已关闭。"); }
      finally { checking = false; }
    }
    const verifyVisible = () => { if (!document.hidden) void verify(); };
    const interval = window.setInterval(() => void verify(), 60_000);
    window.addEventListener("focus", verifyVisible);
    document.addEventListener("visibilitychange", verifyVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", verifyVisible);
      document.removeEventListener("visibilitychange", verifyVisible);
    };
  }, [content, fileId]);

  if (file?.presentation_mode === "web") return <WebPresentation fileId={fileId} publicView />;

  return <main className={`file-preview-page public ${readerKind ?? ""}`}>
    <header className="file-preview-header public">
      <div className="file-preview-header-start">
        <ReaderBackLink />
        {outline.hasOutline && <button className={`file-preview-toc-toggle${outline.open ? " active" : ""}`} type="button" title={outline.open ? "收起文章目录" : "打开文章目录"} aria-label={outline.open ? "收起文章目录" : "打开文章目录"} aria-expanded={outline.open} aria-controls="file-reader-outline" onClick={() => outline.setOpen((value) => !value)}><Menu size={18} /></button>}
      </div>
      <div className="file-preview-title"><strong>{file?.original_name || "公开文件"}</strong></div>
      <div className="file-preview-actions">
        {file && <ReaderSettingsMenu file={file} share={null} download={null} themePreference={themePreference} onThemePreferenceChange={onThemePreferenceChange} onShareChange={() => undefined} />}
      </div>
    </header>
    <section className="file-preview-body">
      {loading && <div className="file-preview-state"><FileRestoreStatus fileId={fileId} publicView/></div>}
      {!loading && error && <div className="file-preview-state error"><FileText size={28} /><strong>暂时无法在线阅读</strong><p>{error}</p></div>}
      {!loading && !error && content !== null && file && <FileReaderLayout file={file} content={content} prepared={prepared} tocOpen={outline.open} activeAnchor={outline.activeAnchor} onSelect={outline.select} onActiveAnchorChange={outline.updateFromScroll} navigationToken={outline.navigationToken} />}
    </section>
  </main>;
}

type SearchVoiceBatch = {
  clips: Array<{ text?: string; error?: string }>;
  completed: number;
};

type SearchVoiceInputProps = {
  query: string;
  projectId?: string | null;
  disabled?: boolean;
  onClear: () => void;
  onTranscript: (text: string) => void;
};

function SearchVoiceInput({ query, projectId, disabled = false, onClear, onTranscript }: SearchVoiceInputProps) {
  const [voiceState, setVoiceState] = useState<"idle" | "starting" | "recording">("idle");
  const [voiceElapsed, setVoiceElapsed] = useState(0);
  const [voiceError, setVoiceError] = useState("");
  const [longPressArmed, setLongPressArmed] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const animationRef = useRef<number | null>(null);
  const durationTimerRef = useRef<number | null>(null);
  const recordingLimitRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const acquiringRef = useRef<object | null>(null);
  const batchRef = useRef<SearchVoiceBatch | null>(null);
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const waveformRef = useRef<HTMLCanvasElement>(null);
  const queryRef = useRef(query);
  const pressTimerRef = useRef<number | null>(null);
  const pressPointerRef = useRef<{ pointerId: number; startX: number; startY: number; triggered: boolean } | null>(null);
  const releaseAfterLongPressRef = useRef(false);
  const skipClickRef = useRef(false);
  queryRef.current = query;

  function releaseAudio() {
    if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
    if (durationTimerRef.current !== null) window.clearInterval(durationTimerRef.current);
    if (recordingLimitRef.current !== null) window.clearTimeout(recordingLimitRef.current);
    animationRef.current = null; durationTimerRef.current = null; recordingLimitRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    void audioContextRef.current?.close().catch(() => undefined);
    audioContextRef.current = null;
  }

  function drawWaveform(analyser: AnalyserNode) {
    const canvas = waveformRef.current;
    if (canvas) {
      const values = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(values);
      const context = canvas.getContext("2d");
      if (context) {
        const width = Math.max(1, canvas.clientWidth * window.devicePixelRatio);
        const height = Math.max(1, canvas.clientHeight * window.devicePixelRatio);
        if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
        context.clearRect(0, 0, width, height);
        context.fillStyle = "#f0aa3c";
        const bars = 24; const gap = 2 * window.devicePixelRatio; const barWidth = Math.max(2, (width - gap * (bars - 1)) / bars);
        for (let index = 0; index < bars; index += 1) {
          const sample = values[Math.floor(index * values.length / bars)] / 255;
          const barHeight = Math.max(3 * window.devicePixelRatio, sample * height * .9);
          context.beginPath();
          context.roundRect(index * (barWidth + gap), (height - barHeight) / 2, barWidth, barHeight, barWidth / 2);
          context.fill();
        }
      }
    }
    animationRef.current = requestAnimationFrame(() => drawWaveform(analyser));
  }

  async function startRecording() {
    if (disabled || acquiringRef.current || recorderRef.current) return;
    setVoiceError("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setVoiceError("当前浏览器不支持录音，请改用最新版 Chrome、Edge 或 Safari。");
      return;
    }
    const request = {};
    acquiringRef.current = request;
    releaseAfterLongPressRef.current = false;
    setVoiceState("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (acquiringRef.current !== request) { stream.getTracks().forEach((track) => track.stop()); return; }
      streamRef.current = stream;
      const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
      const mimeType = candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? "";
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = recorder; chunksRef.current = [];
      recorder.ondataavailable = (event) => { if (recorderRef.current === recorder && event.data.size > 0) chunksRef.current.push(event.data); };
      recorder.onerror = () => {
        if (recorderRef.current !== recorder) return;
        cancelRecording(); setVoiceError("录音中断，请检查麦克风权限后重试。");
      };
      recorder.onstop = () => {
        if (recorderRef.current === recorder) void processRecording(recorder.mimeType || mimeType || "audio/webm");
      };
      recorder.start(250);
      setVoiceElapsed(0); setVoiceState("recording");
      const startedAt = Date.now();
      durationTimerRef.current = window.setInterval(() => setVoiceElapsed(Math.floor((Date.now() - startedAt) / 1000)), 250);
      recordingLimitRef.current = window.setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, 5 * 60 * 1000);
      const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioContextClass) {
        try {
          const audioContext = new AudioContextClass(); audioContextRef.current = audioContext;
          const analyser = audioContext.createAnalyser(); analyser.fftSize = 128; analyser.smoothingTimeConstant = .76;
          audioContext.createMediaStreamSource(stream).connect(analyser); drawWaveform(analyser);
        } catch { /* Recording still works without a waveform. */ }
      }
      acquiringRef.current = null;
      if (releaseAfterLongPressRef.current) finishRecording();
    } catch (reason) {
      if (acquiringRef.current !== request) return;
      cancelRecording();
      const denied = reason instanceof DOMException && ["NotAllowedError", "PermissionDeniedError"].includes(reason.name);
      setVoiceError(denied ? "请允许浏览器使用麦克风，然后再试一次。" : "无法开始录音，请检查麦克风是否可用。");
    }
  }

  function finishRecording() {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }

  function abandonRecording() {
    acquiringRef.current = null;
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder?.state === "recording") recorder.stop();
    releaseAudio(); chunksRef.current = [];
  }

  function cancelRecording() {
    abandonRecording();
    setVoiceState("idle"); setVoiceElapsed(0);
  }

  function clearSearch() {
    batchRef.current = null;
    setProgress(null); clearPress(); cancelRecording();
    setVoiceError(""); onClear();
  }

  async function processRecording(mimeType: string) {
    releaseAudio(); recorderRef.current = null;
    setVoiceState("idle"); setVoiceElapsed(0);
    const blob = new Blob(chunksRef.current, { type: mimeType }); chunksRef.current = [];
    if (blob.size === 0) { setVoiceError("没有录到声音，请重新录制。"); return; }
    const extension = mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp4") ? "mp4" : "webm";
    // Requests may finish out of order. Preserve clip order and append to the
    // latest typed query once, so a partial batch cannot trigger a stale search.
    const batch = batchRef.current ??= { clips: [], completed: 0 };
    const clip: SearchVoiceBatch["clips"][number] = {};
    batch.clips.push(clip);
    setProgress({ completed: batch.completed, total: batch.clips.length });
    try {
      const result = await api.transcribeAudio(blob, `search-recording.${extension}`, {
        projectId: projectId ?? undefined,
        draftText: queryRef.current,
        purpose: "search",
      });
      clip.text = result.text.trim();
      if (!clip.text) clip.error = "没有识别到关键词，请重新录制。";
    } catch (reason) {
      clip.error = reason instanceof Error ? reason.message : "语音识别失败，请重试。";
    }
    if (batchRef.current !== batch) return;
    batch.completed++;
    if (batch.completed < batch.clips.length) {
      setProgress({ completed: batch.completed, total: batch.clips.length });
      return;
    }
    batchRef.current = null;
    setProgress(null);
    const words = batch.clips.map((part) => part.text).filter(Boolean).join(" ");
    const failure = batch.clips.find((part) => part.error);
    if (failure?.error) setVoiceError(failure.error);
    if (words) onTranscript(words);
  }

  function clearPress(pointerId?: number) {
    if (pressTimerRef.current !== null) window.clearTimeout(pressTimerRef.current);
    pressTimerRef.current = null;
    const pointer = pressPointerRef.current;
    if (pointer && (pointerId === undefined || pointer.pointerId === pointerId)) pressPointerRef.current = null;
    setLongPressArmed(false);
  }

  function beginPress(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.pointerType !== "touch" || !event.isPrimary || disabled || voiceState !== "idle") return;
    clearPress();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
    pressPointerRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, triggered: false };
    setLongPressArmed(true);
    pressTimerRef.current = window.setTimeout(() => {
      const pointer = pressPointerRef.current;
      if (!pointer || pointer.pointerId !== event.pointerId) return;
      pointer.triggered = true; setLongPressArmed(false); void startRecording();
    }, SEARCH_VOICE_LONG_PRESS_DELAY_MS);
  }

  function movePress(event: ReactPointerEvent<HTMLButtonElement>) {
    const pointer = pressPointerRef.current;
    if (!pointer || pointer.pointerId !== event.pointerId || pointer.triggered) return;
    if (Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY) > SEARCH_VOICE_LONG_PRESS_MOVE_TOLERANCE_PX) clearPress(event.pointerId);
  }

  function endPress(event: ReactPointerEvent<HTMLButtonElement>) {
    const pointer = pressPointerRef.current;
    if (!pointer || pointer.pointerId !== event.pointerId) return;
    const triggered = pointer.triggered;
    clearPress(event.pointerId); skipClickRef.current = true;
    if (triggered) {
      if (recorderRef.current) finishRecording(); else if (acquiringRef.current) releaseAfterLongPressRef.current = true;
    } else if (voiceState === "idle") void startRecording();
    window.setTimeout(() => { skipClickRef.current = false; }, 0);
  }

  function handleClick() {
    if (skipClickRef.current || voiceState === "starting") return;
    if (voiceState === "recording") finishRecording(); else void startRecording();
  }

  function cancelPress() {
    if (pressPointerRef.current?.triggered) cancelRecording();
    clearPress();
  }

  useEffect(() => {
    window.addEventListener("blur", cancelPress); document.addEventListener("visibilitychange", cancelPress);
    return () => { window.removeEventListener("blur", cancelPress); document.removeEventListener("visibilitychange", cancelPress); };
  }, []);
  useLayoutEffect(() => () => {
    batchRef.current = null;
    if (pressTimerRef.current !== null) window.clearTimeout(pressTimerRef.current);
    abandonRecording();
  }, []);

  return <>
    {(query.length > 0 || progress) && <button type="button" className="search-clear-button" onClick={clearSearch} title="清空搜索" aria-label="清空搜索"><X size={17} /></button>}
    <button type="button" className={`search-mic-button ${voiceState !== "idle" ? "active" : ""} ${longPressArmed ? "long-press-armed" : ""}`}
      onClick={handleClick} onPointerDown={beginPress} onPointerMove={movePress} onPointerUp={endPress} onPointerCancel={cancelPress}
      onContextMenu={(event) => event.preventDefault()} disabled={disabled && voiceState === "idle"}
      title={voiceState === "recording" ? "停止并搜索" : "语音搜索（长按说话）"} aria-label={voiceState === "recording" ? "停止并搜索" : "语音搜索"}>
      {voiceState === "recording" ? <Square size={15} fill="currentColor" /> : voiceState === "starting" ? <LoaderCircle className="spin" size={16} /> : <Mic size={17} />}
    </button>
    {voiceState === "recording" ? <div className="search-voice-panel recording">
      <button type="button" className="search-voice-cancel" onClick={cancelRecording} title="取消录音" aria-label="取消录音"><X size={13} /></button>
      <canvas ref={waveformRef} aria-label="实时音量波形" /><time>{formatVoiceDuration(voiceElapsed)}</time>
      <button type="button" className="search-voice-stop" onClick={finishRecording} title="停止并搜索" aria-label="停止并搜索"><Square size={10} fill="currentColor" /></button>
    </div> : progress && <div className="search-voice-panel transcribing" role="status">
      <LoaderCircle className="spin" size={15} /><span>正在识别语音关键词{progress.total > 1 ? ` ${progress.completed}/${progress.total}` : "…"}</span>
    </div>}
    {voiceError && <div className="search-voice-error" role="alert"><span>{voiceError}</span><button type="button" onClick={() => setVoiceError("")} aria-label="关闭语音搜索错误"><X size={12} /></button></div>}
  </>;
}

function Workspace({ session, onLogout, themePreference, onThemePreferenceChange }: { session: Session; onLogout: () => void; themePreference: ThemePreference; onThemePreferenceChange: (preference: ThemePreference) => void }) {
  const { features, applyFeatures } = useFeatureSelection();
  const [featureSelectionOpen, setFeatureSelectionOpen] = useState(false);
  const closeFeatureSelection = useCallback(() => setFeatureSelectionOpen(false), []);
  const selectionStorageKeys = useMemo(() => accountSelectionStorageKeys(session.accountId!), [session.accountId]);
  const savedProjectIdRef = useRef(readStoredSelection(browserStorage, selectionStorageKeys.project));
  const savedConversationIdRef = useRef(readStoredSelection(browserStorage, selectionStorageKeys.conversation));
  const [conversationRoute, setConversationRoute] = useState(() => ({ ...readConversationLocation(window.location.href), fromHistory: false }));
  const resolvingLinkRef = useRef(conversationRoute.explicit);
  const linkGenerationRef = useRef(0);
  const explicitConversationRef = useRef<string | null>(conversationRoute.id);
  const lastLocationRef = useRef(window.location.href);
  const locationInitializedRef = useRef(false);
  const [conversationLinkError, setConversationLinkError] = useState("");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [projectConversationPages, setProjectConversationPages] = useState<Record<string, ConversationPage>>({});
  const [projectPageFailed, setProjectPageFailed] = useState<Record<string, boolean>>({});
  const [projectPageLoading, setProjectPageLoading] = useState<Record<string, boolean>>({});
  const [projectBodySearchLoading, setProjectBodySearchLoading] = useState<Record<string, boolean>>({});
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [searchProjectCollapse, setSearchProjectCollapse] = useState<{ query: string; values: Record<string, boolean> }>({ query: "", values: {} });
  const searchProjectCollapseRef = useRef(searchProjectCollapse);
  const [conversationTotal, setConversationTotal] = useState(0);
  const [conversationHasMore, setConversationHasMore] = useState(false);
  const [conversationListLoading, setConversationListLoading] = useState(false);
  const [conversationBodySearchLoading, setConversationBodySearchLoading] = useState(false);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [createTypeOpen, setCreateTypeOpen] = useState(false);
  const [judgmentVisible, setJudgmentVisible] = useState(false);
  const [judgmentId, setJudgmentId] = useState<string|null>(null);
  const judgmentDirty = useRef(false);
  const markJudgmentDirty = useCallback((dirty:boolean) => { judgmentDirty.current=dirty; },[]);
  function openJudgments(id?:string) {
    if(!leaveRecurring() || !features.judgmentBook)return;
    setParaVisible(false); setOpportunityVisible(false); setJudgmentVisible(true); setSidebarOpen(false);
    if(id!==undefined)setJudgmentId(id);
  }
  useEffect(()=>{if(!features.judgmentBook)setJudgmentVisible(false);},[features.judgmentBook]);
  const [opportunityVisible, setOpportunityVisible] = useState(false);
  const opportunityLocationKey = `codex-web:${session.accountId}:opportunity-topic`;
  const [opportunityTopic, setOpportunityTopic] = useState(() => { try { return localStorage.getItem(opportunityLocationKey) || ""; } catch { return ""; } });
  const [opportunityCreate, setOpportunityCreate] = useState(false);
  useEffect(() => { try { localStorage.setItem(opportunityLocationKey, opportunityTopic); } catch { /* Private mode */ } }, [opportunityLocationKey, opportunityTopic]);
  const [opportunityNavigation, setOpportunityNavigation] = useState(0);
  function openOpportunities(topicId?: string, create = false) {
    if (!leaveRecurring() || !features.opportunityCards) return;
    setParaVisible(false); setOpportunityVisible(true); setSidebarOpen(false);
    if (topicId !== undefined) setOpportunityTopic(topicId);
    setOpportunityCreate(create);
    setOpportunityNavigation(n => n + 1);
  }
  useEffect(() => { if (!features.opportunityCards) { setOpportunityVisible(false); } }, [features.opportunityCards]);
  const kanbanLocationKey = `codex-web:${session.accountId}:kanban-location`;
  const [initialKanbanLocation] = useState(() => {
    try {
      const saved = JSON.parse(browserStorage.getItem(kanbanLocationKey) || "null");
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      return features.paraBoard && saved && typeof saved.board === "string" && uuid.test(saved.board)
        ? { board: saved.board as string, project: typeof saved.project === "string" && uuid.test(saved.project) ? saved.project as string : null } : null;
    } catch { return null; }
  });
  const [paraBoardId, setParaBoardId] = useState<string | null>(initialKanbanLocation?.board ?? null);
  const [paraProjectId, setParaProjectId] = useState<string | null>(initialKanbanLocation?.project ?? null);
  const [paraVisible, setParaVisible] = useState(Boolean(initialKanbanLocation) && !conversationRoute.explicit);
  useEffect(() => {
    try {
      if (features.paraBoard && paraVisible && paraBoardId) browserStorage.setItem(kanbanLocationKey, JSON.stringify({ board: paraBoardId, project: paraProjectId }));
      else browserStorage.removeItem(kanbanLocationKey);
    } catch { /* Private browsing may disallow local storage. */ }
  }, [kanbanLocationKey, features.paraBoard, paraVisible, paraBoardId, paraProjectId]);
  const [paraNavigation, setParaNavigation] = useState(0);
  const [linkedProjectsConversation, setLinkedProjectsConversation] = useState<Conversation | null>(null);
  function openPara(boardId: string, projectId: string | null = null) {
    if (!leaveRecurring()) return;
    if (!features.paraBoard) return;
    setParaBoardId(boardId); setParaProjectId(projectId); setParaNavigation(n => n + 1); setParaVisible(true); setOpportunityVisible(false); setSidebarOpen(false);
  }
  useEffect(() => {
    if (!features.paraBoard) {
      setParaVisible(false); setParaBoardId(null); setParaProjectId(null);
      setCreateTypeOpen(false); setLinkedProjectsConversation(null);
    }
  }, [features.paraBoard]);
  const [recurringTasks, setRecurringTasks] = useState<RecurringTask[]>([]);
  const [recurringLoading, setRecurringLoading] = useState(true);
  const [recurringError, setRecurringError] = useState("");
  const [recurringView, setRecurringView] = useState<{ projectId: string; taskId: string | null } | null>(null);
  const recurringDirty = useRef(false);
  const markRecurringDirty = useCallback((dirty: boolean) => { recurringDirty.current = dirty; }, []);
  function leaveRecurring() {
    if(judgmentDirty.current && !window.confirm("离开并放弃尚未保存的判断输入？"))return false;
    judgmentDirty.current=false;
    setJudgmentVisible(false);
    if (recurringDirty.current && !window.confirm("放弃周期任务尚未保存的修改？")) return false;
    dismissOpeningComposer();
    recurringDirty.current = false; setRecurringView(null);
    cancelConversationLink();
    return true;
  }
  function openRecurring(projectId: string, taskId: string | null) {
    if (recurringView?.projectId === projectId && recurringView.taskId === taskId) { setSidebarOpen(false); setProjectMenu(null); return; }
    if (!leaveRecurring()) return;
    setParaVisible(false); setOpportunityVisible(false); setRecurringView({ projectId, taskId }); setSidebarOpen(false); setProjectMenu(null);
  }
  const refreshRecurring = useCallback(async () => {
    try { setRecurringTasks((await api.recurringTasks()).tasks); setRecurringError(""); }
    catch (reason) { setRecurringError(reason instanceof Error ? reason.message : "定时任务读取失败"); throw reason; }
    finally { setRecurringLoading(false); }
  }, []);
  useEffect(() => {
    const load = () => { void refreshRecurring().catch(() => {}); };
    load(); const timer = window.setInterval(load, 15000); window.addEventListener("focus", load);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", load); };
  }, [refreshRecurring]);
  const [projectSkillsDialogProject, setProjectSkillsDialogProject] = useState<Project | null>(null);
  const [syncingProjects, setSyncingProjects] = useState<Record<string, boolean>>({});
  const [markingProjectsSeen, setMarkingProjectsSeen] = useState<Record<string, boolean>>({});
  const markingProjectsSeenRef = useRef(new Set<string>());
  const projectMenuPanelRef = useRef<HTMLDivElement>(null);
  const [projectMenu, setProjectMenu] = useState<{ projectId: string; top: number; left: number } | null>(null);
  const [projectSectionMenu, setProjectSectionMenu] = useState<{ top: number; left: number } | null>(null);
  const [taskMenu, setTaskMenu] = useState<{ conversationId: string; top: number; left: number } | null>(null);
  const [draggedProjectId, setDraggedProjectId] = useState<string | null>(null);
  const [projectDropTarget, setProjectDropTarget] = useState<{ id: string; placement: DropPlacement } | null>(null);
  const [draggedConversation, setDraggedConversation] = useState<ConversationDrag | null>(null);
  const [conversationDropTarget, setConversationDropTarget] = useState<{ id: string; placement: DropPlacement } | null>(null);
  const [conversationProjectDropTarget, setConversationProjectDropTarget] = useState<ConversationProjectDropTarget | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openingScope, setOpeningScope] = useState<string | null>(null);
  const openingScopeRef = useRef<string | null>(null);
  const composerSessionKeys = useRef(new Map<string, string>());
  const composerScope = selectedId ?? openingScope ?? `new:${activeProjectId ?? "default"}`;
  const [conversationSelectionReady, setConversationSelectionReady] = useState(false);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [conversationLoad, setConversationLoad] = useState<{ id: string; state: "loading" | "restoring" | "waiting" | "error" } | null>(null);
  const conversationPollRef = useRef<number | null>(null);
  useEffect(() => () => { if (conversationPollRef.current !== null) window.clearTimeout(conversationPollRef.current); }, []);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(readStoredSidebarWidth);
  const [query, setQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [input, setInput] = useConversationState(composerScope, "");
  const [askAgentQuote, setAskAgentQuote] = useConversationState(composerScope, "");
  const [files, setFiles] = useConversationState<File[]>(composerScope, []);
  const [composerDraft, setComposerDraft] = useConversationState<ComposerDraft | null>(composerScope, null);
  const [draftUploads, setDraftUploads] = useConversationState<DraftUpload[]>(composerScope, []);
  const [draftSaveState, setDraftSaveState] = useConversationState<DraftSaveState>(composerScope, "idle");
  const [maintenancePhase, setMaintenancePhase] = useState<MaintenancePhase>(() => normalizedMaintenancePhase(session.maintenancePhase, session.maintenance));
  const [maintenanceStatus, setMaintenanceStatus] = useState<SystemStatus | null>(null);
  const [voiceInputActive, setVoiceInputActive] = useState(false);
  const [realtimeVoiceActive, setRealtimeVoiceActive] = useState(false);
  const [voiceTransfers, setVoiceTransfers] = useState<Record<string, boolean>>({});
  const [editingPending, setEditingPending] = useConversationState<PendingPrompt | null>(composerScope, null);
  const [removedEditingFileIds, setRemovedEditingFileIds] = useConversationState<string[]>(composerScope, []);
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useConversationState(composerScope, false);
  const [composerErrorNotice, setComposerErrorNotice] = useConversationState(composerScope, { text: "", revision: 0 });
  const composerError = composerErrorNotice.text;
  const setComposerError = useCallback((text: string) => setComposerErrorNotice(current => ({ text, revision: current.revision + 1 })), [setComposerErrorNotice]);
  const [steering, setSteering] = useConversationState(composerScope, false);
  const steeringRef = useRef(new Set<string>());
  const [job, setJob] = useState<Job | null>(null);
  const [activities, setActivities] = useState<JobEvent[]>([]);
  const [activitiesLoading, setActivitiesLoading] = useState(false);
  const [error, setError, errorRevision] = useNoticeState();
  const [cleanupRetry, setCleanupRetry] = useState<Conversation | null>(null);
  const [notice, setNotice, noticeRevision] = useNoticeState();
  const [executorCatalogEpoch, setExecutorCatalogEpoch] = useState(0);
  const executorId = projects.find(project => project.id === activeProjectId)?.executor_id;
  const selectionScope = selectedId ? composerSessionKeys.current.get(selectedId) ?? selectedId : openingScope ?? JSON.stringify([composerScope, executorId]);
  // Opening the model menu refreshes the catalog. Keep the current node's
  // options usable during that refresh, never across node or composer changes.
  const catalogKey = JSON.stringify([selectionScope, activeProjectId, executorId]);
  const [catalog, setCatalog] = useState<{ key: string; options: AgentOptions } | null>(null);
  const agentOptions = catalog?.key === catalogKey ? catalog.options : null;
  const [, renderSelection] = useState(0);
  const [selections] = useState(() => new AgentSelectionQueue(() => renderSelection(value => value + 1)));
  const selectionSession = useRef(true);
  useLayoutEffect(() => {
    selectionSession.current = true;
    return () => { selectionSession.current = false; };
  }, []);
  const choice = selections.get(selectionScope);
  const selection = choice?.pending ?? choice?.confirmed;
  const selectedModel = selection?.model ?? "";
  const reasoningEffort = selection?.reasoningEffort ?? "";
  const selectionSaving = Boolean(choice?.pending);
  const [accountSettingsOpen, setAccountSettingsOpen] = useState(false);
  const [nodeTransfersOpen, setNodeTransfersOpen] = useState(false);
  const [transcriptionDialogOpen, setTranscriptionDialogOpen] = useState(false);
  const transcriptionTrigger = useRef<HTMLButtonElement>(null);
  const [displaySettingsDialogOpen, setDisplaySettingsDialogOpen] = useState(false);
  const [archivedDialogOpen, setArchivedDialogOpen] = useState(false);
  const [personalMemoryDialogOpen, setPersonalMemoryDialogOpen] = useState(false);
  const [voiceLexiconDialogOpen, setVoiceLexiconDialogOpen] = useState(false);
  const [publicSharesDialogOpen, setPublicSharesDialogOpen] = useState(false);
  const [accountAuthDialogOpen, setAccountAuthDialogOpen] = useState(false);
  const [wakeDialogConversation, setWakeDialogConversation] = useState<Conversation | null>(null);
  const [wakeDetailsConversation, setWakeDetailsConversation] = useState<Conversation | null>(null);
  const [chatFontSize, setChatFontSize] = useState(() => normalizeChatFontSize(session.chatFontSize, CHAT_FONT_SIZE_DEFAULT));
  const [fontSizeSaving, setFontSizeSaving] = useState(false);
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const messagesRef = useRef<HTMLDivElement>(null);
  const autoFollowRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const loadingOlderMessagesRef = useRef(false);
  const prependScrollRestoreRef = useRef<{ scrollTop: number; scrollHeight: number } | null>(null);
  const unreadScrollTargetRef = useRef<{ conversationId: string; messageId: string } | null>(null);
  const [conversationMenuOpen, setConversationMenuOpen] = useState(false);
  const conversationMenuRef = useRef<HTMLDetailsElement>(null);
  const workspaceHeaderRef = useRef<HTMLElement>(null);
  const rolloutWarningRef = useRef<HTMLDetailsElement>(null);
  const accountAreaRef = useRef<HTMLDivElement>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const connectedJobRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(selectedId);
  const retainedConversationRef = useRef<Conversation | null>(null);
  const retainedConversationNeedsNaturalPageRef = useRef<{ id: string; projectId: string } | null>(null);
  const editingPendingRef = useRef<PendingPrompt | null>(editingPending);
  const activeProjectIdRef = useRef<string | null>(activeProjectId);
  const projectConversationPagesRef = useRef(projectConversationPages);
  const pageQueryRef = useRef(query);
  const projectSearchStateRef = useRef<Record<string, ProjectSearchState>>({});
  const projectSearchGenerationRef = useRef(0);
  const collapsedProjectsRef = useRef(collapsedProjects);
  const projectCollapseSaveQueueRef = useRef(new Map<string, Promise<void>>());
  const projectPageGenerationRef = useRef<Record<string, number>>({});
  const projectPageRequestsRef = useRef(new Set<string>());
  const queryRef = useRef(query);
  const conversationLimitRef = useRef(CONVERSATION_PAGE_SIZE);
  const conversationListLoadingRef = useRef(false);
  const conversationsRef = useRef<Conversation[]>(conversations);
  const lastEventIdRef = useRef(0);
  const lastEventJobRef = useRef<string | null>(null);
  const inputRef = useRef(input);
  const askAgentQuoteRef = useRef(askAgentQuote);
  const composerDraftRef = useRef<ComposerDraft | null>(composerDraft);
  const draftUploadsRef = useRef<DraftUpload[]>(draftUploads);
  const removingDraftFilesRef = useRef(new Map<string,Set<string>>());
  const localDraftReceiptsRef = useRef(new Map<string,string>());
  const draftUploadControllersRef = useRef(new Map<string, AbortController>());
  const draftTusUploadsRef = useRef(new Map<string, TusUploadClient>());
  const cancelledDraftUploadIdsRef = useRef(new Set<string>());
  const draftLoadedConversationRef = useRef<string | null>(null);
  const draftCacheRef = useRef(new Map<string, CachedComposerDraft>());
  const draftSyncedSignaturesRef = useRef(new Map<string, string>());
  const [remoteConflict, setRemoteConflict] = useConversationState<ComposerDraft | null | undefined>(composerScope, undefined);
  const [conflictCopy, setConflictCopy] = useConversationState<(DraftText & {editing?:string; files?:File[]}) | undefined>(composerScope, undefined);
  const draftReadSequenceRef = useRef(0);
  const appliedDraftReadsRef = useRef(new Map<string, number>());
  const latestDraftJobRef = useRef(new Map<string, string|null>());
  const draftScopeFor = (conversation:string, editing?:string) => ({account:session.accountId!,conversation,editing});
  const draftMutationGenerationRef = useRef(new Map<string, number>());
  const composerMutationsRef = useRef(new Map<string, number>());
  const draftSaveTimerRef = useRef<number | null>(null);
  const draftSaveQueuesRef = useRef(new Map<string, Promise<void>>());
  const draftSaveQueue = (id: string) => draftSaveQueuesRef.current.get(id) ?? Promise.resolve();
  const touchDragRef = useRef<TouchDrag | null>(null);
  const sidebarResizeRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const executorCatalogTimesRef = useRef(new Map<string, string | null>());
  const maintenancePhaseRef = useRef(maintenancePhase);
  const deploymentPhaseRef = useRef<DeploymentPhase>("idle");
  const voiceInputActiveRef = useRef(false);
  const realtimeVoiceActiveRef = useRef(false);
  const handleRealtimeVoiceActivity = useCallback((active: boolean) => { realtimeVoiceActiveRef.current = active; setRealtimeVoiceActive(active); }, []);
  const conversationSelectionReadyRef = useRef(conversationRoute.explicit);
  const creatingConversationProjectsRef = useRef(new Map<string, {
    scope: string;
    request?: ReturnType<typeof api.createConversation>;
  }>());
  selectedIdRef.current = selectedId;
  editingPendingRef.current = editingPending;
  activeProjectIdRef.current = activeProjectId;
  projectConversationPagesRef.current = projectConversationPages;
  collapsedProjectsRef.current = collapsedProjects;
  searchProjectCollapseRef.current = searchProjectCollapse;
  function isProjectCollapsed(projectId: string) {
    return queryRef.current ? (searchProjectCollapseRef.current.query === queryRef.current && Boolean(searchProjectCollapseRef.current.values[projectId])) : Boolean(collapsedProjectsRef.current[projectId]);
  }
  queryRef.current = query;
  conversationsRef.current = conversations;
  inputRef.current = input;
  askAgentQuoteRef.current = askAgentQuote;
  composerDraftRef.current = composerDraft;
  draftUploadsRef.current = draftUploads;
  maintenancePhaseRef.current = maintenancePhase;

  useEffect(() => clearLegacySelectionStorage(browserStorage), []);

  useEffect(() => {
    try { browserStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth)); } catch { /* Browser privacy settings may disable storage. */ }
  }, [sidebarWidth]);

  useEffect(() => () => document.documentElement.classList.remove("sidebar-resizing"), []);

  useEffect(() => {
    const source = new EventSource(`${BASE_PATH}/api/system/events`);
    let stopped = false;
    let statusRefreshInFlight = false;
    let statusGeneration = 0;
    const update = watchClientUpdate(BASE_PATH, api.systemStatus, () => {
      const id=selectedIdRef.current;
      if (openingScopeRef.current || composerMutationsRef.current.size || draftSaveTimerRef.current !== null ||
        draftSaveQueuesRef.current.size || removingDraftFilesRef.current.size || maintenancePhaseRef.current !== 'idle' ||
        [...setConflictCopy.entries()].some(([,copy])=>copy?.files?.length)) return false;
      // Other tabs within the workspace can still own unsaved edits.
      for (const [key,draft] of draftCacheRef.current) {
        if (composerDraftSignature(draft.content,draft.quoteExcerpt)!==draftSyncedSignaturesRef.current.get(key)
            && (draft.content || draft.quoteExcerpt || draftSyncedSignaturesRef.current.has(key))) return false;
      }
      return canApplyDeferredInstanceReload({
        voiceActive: voiceInputActiveRef.current || realtimeVoiceActiveRef.current,
        submitting: [...setSubmitting.entries()].some(([, busy]) => busy),
        conversationId: id,
        editingPending: [...setEditingPending.entries()].some(([, prompt]) => Boolean(prompt)),
        input: inputRef.current,
        quoteExcerpt: askAgentQuoteRef.current,
        looseFileCount: [...setFiles.entries()].reduce((n,[,f])=>n+f.length,0),
        uploadCount: [...setDraftUploads.entries()].reduce((n,[,f])=>n+f.length,0),
        draftLoaded: Boolean(id && draftLoadedConversationRef.current===id),
        currentDraftSignature: composerDraftSignature(inputRef.current,askAgentQuoteRef.current),
        syncedDraftSignature: id ? draftSyncedSignaturesRef.current.get(id) : undefined,
      });
    }, () => window.location.reload());
    const applySystemStatus = (status: SystemStatus): boolean => {
      if (stopped) return false;
      statusGeneration++;
      update.offer(status);
      const phase = normalizedMaintenancePhase(status.maintenancePhase, status.maintenance);
      maintenancePhaseRef.current = phase;
      deploymentPhaseRef.current = status.deployment?.phase ?? "idle";
      setMaintenancePhase(phase);
      setMaintenanceStatus(status);
      return true;
    };
    const refreshSystemStatus = async () => {
      if (stopped || statusRefreshInFlight) return;
      statusRefreshInFlight = true;
      const requestedAt=statusGeneration;
      try {
        const status=await api.systemStatus();
        if (requestedAt===statusGeneration && !stopped) applySystemStatus(status);
      }
      catch { /* SSE reconnect and the next bounded poll remain available. */ }
      finally { statusRefreshInFlight = false; }
    };
    source.onmessage = (event) => {
      try {
        const status = JSON.parse(event.data) as SystemStatus & {
          type?: string;
          features?: FeatureSelection;
          executors?: Executor[];
          projectId?: string;
          conversationId?: string;
          fromProjectId?: string;
          toProjectId?: string;
          executorId?: string;
        };
        if (status.type === "feature_selection" && status.features) applyFeatures(status.features);
        if (status.type === "system_status") {
          if (!applySystemStatus(status)) return;
        }
        if (status.type === "executor_status" && status.executors) {
          const executors = new Map(status.executors.map((executor) => [executor.id, executor]));
          let catalogChanged = false;
          for (const executor of status.executors) {
            const next = executor.runtime?.catalogUpdatedAt ?? null;
            if (executorCatalogTimesRef.current.has(executor.id) && executorCatalogTimesRef.current.get(executor.id) !== next) catalogChanged = true;
            executorCatalogTimesRef.current.set(executor.id, next);
          }
          if (catalogChanged) setExecutorCatalogEpoch((value) => value + 1);
          setProjects((current) => current.map((project) => {
            const executor = executors.get(project.executor_id);
            return executor ? {
              ...project,
              machine_name: executor.machineName,
              executor_status: executor.status,
              gemini_steering_capable: executor.geminiSteeringCapable ?? false,
              executor_last_seen_at: executor.lastSeenAt,
              display_name: projectDisplayName(project.name, executor.machineName, executor.kind),
            } : project;
          }));
        }
        if (status.type === "executor_quota" && status.executorId) {
          window.dispatchEvent(new CustomEvent("codex-web-executor-quota-changed", {
            detail: { executorId: status.executorId },
          }));
        }
        if (status.type === "conversation_changed" && status.projectId && status.conversationId) {
          window.dispatchEvent(new CustomEvent("codex-web-conversation-changed", {
            detail: { projectId: status.projectId, conversationId: status.conversationId },
          }));
        }
        if (status.type === "conversation_moved" && status.conversationId && status.fromProjectId && status.toProjectId) {
          window.dispatchEvent(new CustomEvent("codex-web-conversation-moved", {
            detail: {
              conversationId: status.conversationId,
              fromProjectId: status.fromProjectId,
              toProjectId: status.toProjectId,
            },
          }));
        }
      } catch { /* A malformed status event must not interrupt normal chat updates. */ }
    };
    source.onerror = () => { void refreshSystemStatus(); };
    const reconcileTimer = window.setInterval(() => {
      if (maintenancePhaseRef.current !== "idle" || deploymentPhaseIsActive(deploymentPhaseRef.current) || source.readyState !== EventSource.OPEN) void refreshSystemStatus();
    }, 2_000);
    const reconcileWhenVisible = () => {
      if (document.visibilityState === "visible") void refreshSystemStatus();
    };
    window.addEventListener("focus", reconcileWhenVisible);
    window.addEventListener("online", reconcileWhenVisible);
    document.addEventListener("visibilitychange", reconcileWhenVisible);
    return () => {
      stopped = true;
      update.dispose();
      source.close();
      window.clearInterval(reconcileTimer);
      window.removeEventListener("focus", reconcileWhenVisible);
      window.removeEventListener("online", reconcileWhenVisible);
      document.removeEventListener("visibilitychange", reconcileWhenVisible);
    };
  }, [applyFeatures]);

  function retainProjectConversationPage(page: ConversationPage, projectId: string): ConversationPage {
    const pending = retainedConversationNeedsNaturalPageRef.current;
    const suppressRetained = !queryRef.current
      && pending?.projectId === projectId
      && pending.id === retainedConversationRef.current?.id;
    const result = retainSelectedConversation(
      page,
      retainedConversationRef.current,
      projectId,
      { append: !suppressRetained, excludeDotCoordinator: !queryRef.current },
    );
    if (suppressRetained && result.conversations.some((conversation) => conversation.id === pending.id)) {
      retainedConversationNeedsNaturalPageRef.current = null;
    }
    return result;
  }

  function storeProjectConversationPage(projectId: string, page: ConversationPage): void {
    setProjectPageFailed(current => current[projectId] ? { ...current, [projectId]: false } : current);
    projectConversationPagesRef.current = { ...projectConversationPagesRef.current, [projectId]: page };
    setProjectConversationPages((pages) => ({ ...pages, [projectId]: page }));
    if (activeProjectIdRef.current === projectId) {
      conversationsRef.current = page.conversations;
      setConversations(page.conversations);
      setConversationTotal(page.total);
      setConversationHasMore(page.hasMore);
    }
  }

  const refreshList = useCallback(async (reset = false, projectId = activeProjectIdRef.current, preserveSearchMatches = true) => {
    const requestedQuery = queryRef.current;
    const pageGeneration = projectPageGenerationRef.current[projectId ?? ""] ?? 0;
    if (!session.projectMode) {
      if (reset) conversationLimitRef.current = CONVERSATION_PAGE_SIZE;
      else conversationLimitRef.current = Math.max(CONVERSATION_PAGE_SIZE, conversationsRef.current.length);
    }
    const projectLimit = Math.max(
      PROJECT_CONVERSATION_PAGE_SIZE,
      projectConversationPagesRef.current[projectId ?? ""]?.conversations.length ?? 0,
    );
    const searchGeneration = projectSearchGenerationRef.current;
    const response = await api.conversations({
      projectId: session.projectMode ? projectId ?? undefined : undefined,
      query: requestedQuery,
      limit: session.projectMode ? projectLimit : queryRef.current ? 100 : conversationLimitRef.current,
      offset: 0,
    }).catch(reason => {
      if (session.projectMode && projectId && projectSearchGenerationRef.current === searchGeneration
        && queryRef.current === requestedQuery && (projectPageGenerationRef.current[projectId] ?? 0) === pageGeneration) {
        setProjectPageFailed(current => ({ ...current, [projectId]: true }));
      }
      throw reason;
    });
    // Refreshes started before an expansion, collapse or search cannot undo it.
    if (projectSearchGenerationRef.current !== searchGeneration || queryRef.current !== requestedQuery || (session.projectMode && projectId && (
      (projectPageGenerationRef.current[projectId] ?? 0) !== pageGeneration
      || (projectConversationPagesRef.current[projectId]?.conversations.length ?? 0) > projectLimit
    ))) return projectConversationPagesRef.current[projectId ?? ""]?.conversations ?? conversationsRef.current;
    let result = session.projectMode && projectId
      ? retainProjectConversationPage(response, projectId)
      : retainSelectedConversation(response, retainedConversationRef.current, projectId ?? undefined);
    if (queryRef.current && preserveSearchMatches) {
      const visible = session.projectMode && projectId
        ? projectConversationPagesRef.current[projectId]?.conversations ?? []
        : conversationsRef.current;
      const conversations = mergeConversationMatches(result.conversations, visible);
      result = { ...result, conversations, total: conversations.length, hasMore: false, nextOffset: null };
    }
    if (session.projectMode && projectId) {
      storeProjectConversationPage(projectId, result);
    } else {
      conversationsRef.current = result.conversations;
      setConversations(result.conversations);
      setConversationTotal(result.total);
      setConversationHasMore(result.hasMore);
    }
    if (!queryRef.current && projectId) {
      setProjects((current) => current.map((project) => project.id === projectId ? { ...project, conversation_count: result.total } : project));
    }
    return result.conversations;
  }, [session.projectMode]);

  const syncConversation = useCallback((conversation: Conversation) => {
    const selected = selectedIdRef.current === conversation.id;
    if (retainedConversationRef.current?.id === conversation.id || selected) retainedConversationRef.current = conversation;
    setConversations((current) => sortConversationsByActivity(current.map((item) => item.id === conversation.id ? conversation : item)));
    setProjectConversationPages((current) => Object.fromEntries(Object.entries(current).map(([projectId, page]) => [projectId, {
      ...page,
      conversations: sortConversationsByActivity(page.conversations.map((item) => item.id === conversation.id ? conversation : item)),
    }])));
    setDetail((current) => current?.conversation.id === conversation.id ? { ...current, conversation } : current);
  }, []);

  const persistComposerDraft = useCallback((conversationId: string, content: string, quoteExcerpt: string, keepalive = false, voiceTranscriptionIds: string[] = []) => {
    const signature = composerDraftSignature(content, quoteExcerpt);
    const operation = (draftSaveQueuesRef.current.get(conversationId) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      if (setRemoteConflict.get(conversationId) !== undefined) throw new Error("请先核对两个版本的草稿。");
      if (selectedIdRef.current === conversationId && !editingPendingRef.current) setDraftSaveState.for(conversationId, "saving");
      const scope = draftScopeFor(conversationId);
      const generation = draftMutationGenerationRef.current.get(conversationId) ?? 0;
      markDraftWrite(scope, {content,quoteExcerpt});
      const base = draftCacheRef.current.get(conversationId)?.composerDraft ?? null;
      const save = (revision:string|null) => api.saveConversationDraft(conversationId, content, quoteExcerpt,
        keepalive && new Blob([content,quoteExcerpt]).size < 60_000, voiceTranscriptionIds, revision);
      let result = await save(base?.updated_at ?? null);
      if (result.conflict) {
        const remote = result.composerDraft;
        // Another attachment or this tab's own timed-out PUT can legitimately
        // advance the revision. Retry once only with evidence for that body.
        if (matchesDraftWrite(scope,remote) || ((base?.content??"") === (remote?.content??"")
          && (base?.quote_excerpt??"") === (remote?.quote_excerpt??""))) {
          result = await save(remote?.updated_at ?? null);
        }
      }
      if (result.conflict) {
        setRemoteConflict.for(conversationId,result.composerDraft);
        throw new Error("草稿已在其他页面更改，请核对两个版本。");
      }
      if (!("composerDraft" in result) || (result.composerDraft?.content??"") !== content)
        throw new Error("服务器未确认完整草稿，输入已保留。");
      draftMutationGenerationRef.current.set(conversationId, (draftMutationGenerationRef.current.get(conversationId) ?? 0) + 1);
      draftSyncedSignaturesRef.current.set(conversationId, signature);
      if(result.composerDraft) localDraftReceiptsRef.current.set(conversationId,result.composerDraft.updated_at);
      else localDraftReceiptsRef.current.delete(conversationId);
      const cached = draftCacheRef.current.get(conversationId);
      // A later file receipt may already have added or removed attachments.
      const current = cached?.composerDraft;
      const newerFiles = (draftMutationGenerationRef.current.get(conversationId) ?? 0) > generation + 1
        && (!current || !result.composerDraft || current.updated_at >= result.composerDraft.updated_at);
      const receipt = newerFiles ? current ?? null : result.composerDraft;
      if (cached) {
        draftCacheRef.current.set(conversationId, { ...cached, composerDraft: receipt });
        // A late acknowledgement belongs to the text it sent, not the text
        // that was typed during its flight.
        if (composerDraftSignature(cached.content, cached.quoteExcerpt) === signature) {
          forgetDraft(draftScopeFor(conversationId));
        } else {
          rememberDraft(draftScopeFor(conversationId), {
            content:cached.content,quoteExcerpt:cached.quoteExcerpt,revision:receipt?.updated_at??null,
            latestJob:latestDraftJobRef.current.get(conversationId)??null
          });
        }
      }
      if (selectedIdRef.current === conversationId && !editingPendingRef.current) {
        composerDraftRef.current = receipt;
        setComposerDraft.for(conversationId, receipt);
        setDraftSaveState.for(conversationId, composerDraftSignature(inputRef.current, askAgentQuoteRef.current) === signature ? "saved" : "unsaved");
      }
      // The subsequent POST must present this exact receipt, never whichever
      // version happens to be in the cache when the network becomes available.
      return result.composerDraft;
    }).catch((reason) => {
      // An unacknowledged save can already be on the server. Even reverting
      // to the previously synced text (including empty) must trigger a retry.
      draftSyncedSignaturesRef.current.set(conversationId, "");
      if (selectedIdRef.current === conversationId && !editingPendingRef.current)
        setDraftSaveState.for(conversationId, setRemoteConflict.get(conversationId) === undefined ? "error" : "unsaved");
      throw reason;
    });
    const tail = operation.then(() => undefined, () => undefined);
    draftSaveQueuesRef.current.set(conversationId, tail);
    void tail.then(() => {
      if (draftSaveQueuesRef.current.get(conversationId) === tail) draftSaveQueuesRef.current.delete(conversationId);
    });
    return operation;
  }, []);

  const applyActivitySnapshot = useCallback((id: string, snapshot: ConversationActivity, hydrated: boolean) => {
    if (selectedIdRef.current !== id) return;
    const externallyRunning = snapshot.externalStatus === "running";
    setJob(snapshot.activeJob);
    setSending(Boolean(snapshot.activeJob) || externallyRunning);
    const remoteActivity = !snapshot.activeJob && (externallyRunning || snapshot.remoteActivities.length > 0);
    setActivities(remoteActivity
      ? [
          ...(externallyRunning
            ? [{ kind: "status", label: "正在本机客户端中执行", detail: "电脑端完成一个处理步骤后会自动同步到这里；确认空闲后，待发送消息会自动接续。" } as JobEvent]
            : []),
          ...snapshot.remoteActivities,
        ]
      : mergeJobEvents([], snapshot.jobEvents));
    const eventJobId = snapshot.activeJob?.id ?? snapshot.latestJob?.id ?? null;
    lastEventJobRef.current = eventJobId;
    lastEventIdRef.current = snapshot.jobEvents.at(-1)?.seq ?? 0;
    if (hydrated && !snapshot.activeJob) setActivitiesLoading(false);
    if (!snapshot.activeJob && !externallyRunning) setActivitiesLoading(false);
  }, []);

  const refreshActivity = useCallback(async (id: string) => {
    const snapshot = await api.conversationActivity(id);
    applyActivitySnapshot(id, snapshot, true);
    setDetail(current => current?.conversation.id === id ? { ...current, workflow: snapshot.workflow, workflowCapacity: snapshot.workflowCapacity,
      activeJob: snapshot.activeJob, voiceDelivery: snapshot.voiceDelivery, voiceWait: snapshot.voiceWait } : current);
    return snapshot;
  }, [applyActivitySnapshot]);

  useEffect(() => {
    if (!selectedId || !detail?.workflow || ["completed", "aborted"].includes(detail.workflow.state)) return;
    let busy = false;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || busy) return;
      busy = true;
      void refreshActivity(selectedId).catch(() => undefined).finally(() => { busy = false; });
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [selectedId, detail?.workflow?.id, detail?.workflow?.state, refreshActivity]);

  const refreshDetail = useCallback(async (id: string, activate = false) => {
    if (activate) {
      if (selectedIdRef.current === id) setConversationLoad({ id, state: "loading" });
      const activation = await api.activateConversation(id);
      if (activation.state !== "local" && activation.state !== "metadata") {
        if (selectedIdRef.current === id) setDetail(null);
        return { restoring: true as const, state: activation.state === "error" ? "error" as const : "restoring" as const, conversation: activation.conversation };
      }
    }
    const readSequence = ++draftReadSequenceRef.current;
    const draftGenerationAtRequest = draftMutationGenerationRef.current.get(id) ?? 0;
    const receiveSelection = selections.beginRead(composerSessionKeys.current.get(id) ?? id);
    let result = await api.conversation(id);
    if (selectedIdRef.current !== id) return result;
    if ("restoring" in result) {
      setDetail(null);
      setActivitiesLoading(true);
      return result;
    }
    // First-unread navigation belongs to opening/restoring a task. A result
    // arriving in the visible chat must preserve bottom-follow or history view.
    const openingConversation = activate || !messagesRef.current;
    const unreadAnchorMessageId = openingConversation && result.conversation.has_unread_result
      ? result.conversation.unread_anchor_message_id
      : null;
    let preparedUnreadHistory = false;
    let unreadScrollTargetMessageId = unreadAnchorMessageId
      ? resolveUnreadScrollTarget(result.messages, unreadAnchorMessageId, result.messagePage.hasMore)
      : null;
    while (unreadAnchorMessageId
      && !unreadScrollTargetMessageId
      && result.messagePage.hasMore
      && result.messagePage.nextCursor) {
      const older = await api.conversationMessages(id, result.messagePage.nextCursor);
      if (selectedIdRef.current !== id) return result;
      result = {
        ...result,
        messages: mergeMessagePages(older.messages, result.messages),
        messagePage: older.messagePage,
      };
      preparedUnreadHistory = true;
      unreadScrollTargetMessageId = resolveUnreadScrollTarget(
        result.messages,
        unreadAnchorMessageId,
        result.messagePage.hasMore,
      );
    }
    if (unreadScrollTargetMessageId) {
      unreadScrollTargetRef.current = { conversationId: id, messageId: unreadScrollTargetMessageId };
      autoFollowRef.current = false;
      preparedUnreadHistory = true;
    }
    if (result.conversation.has_unread_result) {
      try {
        const seen = await api.markConversationSeen(id);
        result = { ...result, conversation: seen.conversation };
        syncConversation(seen.conversation);
      } catch {
        // Viewing the task must still work if the acknowledgement request is temporarily unavailable.
      }
    }
    if (selectedIdRef.current !== id) return result;
    // All composer hydration paths must reject snapshots from before a local
    // mutation, including first-load drafts and pending-prompt edit recovery.
    const canRestoreComposer = !composerMutationsRef.current.has(id)
      && (draftMutationGenerationRef.current.get(id) ?? 0) === draftGenerationAtRequest
      && readSequence > (appliedDraftReadsRef.current.get(id) ?? 0)
      && !(result.editingPrompt && result.editingPrompt.id === editingPendingRef.current?.id
        && result.editingPrompt.updated_at < editingPendingRef.current.updated_at);
    if (canRestoreComposer) appliedDraftReadsRef.current.set(id, readSequence);
    setDetail((current) => current?.conversation.id === id
      ? {
          ...result,
          pendingPrompts: canRestoreComposer ? result.pendingPrompts : current.pendingPrompts,
          editingPrompt: canRestoreComposer ? result.editingPrompt : current.editingPrompt,
          composerDraft: canRestoreComposer ? result.composerDraft : current.composerDraft,
          messages: mergeMessagePages(current.messages, result.messages),
          messagePage: preparedUnreadHistory ? result.messagePage : current.messagePage,
        }
      : result);
    receiveSelection(result.agentSelection);
    applyActivitySnapshot(id, {
      conversationStatus: result.conversation.status,
      externalStatus: result.conversation.external_status,
      hasUnreadResult: Boolean(result.conversation.has_unread_result),
      hasPendingWork: Boolean(result.conversation.has_pending_work),
      activeJob: result.activeJob,
      latestJob: result.latestJob,
      jobEvents: result.jobEvents,
      remoteTurnId: result.remoteTurnId,
      remoteActivities: result.remoteActivities,
    }, false);
    const latestQueueStatus = result.jobEvents.findLast((event) => event.status === "queued");
    if (result.activeJob?.status !== "queued" || latestQueueStatus?.label !== MAINTENANCE_QUEUE_GUIDANCE) {
      setNotice((current) => current === MAINTENANCE_QUEUE_GUIDANCE ? "" : current);
    }
    if (canRestoreComposer) latestDraftJobRef.current.set(id,result.latestJob?.id??null);
    const previousEdit = editingPendingRef.current;
    const editChanged = previousEdit?.id !== result.editingPrompt?.id ||
      previousEdit?.updated_at !== result.editingPrompt?.updated_at;
    let displacedEdit = false;
    if (canRestoreComposer && previousEdit && editChanged) {
      const body = {content:setInput.get(id),quoteExcerpt:setAskAgentQuote.get(id)};
      const localFiles = setFiles.get(id);
      if (body.content !== previousEdit.content || body.quoteExcerpt !== (previousEdit.quote_excerpt??"") || localFiles.length) {
        // A different tab finished or reopened this edit. Never apply stale
        // input (or its locally picked files) to the next version.
        displacedEdit = true;
        const old = draftScopeFor(id,previousEdit.id);
        keepDraftConflict(old,body);
        setConflictCopy.for(id,{...body,editing:previousEdit.id,files:localFiles});
      }
    }
    if (canRestoreComposer && result.editingPrompt) {
      composerDraftRef.current = result.composerDraft;
      setComposerDraft.for(id, result.composerDraft);
      const cachedDraft = draftCacheRef.current.get(id);
      if (cachedDraft) draftCacheRef.current.set(id, { ...cachedDraft, composerDraft: result.composerDraft });
      if (editChanged) {
        editingPendingRef.current = result.editingPrompt;
        setEditingPending.for(id, result.editingPrompt);
        setRemovedEditingFileIds.for(id, []);
        setFiles.for(id, []);
        const scope = draftScopeFor(id,result.editingPrompt.id);
        const edit = recoverDraft(scope,result.editingPrompt.updated_at??null,null);
        const copy = draftConflict(scope);
        if (!displacedEdit && copy) setConflictCopy.for(id,{...copy,editing:scope.editing});
        setInput.for(id, edit?.content ?? result.editingPrompt.content);
        setAskAgentQuote.for(id, edit?.quoteExcerpt ?? result.editingPrompt.quote_excerpt ?? "");
      }
    } else if (canRestoreComposer) {
      const wasEditing = Boolean(editingPendingRef.current);
      if (wasEditing) {
        editingPendingRef.current = null;
        setEditingPending.for(id, null);
        setRemovedEditingFileIds.for(id, []);
        draftLoadedConversationRef.current = null;
      }
      const scope = draftScopeFor(id);
      const tab = draftCacheRef.current.has(id) ? undefined :
        recoverDraft(scope,result.composerDraft?.updated_at??null,result.latestJob?.id??null,{
          server:result.composerDraft,
          submitted:[...result.pendingPrompts,...result.messages.filter(m=>m.role==="user")],
        });
      if (!displacedEdit && (!draftCacheRef.current.has(id) || wasEditing)) {
        const copy = draftConflict(scope);
        if (copy) setConflictCopy.for(id,copy);
      }
      const saved = draftCacheRef.current.get(id) ?? (tab && {...tab,composerDraft:result.composerDraft});
      const localContent = setInput.get(id);
      const localQuote = setAskAgentQuote.get(id);
      const cached = saved ?? (!wasEditing && (localContent || localQuote || setFiles.get(id).length)
        ? { content: localContent, quoteExcerpt: localQuote, composerDraft: setComposerDraft.get(id) } : undefined);
      const shouldRestore = wasEditing || draftLoadedConversationRef.current !== id;
      if (shouldRestore) {
        const cachedSignature = cached ? composerDraftSignature(cached.content, cached.quoteExcerpt) : undefined;
        const cachedIsDirty = Boolean(cached && cachedSignature !== draftSyncedSignaturesRef.current.get(id));
        const restored = cachedIsDirty ? cached! : {
          content: result.composerDraft?.content ?? "",
          quoteExcerpt: result.composerDraft?.quote_excerpt ?? "",
          composerDraft: result.composerDraft,
        };
        draftLoadedConversationRef.current = id;
        composerDraftRef.current = restored.composerDraft;
        setComposerDraft.for(id, restored.composerDraft);
        setInput.for(id, restored.content);
        setAskAgentQuote.for(id, restored.quoteExcerpt);
        if (wasEditing || !cached) setFiles.for(id, []);
        draftCacheRef.current.set(id, restored);
        if (!cachedIsDirty) draftSyncedSignaturesRef.current.set(id, composerDraftSignature(restored.content, restored.quoteExcerpt));
        setDraftSaveState.for(id, cachedIsDirty ? "unsaved" : restored.composerDraft ? "saved" : "idle");
        // The text may already be on screen. Setting the same value after
        // hydration will not retrigger the normal input-change autosave.
        if (cachedIsDirty && !wasEditing && !draftSaveQueuesRef.current.has(id))
          void persistComposerDraft(id, restored.content, restored.quoteExcerpt).catch(() => undefined);
      } else {
        // Scoped setters already see input from this event, even before React
        // commits a render and copies it into the active textarea refs.
        const localSignature = composerDraftSignature(setInput.get(id),setAskAgentQuote.get(id));
        const syncedSignature = draftSyncedSignaturesRef.current.get(id);
        const serverContent = result.composerDraft?.content ?? "";
        const serverQuote = result.composerDraft?.quote_excerpt ?? "";
        const serverSignature = composerDraftSignature(serverContent, serverQuote);
        const serverDraft = result.composerDraft;
        const dirty = localSignature !== syncedSignature || draftSaveQueuesRef.current.has(id);
        // A read cannot silently advance the optimistic base for a dirty PUT.
        // Allow file-only changes and the current tab’s own lost response.
        const canRebase = !dirty || serverSignature === syncedSignature || matchesDraftWrite(scope,serverDraft);
        if (canRebase) {
          composerDraftRef.current = serverDraft;
          setComposerDraft.for(id, serverDraft);
        }
        if (!dirty && serverSignature !== syncedSignature) {
          setInput.for(id, serverContent);
          setAskAgentQuote.for(id, serverQuote);
          draftSyncedSignaturesRef.current.set(id, serverSignature);
          draftCacheRef.current.set(id, { content: serverContent, quoteExcerpt: serverQuote, composerDraft: serverDraft });
          setDraftSaveState.for(id, serverDraft ? "saved" : "idle");
        } else {
          const current = draftCacheRef.current.get(id);
          if (current && canRebase) draftCacheRef.current.set(id, { ...current, composerDraft: serverDraft });
        }
      }
    }
    if (["failed", "interrupted"].includes(result.latestJob?.status ?? "") && !result.latestJob?.error) {
      setError(result.jobEvents.findLast((event) => event.message)?.message || (result.latestJob?.status === "interrupted" ? "本轮已中断，请确认后继续" : "任务处理失败"));
    }
    return result;
  }, [applyActivitySnapshot, persistComposerDraft, selections, syncConversation]);

  useEffect(() => {
    void api.projects().then((result) => {
      setProjects(result.projects);
      const collapsed = Object.fromEntries(result.projects.map((project) => [project.id, Boolean(project.sidebar_collapsed)]));
      collapsedProjectsRef.current = collapsed;
      setCollapsedProjects(collapsed);
      const active = chooseSelectedProject(savedProjectIdRef.current, result.projects, result.defaultProjectId);
      activeProjectIdRef.current = active;
      setActiveProjectId(active);
      writeStoredSelection(browserStorage, selectionStorageKeys.project, active);
      if (!active && !resolvingLinkRef.current) {
        conversationSelectionReadyRef.current = true;
        setConversationSelectionReady(true);
      }
      setProjectsLoaded(true);
      if (active && !conversationRoute.explicit && readOpeningDraft(session.accountId!, active)) newConversation(active, true);
    }).catch((reason) => setError(reason instanceof Error ? reason.message : "项目加载失败"));
  }, [selectionStorageKeys.project]);
  function cancelConversationLink() {
    linkGenerationRef.current += 1;
    if (resolvingLinkRef.current) {
      conversationSelectionReadyRef.current = true;
      setConversationSelectionReady(true);
    }
    resolvingLinkRef.current = false;
    explicitConversationRef.current = null;
    setConversationLinkError("");
  }

  const historyNavigationRef = useRef(() => {});
  historyNavigationRef.current = () => {
    if (!leaveRecurring()) {
      window.history.pushState(null, "", lastLocationRef.current);
      return;
    }
    dismissOpeningComposer();
    const route = readConversationLocation(window.location.href);
    resolvingLinkRef.current = true;
    conversationSelectionReadyRef.current = true;
    setConversationSelectionReady(false);
    setConversationRoute({ ...route, fromHistory: true });
  };
  useEffect(() => {
    const navigate = () => historyNavigationRef.current();
    window.addEventListener("popstate", navigate);
    return () => window.removeEventListener("popstate", navigate);
  }, []);

  useEffect(() => {
    if (!projectsLoaded || (!conversationRoute.explicit && !conversationRoute.fromHistory)) return;
    const generation = ++linkGenerationRef.current;
    resolvingLinkRef.current = true;
    conversationSelectionReadyRef.current = true;
    explicitConversationRef.current = conversationRoute.id;
    setConversationSelectionReady(false);
    setConversationLinkError("");
    setParaVisible(false); setOpportunityVisible(false); setJudgmentVisible(false); setRecurringView(null);
    queryRef.current = ""; setQuery("");
    selectedIdRef.current = null; setSelectedId(null); setDetail(null);
    retainedConversationRef.current = null;
    const finish = () => {
      resolvingLinkRef.current = false;
      setConversationSelectionReady(true);
    };
    if (!conversationRoute.id) {
      if (conversationRoute.explicit) setConversationLinkError("会话链接无效，请检查网址或从侧栏选择会话。");
      finish();
      return;
    }
    void api.conversationNavigation(conversationRoute.id).then(({ conversation }) => {
      if (generation !== linkGenerationRef.current) return;
      const projectId = conversation.project_id;
      retainedConversationRef.current = conversation;
      retainedConversationNeedsNaturalPageRef.current = null;
      activeProjectIdRef.current = projectId;
      setActiveProjectId(projectId);
      writeStoredSelection(browserStorage, selectionStorageKeys.project, projectId);
      if (projectId && projects.some(project => project.id === projectId)) {
        collapsedProjectsRef.current = { ...collapsedProjectsRef.current, [projectId]: false };
        setCollapsedProjects(collapsedProjectsRef.current);
        // Include old conversations beyond the first sidebar page.
        const page = projectConversationPagesRef.current[projectId];
        if (page) storeProjectConversationPage(projectId, retainProjectConversationPage(page, projectId));
        else void loadProjectPage(projectId);
      }
      selectedIdRef.current = conversation.id;
      setSelectedId(conversation.id);
      finish();
    }).catch(reason => {
      if (generation !== linkGenerationRef.current) return;
      setConversationLinkError(isApiErrorStatus(reason, 404)
        ? "会话不存在或当前账号无权访问。请检查链接，或从侧栏选择其他会话。"
        : "暂时无法打开此会话，请重试。");
      finish();
    });
    return () => { if (linkGenerationRef.current === generation) linkGenerationRef.current += 1; };
  // The current request is also invalidated by manual selections and popstate.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationRoute, projectsLoaded]);

  useEffect(() => {
    if (!conversationSelectionReady || resolvingLinkRef.current || conversationLinkError) return;
    const visibleId = paraVisible || opportunityVisible || judgmentVisible || recurringView ? null : selectedId;
    const href = conversationLocation(window.location.href, visibleId);
    if (href !== window.location.href) {
      if (locationInitializedRef.current) window.history.pushState(null, "", href);
      else window.history.replaceState(null, "", href);
    }
    locationInitializedRef.current = true;
    lastLocationRef.current = href;
  }, [conversationSelectionReady, selectedId, paraVisible, opportunityVisible, judgmentVisible, recurringView, conversationLinkError]);

  async function copyConversationLink(id: string) {
    setTaskMenu(null);
    if (conversationMenuRef.current) conversationMenuRef.current.open = false;
    try {
      await copyTextToClipboard(conversationLocation(new URL(`${BASE_PATH || ""}/`, window.location.origin).href, id));
      setNotice("已复制会话链接");
    } catch { setError("复制失败，请从浏览器地址栏复制会话链接。"); }
  }

  useEffect(() => {
    if (!projectsLoaded || session.projectMode) return;
    let cancelled = false;
    setConversationBodySearchLoading(false);
    const timer = window.setTimeout(() => {
      setConversationListLoading(true);
      conversationListLoadingRef.current = true;
      void refreshList(true, activeProjectIdRef.current, false).then(async (items) => {
        if (cancelled) return;
        if (!conversationSelectionReadyRef.current) {
          const savedConversationId = savedConversationIdRef.current;
          const projectId = activeProjectIdRef.current;
          const restored = savedConversationId && projectId
            ? await api.validateConversationSelection(savedConversationId, projectId).catch(() => ({ valid: false }))
            : { valid: false };
          if (cancelled) return;
          const next = conversationSelectionReadyRef.current ? selectedIdRef.current
            : restored.valid ? savedConversationId : chooseSelectedConversation(null, items);
          conversationSelectionReadyRef.current = true;
          setConversationSelectionReady(true);
          if (next !== selectedIdRef.current) setSelectedId(next);
        }
        if (!query || cancelled) return;
        conversationListLoadingRef.current = false;
        setConversationListLoading(false);
        setConversationBodySearchLoading(true);
        let offset = 0;
        let visible = conversationsRef.current;
        while (!cancelled && offset < BODY_SEARCH_RESULT_LIMIT) {
          const bodyPage = await api.conversationBodyMatches({ query, limit: 1, offset });
          if (cancelled || !bodyPage.conversations.length) break;
          visible = mergeConversationMatches(visible, bodyPage.conversations);
          const retained = retainedConversationRef.current;
          if (retained && !visible.some((conversation) => conversation.id === retained.id)) visible = [...visible, retained];
          conversationsRef.current = visible;
          setConversations(visible);
          setConversationTotal(visible.length + (bodyPage.hasMore ? 1 : 0));
          setConversationHasMore(false);
          if (!bodyPage.hasMore || bodyPage.nextOffset === null) break;
          offset = bodyPage.nextOffset;
        }
      }).catch((reason) => setError(reason instanceof Error ? reason.message : "任务列表加载失败")).finally(() => {
        if (cancelled) return;
        conversationListLoadingRef.current = false;
        setConversationListLoading(false);
        setConversationBodySearchLoading(false);
      });
    }, query ? 220 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [activeProjectId, projectsLoaded, query, refreshList, session.projectMode]);
  async function loadProjectSearchBatch(
    projectId: string,
    searchQuery: string,
    capacity: number,
    seed: Conversation[] = [],
    onProgress?: (result: { conversations: Conversation[]; hasMore: boolean }) => void,
    searchGeneration = projectSearchGenerationRef.current,
    pageGeneration = projectPageGenerationRef.current[projectId] ?? 0,
  ) {
    const previous = projectSearchStateRef.current[projectId];
    const state: ProjectSearchState = previous && previous.query === searchQuery
      ? { ...previous }
      : { query: searchQuery, titleOffset: 0, titleHasMore: true, bodyOffset: 0, bodyHasMore: true };
    let conversations = [...seed];
    const targetLength = conversations.length + capacity;
    const isCurrent = () => projectSearchGenerationRef.current === searchGeneration
      && (projectPageGenerationRef.current[projectId] ?? 0) === pageGeneration
      && queryRef.current === searchQuery
      && !isProjectCollapsed(projectId);
    const publishProgress = () => {
      if (isCurrent()) onProgress?.({ conversations: [...conversations], hasMore: state.titleHasMore || state.bodyHasMore });
    };
    while (conversations.length < targetLength) {
      const remaining = targetLength - conversations.length;
      const before = conversations.length;
      if (state.titleHasMore) {
        const page = await api.conversations({ projectId, query: searchQuery, limit: remaining, offset: state.titleOffset });
        conversations = mergeConversationMatches(conversations, page.conversations);
        state.titleOffset = page.nextOffset ?? state.titleOffset + page.conversations.length;
        state.titleHasMore = page.hasMore;
        publishProgress();
      } else if (state.bodyHasMore) {
        const page = await api.conversationBodyMatches({ projectId, query: searchQuery, limit: remaining, offset: state.bodyOffset });
        conversations = mergeConversationMatches(conversations, page.conversations);
        state.bodyOffset = page.nextOffset ?? state.bodyOffset + page.conversations.length;
        state.bodyHasMore = page.hasMore;
        publishProgress();
      } else {
        break;
      }
      if (conversations.length === before && !state.titleHasMore && !state.bodyHasMore) break;
    }
    if (isCurrent()) projectSearchStateRef.current[projectId] = state;
    return { conversations, hasMore: state.titleHasMore || state.bodyHasMore };
  }

  const projectIdsKey = projects.map((project) => project.id).sort().join("|");
  useEffect(() => {
    if (!session.projectMode || !projectsLoaded || projects.length === 0) return;
    let cancelled = false;
    const searchGeneration = projectSearchGenerationRef.current + 1;
    projectSearchGenerationRef.current = searchGeneration;
    projectSearchStateRef.current = {};
    // Search includes collapsed folders without overwriting their saved expansion.
    searchProjectCollapseRef.current = { query, values: {} };
    setSearchProjectCollapse(searchProjectCollapseRef.current);
    // Every expanded folder needs a first page, including inactive projects.
    const snapshot = projects.filter((project) => !isProjectCollapsed(project.id));
    const snapshotIds = snapshot.map((project) => project.id);
    const changedQuery = pageQueryRef.current !== query;
    pageQueryRef.current = query;
    if (changedQuery) {
      projectConversationPagesRef.current = {};
      setProjectConversationPages({});
      setProjectPageFailed({});
    }
    setProjectPageLoading((current) => {
      const next = { ...current };
      for (const project of projects) delete next[project.id];
      for (const projectId of snapshotIds) next[projectId] = true;
      return next;
    });
    if (changedQuery && activeProjectIdRef.current) {
      conversationsRef.current = [];
      setConversations([]);
      setConversationTotal(0);
      setConversationHasMore(false);
    }
    const timer = window.setTimeout(() => {
      const loadFirstPage = async (project: Project) => {
        const pageGeneration = projectPageGenerationRef.current[project.id] ?? 0;
        const publish = (batch: { conversations: Conversation[]; hasMore: boolean; total?: number; nextOffset?: number | null }) => {
          if (cancelled || projectSearchGenerationRef.current !== searchGeneration
            || (projectPageGenerationRef.current[project.id] ?? 0) !== pageGeneration || isProjectCollapsed(project.id)) return;
          const page = retainProjectConversationPage({
            conversations: batch.conversations,
            total: batch.total ?? batch.conversations.length + (batch.hasMore ? 1 : 0),
            hasMore: batch.hasMore,
            nextOffset: batch.nextOffset ?? (batch.hasMore ? batch.conversations.length : null),
          }, project.id);
          storeProjectConversationPage(project.id, page);
        };
        try {
          const batch = query
            ? await loadProjectSearchBatch(project.id, query, PROJECT_CONVERSATION_PAGE_SIZE, [], publish, searchGeneration, pageGeneration)
            : await api.conversations({ projectId: project.id, limit: PROJECT_CONVERSATION_PAGE_SIZE, offset: 0 });
          publish(batch);
        } catch {
          if (!cancelled && (projectPageGenerationRef.current[project.id] ?? 0) === pageGeneration) {
            setProjectPageFailed(current => ({ ...current, [project.id]: true }));
          }
        } finally {
          if (!cancelled && projectSearchGenerationRef.current === searchGeneration) {
            setProjectPageLoading((current) => ({ ...current, [project.id]: false }));
          }
        }
      };
      // Only the active folder can supply the default selection.
      const activeId = activeProjectIdRef.current;
      const active = snapshot.find(project => project.id === activeId);
      const activeReady = active ? loadFirstPage(active) : Promise.resolve();
      for (const project of snapshot) if (project.id !== activeId) void loadFirstPage(project);
      void activeReady.then(async () => {
        if (cancelled || projectSearchGenerationRef.current !== searchGeneration) return;
        const activePage = activeProjectIdRef.current ? projectConversationPagesRef.current[activeProjectIdRef.current] : undefined;
        if (activeProjectIdRef.current && activePage) {
          conversationsRef.current = activePage.conversations;
          setConversations(activePage.conversations);
          setConversationTotal(activePage.total);
          setConversationHasMore(activePage.hasMore);
        }
        if (!conversationSelectionReadyRef.current) {
          const savedConversationId = savedConversationIdRef.current;
          const projectId = activeProjectIdRef.current;
          const restored = savedConversationId && projectId
            ? await api.validateConversationSelection(savedConversationId, projectId).catch(() => ({ valid: false }))
            : { valid: false };
          if (cancelled) return;
          const next = conversationSelectionReadyRef.current ? selectedIdRef.current
            : restored.valid ? savedConversationId : chooseSelectedConversation(null, activePage?.conversations ?? []);
          conversationSelectionReadyRef.current = true;
          setConversationSelectionReady(true);
          setSelectedId(next);
        }
      }).catch((reason) => setError(reason instanceof Error ? reason.message : "项目任务加载失败"));
    }, query ? 220 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  // Project names and counts can update without changing which pages must load.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectIdsKey, projectsLoaded, query, session.projectMode]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (queryRef.current) return;
      if (session.projectMode) {
        for (const project of projects) {
          if (!isProjectCollapsed(project.id)) void refreshList(false, project.id).catch(() => undefined);
        }
      } else {
        void refreshList().catch(() => undefined);
      }
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [projectIdsKey, refreshList, session.projectMode]);
  useEffect(() => {
    const refreshModels = () => setExecutorCatalogEpoch((value) => value + 1);
    window.addEventListener("codex-web-models-changed", refreshModels);
    return () => window.removeEventListener("codex-web-models-changed", refreshModels);
  }, []);
  useEffect(() => {
    if (!projectsLoaded || !conversationSelectionReady) return;
    let disposed = false;
    browserStorage.removeItem("codex-web:model");
    browserStorage.removeItem("codex-web:reasoning");
    const receiveSelection = selections.beginRead(selectionScope);
    void api.agentOptions(selectedId ? { conversationId: selectedId } : activeProjectId ? { projectId: activeProjectId } : {}).then((options) => {
      if (disposed) return;
      setCatalog({ key: catalogKey, options });
      const current = selections.get(selectionScope);
      // A welcome screen can have a manual selection even when the account
      // has a different pinned default for newly created conversations.
      const manual = !selectedId && current?.explicit ? current.confirmed : undefined;
      if (!manual || !options.models.some(model => model.id === manual.model && model.reasoningEfforts.includes(manual.reasoningEffort))) {
        receiveSelection(options.selection);
      }
    }).catch((reason) => { if (!disposed) setError(reason instanceof Error ? reason.message : "模型选项加载失败"); });
    return () => { disposed = true; };
  }, [activeProjectId, selectedId, catalogKey, executorCatalogEpoch, selectionScope, selections, projectsLoaded, conversationSelectionReady]);
  useLayoutEffect(() => {
    if (!conversationSelectionReady) return;
    if (conversationPollRef.current !== null) window.clearTimeout(conversationPollRef.current);
    conversationPollRef.current = null;
    setConversationLoad(null);
    autoFollowRef.current = true;
    lastScrollTopRef.current = 0;
    loadingOlderMessagesRef.current = false;
    prependScrollRestoreRef.current = null;
    unreadScrollTargetRef.current = null;
    setLoadingOlderMessages(false);
    if (!selectedId) {
      writeStoredSelection(browserStorage, selectionStorageKeys.conversation, null);
      eventSourceRef.current?.close(); connectedJobRef.current = null;
      setDetail(null); setJob(null); setSending(false); setActivities([]); setActivitiesLoading(false);
      setEditingPending(null); setRemovedEditingFileIds([]); setAskAgentQuote("");
      composerDraftRef.current = null; setComposerDraft(null); setDraftSaveState("idle");
      draftLoadedConversationRef.current = null;
      return;
    }
    writeStoredSelection(browserStorage, selectionStorageKeys.conversation, selectedId);
    eventSourceRef.current?.close(); connectedJobRef.current = null; lastEventJobRef.current = null; lastEventIdRef.current = 0; setJob(null); setSending(false); setActivities([]); setActivitiesLoading(true);
    editingPendingRef.current = editingPending;
    const cached = draftCacheRef.current.get(selectedId);
    draftLoadedConversationRef.current = cached && !editingPending ? selectedId : null;
    composerDraftRef.current = cached?.composerDraft ?? setComposerDraft.get(selectedId);
    setComposerDraft(composerDraftRef.current);
    // The scoped editor still owns its text when switching back to this task.
    if (!editingPending) {
      setInput(cached?.content ?? setInput.get(selectedId));
      setAskAgentQuote(cached?.quoteExcerpt ?? setAskAgentQuote.get(selectedId));
    }
    setDraftSaveState(cached ? "unsaved" : "idle");
    void reconcile(selectedId, true);
    setSidebarOpen(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationSelectionReady, selectedId, selectionStorageKeys.conversation]);
  useEffect(() => {
    if (!selectedId || composerMutationsRef.current.has(selectedId) || submitting) return;
    if (editingPending) {
      if (input!==editingPending.content || askAgentQuote!==(editingPending.quote_excerpt??'')) {
        rememberDraft(draftScopeFor(selectedId,editingPending.id),{content:input,quoteExcerpt:askAgentQuote,
          revision:editingPending.updated_at??null,latestJob:null});
      } else forgetDraft(draftScopeFor(selectedId,editingPending.id));
      return;
    }
    if (draftLoadedConversationRef.current !== selectedId) return;
    const signature = composerDraftSignature(input, askAgentQuote);
    draftCacheRef.current.set(selectedId, { content: input, quoteExcerpt: askAgentQuote, composerDraft: composerDraftRef.current });
    if (signature === draftSyncedSignaturesRef.current.get(selectedId) && !draftSaveQueuesRef.current.has(selectedId)) {
      forgetDraft(draftScopeFor(selectedId));
      setDraftSaveState(composerDraftRef.current ? "saved" : "idle");
      return;
    }
    rememberDraft(draftScopeFor(selectedId),{content:input,quoteExcerpt:askAgentQuote,
      revision:composerDraftRef.current?.updated_at??null,latestJob:latestDraftJobRef.current.get(selectedId)??null});
    setDraftSaveState("unsaved");
    if (setRemoteConflict.get(selectedId) !== undefined) return;
    if (draftSaveTimerRef.current !== null) window.clearTimeout(draftSaveTimerRef.current);
    draftSaveTimerRef.current = window.setTimeout(() => {
      draftSaveTimerRef.current = null;
      void persistComposerDraft(selectedId, input, askAgentQuote).catch(() => undefined);
    }, COMPOSER_DRAFT_SAVE_DELAY_MS);
    return () => {
      if (draftSaveTimerRef.current !== null) window.clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    };
  }, [askAgentQuote, editingPending, input, persistComposerDraft, selectedId, submitting]);
  useEffect(() => {
    if (!selectedId || draftSaveState !== "error" || editingPending || submitting) return;
    let stopped=false, delay=3000;
    let timer=0;
    const retry=async()=>{
      clearTimeout(timer);
      if(stopped || selectedIdRef.current!==selectedId || composerMutationsRef.current.has(selectedId)
        || editingPendingRef.current || draftLoadedConversationRef.current!==selectedId) return;
      if(navigator.onLine && !draftSaveQueuesRef.current.has(selectedId)){
        const content=setInput.get(selectedId), quote=setAskAgentQuote.get(selectedId);
        if(composerDraftSignature(content,quote)===draftSyncedSignaturesRef.current.get(selectedId))return;
        try {await persistComposerDraft(selectedId,content,quote);return;} catch { /* Retry the latest draft only. */ }
      }
      if(!stopped)timer=window.setTimeout(retry,delay=Math.min(60000,delay*2));
    };
    timer=window.setTimeout(retry,delay);
    window.addEventListener("online",retry);
    return ()=>{stopped=true;clearTimeout(timer);window.removeEventListener("online",retry);};
  }, [selectedId, draftSaveState, editingPending, submitting, persistComposerDraft]);
  useEffect(() => () => {
    if (draftSaveTimerRef.current !== null) window.clearTimeout(draftSaveTimerRef.current);
    const conversationId = selectedId;
    if (!conversationId || setEditingPending.get(conversationId) || composerMutationsRef.current.has(conversationId) || !draftCacheRef.current.has(conversationId)) return;
    // Cleanup runs after selection changes; global refs already belong to the
    // next task. Flush the departing task's own unsent text instead.
    const content = setInput.get(conversationId);
    const quoteExcerpt = setAskAgentQuote.get(conversationId);
    if (composerDraftSignature(content, quoteExcerpt) !== draftSyncedSignaturesRef.current.get(conversationId)) {
      void persistComposerDraft(conversationId, content, quoteExcerpt, true).catch(() => undefined);
    }
  }, [persistComposerDraft, selectedId]);
  useEffect(() => {
    const resume = () => { if (selectedIdRef.current) void reconcile(selectedIdRef.current); };
    const visible = () => {
      if (document.visibilityState === "visible") return resume();
      const conversationId = selectedIdRef.current;
      if (!conversationId || editingPendingRef.current || composerMutationsRef.current.has(conversationId) || draftLoadedConversationRef.current !== conversationId) return;
      const content = inputRef.current;
      const quoteExcerpt = askAgentQuoteRef.current;
      if (composerDraftSignature(content, quoteExcerpt) !== draftSyncedSignaturesRef.current.get(conversationId)) {
        void persistComposerDraft(conversationId, content, quoteExcerpt, true).catch(() => undefined);
      }
    };
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", visible);
      eventSourceRef.current?.close();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistComposerDraft]);
  useLayoutEffect(() => {
    const unreadTarget = unreadScrollTargetRef.current;
    if (unreadTarget && detail?.conversation.id === unreadTarget.conversationId) {
      const messages = messagesRef.current;
      const target = messages
        ? Array.from(messages.querySelectorAll<HTMLElement>("[data-message-id]")).find((element) => element.dataset.messageId === unreadTarget.messageId)
        : undefined;
      if (messages && target) {
        unreadScrollTargetRef.current = null;
        prependScrollRestoreRef.current = null;
        const messagesTop = messages.getBoundingClientRect().top;
        const targetTop = target.getBoundingClientRect().top;
        const headerInset = Math.max(0, (workspaceHeaderRef.current?.getBoundingClientRect().bottom ?? messagesTop) - messagesTop);
        messages.scrollTop = Math.max(0, messages.scrollTop + targetTop - messagesTop - headerInset - 12);
        lastScrollTopRef.current = messages.scrollTop;
        autoFollowRef.current = false;
        return;
      }
    }
    const restore = prependScrollRestoreRef.current;
    if (!restore) return;
    prependScrollRestoreRef.current = null;
    const messages = messagesRef.current;
    if (!messages) return;
    messages.scrollTop = preservePrependedScrollTop(restore.scrollTop, restore.scrollHeight, messages.scrollHeight);
    lastScrollTopRef.current = messages.scrollTop;
    autoFollowRef.current = false;
  }, [detail?.messages.length]);
  const followMessageLayout = useCallback(() => {
    const messages = messagesRef.current;
    if (!messages || !autoFollowRef.current) return;
    messages.scrollTop = messages.scrollHeight;
    lastScrollTopRef.current = messages.scrollTop;
  }, []);
  useEffect(() => {
    if (!autoFollowRef.current) return;
    const frame = window.requestAnimationFrame(followMessageLayout);
    return () => window.cancelAnimationFrame(frame);
  }, [detail?.messages.length, detail?.wakePlan?.id, activities, sending, followMessageLayout]);
  useEffect(() => {
    if (conversationMenuRef.current) conversationMenuRef.current.open = false;
    setConversationMenuOpen(false);
  }, [selectedId, activeProjectId]);
  // The header can grow for larger browser text or an important system status.
  // Keep the scroll inset in sync without adding a second block of empty space.
  useLayoutEffect(() => {
    const header = workspaceHeaderRef.current;
    if (!header) return;
    const update = () => {
      const height = header.getBoundingClientRect().height;
      if (height > 0) header.parentElement?.style.setProperty("--workspace-header-height", `${height}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const menu = conversationMenuRef.current;
    if (!menu || !selectedId || !conversationMenuOpen) return;
    let cancelled = false;
    let pending = false;
    const refresh = async () => {
      if (!menu.open || document.visibilityState !== "visible" || pending) return;
      pending = true;
      try {
        const { rolloutBytes } = await api.conversationRolloutSize(selectedId);
        if (!cancelled) setDetail((current) => current?.conversation.id === selectedId
          ? { ...current, rolloutBytes, conversation: { ...current.conversation, rollout_bytes: rolloutBytes } } : current);
      } catch { /* Keep the last successful value while the Worker is unavailable. */ }
      finally { pending = false; }
    };
    const onRefresh = () => { void refresh(); };
    document.addEventListener("visibilitychange", onRefresh);
    const timer = window.setInterval(onRefresh, 30_000);
    onRefresh();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onRefresh);
    };
  }, [selectedId, conversationMenuOpen]);
  useEffect(() => {
    const closeMenu = (event: PointerEvent) => {
      const menu = conversationMenuRef.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
      const deployment = workspaceHeaderRef.current?.querySelector<HTMLDetailsElement>(".deployment-status");
      if (deployment?.open && event.target instanceof Node && !deployment.contains(event.target)) deployment.open = false;
      const rolloutWarning = rolloutWarningRef.current;
      if (rolloutWarning?.open && event.target instanceof Node && !rolloutWarning.contains(event.target)) rolloutWarning.open = false;
      if (projectMenu && event.target instanceof Element && !event.target.closest("[data-project-menu]")) setProjectMenu(null);
      if (projectSectionMenu && event.target instanceof Element && !event.target.closest("[data-project-menu]")) setProjectSectionMenu(null);
      if (taskMenu && event.target instanceof Element && !event.target.closest("[data-task-menu]")) setTaskMenu(null);
      if (accountSettingsOpen && event.target instanceof Node && !accountAreaRef.current?.contains(event.target)) setAccountSettingsOpen(false);
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && conversationMenuRef.current?.open) {
        conversationMenuRef.current.open = false;
        conversationMenuRef.current.querySelector("summary")?.focus();
      }
      if (event.key === "Escape") workspaceHeaderRef.current?.querySelectorAll<HTMLDetailsElement>("details[open]").forEach((panel) => { panel.open = false; panel.querySelector("summary")?.focus(); });
      if (event.key === "Escape") setProjectMenu(null);
      if (event.key === "Escape") setProjectSectionMenu(null);
      if (event.key === "Escape") setTaskMenu(null);
      if (event.key === "Escape") setAccountSettingsOpen(false);
    };
    const closeSidebarMenus = () => { setProjectMenu(null); setProjectSectionMenu(null); setTaskMenu(null); };
    document.addEventListener("pointerdown", closeMenu);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("resize", closeSidebarMenus);
    return () => {
      document.removeEventListener("pointerdown", closeMenu);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("resize", closeSidebarMenus);
    };
  }, [accountSettingsOpen, projectMenu, projectSectionMenu, taskMenu]);

  function handleMessagesScroll(event: React.UIEvent<HTMLDivElement>) {
    const messages = event.currentTarget;
    const scrollingUp = messages.scrollTop < lastScrollTopRef.current - 1;
    autoFollowRef.current = resolveScrollFollow({
      previousScrollTop: lastScrollTopRef.current,
      scrollTop: messages.scrollTop,
      scrollHeight: messages.scrollHeight,
      clientHeight: messages.clientHeight,
      following: autoFollowRef.current,
    });
    lastScrollTopRef.current = messages.scrollTop;
    if (scrollingUp && messages.scrollTop <= 80) void loadOlderMessages();
  }

  async function loadOlderMessages() {
    const current = detail;
    const conversationId = current?.conversation.id;
    const before = current?.messagePage.nextCursor;
    if (!conversationId || !current.messagePage.hasMore || !before || loadingOlderMessagesRef.current) return;
    loadingOlderMessagesRef.current = true;
    setLoadingOlderMessages(true);
    try {
      const result = await api.conversationMessages(conversationId, before);
      if (selectedIdRef.current !== conversationId) return;
      const messages = messagesRef.current;
      prependScrollRestoreRef.current = messages
        ? { scrollTop: messages.scrollTop, scrollHeight: messages.scrollHeight }
        : null;
      setDetail((latest) => latest?.conversation.id === conversationId
        ? {
            ...latest,
            messages: mergeMessagePages(result.messages, latest.messages),
            messagePage: result.messagePage,
          }
        : latest);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "更早消息加载失败");
    } finally {
      loadingOlderMessagesRef.current = false;
      if (selectedIdRef.current === conversationId) setLoadingOlderMessages(false);
    }
  }

  async function loadMoreConversations() {
    if (session.projectMode) return;
    if (!conversationHasMore || conversationListLoadingRef.current) return;
    conversationListLoadingRef.current = true;
    setConversationListLoading(true);
    try {
      const current = conversationsRef.current;
      const requestedProjectId = activeProjectIdRef.current;
      const requestedQuery = queryRef.current;
      const result = await api.conversations({
        projectId: session.projectMode ? requestedProjectId ?? undefined : undefined,
        query: requestedQuery,
        limit: CONVERSATION_PAGE_SIZE,
        offset: current.length,
      });
      if (activeProjectIdRef.current !== requestedProjectId || queryRef.current !== requestedQuery) return;
      const known = new Set(current.map((item) => item.id));
      const combined = [...current, ...result.conversations.filter((item) => !known.has(item.id))];
      conversationLimitRef.current = combined.length;
      setConversations(combined);
      setConversationTotal(result.total);
      setConversationHasMore(result.hasMore);
      if (!requestedQuery && requestedProjectId) {
        setProjects((projects) => projects.map((project) => project.id === requestedProjectId ? { ...project, conversation_count: result.total } : project));
      }
    }
    catch (reason) {
      setError(reason instanceof Error ? reason.message : "更多任务加载失败");
    } finally {
      conversationListLoadingRef.current = false;
      setConversationListLoading(false);
    }
  }

  function handleConversationListScroll(event: React.UIEvent<HTMLDivElement>) {
    setTaskMenu(null);
    if (session.projectMode) return;
    const list = event.currentTarget;
    if (list.scrollHeight - list.scrollTop - list.clientHeight <= 80) void loadMoreConversations();
  }

  async function loadMoreProjectConversations(projectId: string) {
    const current = projectConversationPagesRef.current[projectId];
    if (!current?.hasMore || projectPageLoading[projectId]) return;
    const requestGeneration = projectPageGenerationRef.current[projectId] ?? 0;
    const searchGeneration = projectSearchGenerationRef.current;
    const requestedQuery = queryRef.current;
    setProjectPageLoading((loading) => ({ ...loading, [projectId]: true }));
    try {
      if (requestedQuery) {
        const searchQuery = requestedQuery;
        const publish = (batch: { conversations: Conversation[]; hasMore: boolean }) => {
          if (projectSearchGenerationRef.current !== searchGeneration
            || (projectPageGenerationRef.current[projectId] ?? 0) !== requestGeneration
            || queryRef.current !== searchQuery
            || isProjectCollapsed(projectId)) return;
          storeProjectConversationPage(projectId, retainProjectConversationPage({
            conversations: batch.conversations,
            total: batch.conversations.length + (batch.hasMore ? 1 : 0),
            hasMore: batch.hasMore,
            nextOffset: batch.hasMore ? batch.conversations.length : null,
          }, projectId));
        };
        const batch = await loadProjectSearchBatch(
          projectId,
          searchQuery,
          PROJECT_CONVERSATION_PAGE_SIZE,
          current.conversations,
          publish,
          searchGeneration,
          requestGeneration,
        );
        publish(batch);
        return;
      }
      const result = await api.conversations({
        projectId,
        query: requestedQuery,
        limit: PROJECT_CONVERSATION_PAGE_SIZE,
        offset: current.nextOffset ?? current.conversations.length,
      });
      if (projectSearchGenerationRef.current !== searchGeneration || queryRef.current !== requestedQuery) return;
      const known = new Set(current.conversations.map((conversation) => conversation.id));
      const conversations = [...current.conversations, ...result.conversations.filter((conversation) => !known.has(conversation.id))];
      const expandedPage = retainProjectConversationPage({ ...result, conversations }, projectId);
      const page = (projectPageGenerationRef.current[projectId] ?? 0) === requestGeneration
        ? expandedPage
        : resetProjectConversationPage(expandedPage, PROJECT_CONVERSATION_PAGE_SIZE);
      storeProjectConversationPage(projectId, page);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "更多项目任务加载失败");
    } finally {
      if (projectSearchGenerationRef.current === searchGeneration
        && (projectPageGenerationRef.current[projectId] ?? 0) === requestGeneration
        && queryRef.current === requestedQuery) {
        setProjectPageLoading((loading) => ({ ...loading, [projectId]: false }));
      }
    }
  }

  async function loadProjectPage(projectId: string, force = false) {
    const requestKey = JSON.stringify([projectId, projectSearchGenerationRef.current, projectPageGenerationRef.current[projectId] ?? 0]);
    if ((!force && projectConversationPagesRef.current[projectId]) || projectPageRequestsRef.current.has(requestKey)) return;
    projectPageRequestsRef.current.add(requestKey);
    const searchGeneration = projectSearchGenerationRef.current;
    const pageGeneration = projectPageGenerationRef.current[projectId] ?? 0;
    const requestedQuery = queryRef.current;
    setProjectPageLoading((loading) => ({ ...loading, [projectId]: true }));
    try {
      const searchQuery = requestedQuery;
      const publish = (batch: { conversations: Conversation[]; hasMore: boolean; total?: number; nextOffset?: number | null }) => {
        if (projectSearchGenerationRef.current !== searchGeneration
          || (projectPageGenerationRef.current[projectId] ?? 0) !== pageGeneration
          || queryRef.current !== searchQuery
          || isProjectCollapsed(projectId)) return;
        storeProjectConversationPage(projectId, retainProjectConversationPage({
          conversations: batch.conversations,
          total: batch.total ?? batch.conversations.length + (batch.hasMore ? 1 : 0),
          hasMore: batch.hasMore,
          nextOffset: batch.nextOffset ?? (batch.hasMore ? batch.conversations.length : null),
        }, projectId));
      };
      if (searchQuery) delete projectSearchStateRef.current[projectId];
      const limit = Math.max(PROJECT_CONVERSATION_PAGE_SIZE, projectConversationPagesRef.current[projectId]?.conversations?.length ?? 0);
      const batch = searchQuery
        ? await loadProjectSearchBatch(projectId, searchQuery, PROJECT_CONVERSATION_PAGE_SIZE, [], publish, searchGeneration, pageGeneration)
        : await api.conversations({ projectId, limit, offset: 0 });
      publish(batch);
    } catch {
      if (projectSearchGenerationRef.current === searchGeneration && queryRef.current === requestedQuery
        && (projectPageGenerationRef.current[projectId] ?? 0) === pageGeneration) {
        setProjectPageFailed(current => ({ ...current, [projectId]: true }));
      }
    } finally {
      projectPageRequestsRef.current.delete(requestKey);
      if (projectSearchGenerationRef.current === searchGeneration
        && (projectPageGenerationRef.current[projectId] ?? 0) === pageGeneration
        && queryRef.current === requestedQuery) {
        setProjectPageLoading((loading) => ({ ...loading, [projectId]: false }));
      }
    }
  }

  function resetProjectExpansion(projectId: string) {
    const current = projectConversationPagesRef.current[projectId];
    if (!current) return;
    const page = resetProjectConversationPage(current, PROJECT_CONVERSATION_PAGE_SIZE);
    projectConversationPagesRef.current = { ...projectConversationPagesRef.current, [projectId]: page };
    setProjectConversationPages((pages) => ({ ...pages, [projectId]: page }));
    if (activeProjectIdRef.current === projectId) {
      setConversations(page.conversations);
      setConversationTotal(page.total);
      setConversationHasMore(page.hasMore);
    }
  }

  function toggleProject(projectId: string) {
    const collapsing = !isProjectCollapsed(projectId);
    if (queryRef.current) {
      const value = { query: queryRef.current, values: { ...(searchProjectCollapseRef.current.query === queryRef.current ? searchProjectCollapseRef.current.values : {}), [projectId]: collapsing } };
      searchProjectCollapseRef.current = value;
      setSearchProjectCollapse(value);
    } else {
      const collapsed = { ...collapsedProjectsRef.current, [projectId]: collapsing };
      collapsedProjectsRef.current = collapsed;
      setCollapsedProjects(collapsed);
    }
    if (collapsing) {
      projectPageGenerationRef.current[projectId] = (projectPageGenerationRef.current[projectId] ?? 0) + 1;
      resetProjectExpansion(projectId);
    } else {
      if (queryRef.current) {
        const pages = { ...projectConversationPagesRef.current };
        delete pages[projectId];
        projectConversationPagesRef.current = pages;
        setProjectConversationPages(pages);
        delete projectSearchStateRef.current[projectId];
      }
      void loadProjectPage(projectId, true);
    }
    if (queryRef.current) return; // Search expansion is temporary.
    const previousSave = projectCollapseSaveQueueRef.current.get(projectId) ?? Promise.resolve();
    const save = previousSave.catch(() => undefined).then(async () => {
      await api.updateProjectSidebarCollapsed(projectId, collapsing);
    });
    projectCollapseSaveQueueRef.current.set(projectId, save);
    void save.catch(async (reason) => {
      if (projectCollapseSaveQueueRef.current.get(projectId) !== save) return;
      try {
        const result = await api.projects();
        setProjects(result.projects);
        const serverCollapsed = Object.fromEntries(result.projects.map((project) => [project.id, Boolean(project.sidebar_collapsed)]));
        collapsedProjectsRef.current = serverCollapsed;
        setCollapsedProjects(serverCollapsed);
      } catch { /* Keep the original save error as the useful message. */ }
      setError(reason instanceof Error ? reason.message : "项目展开状态保存失败");
    }).finally(() => {
      if (projectCollapseSaveQueueRef.current.get(projectId) === save) projectCollapseSaveQueueRef.current.delete(projectId);
    });
  }

  function dismissOpeningComposer() {
    openingScopeRef.current = null;
    setOpeningScope(null);
  }

  function acceptManualConversationSelection() {
    // A user's selection supersedes startup restoration, including validation
    // that was already in flight when the user clicked a visible search hit.
    dismissOpeningComposer();
    cancelConversationLink();
    conversationSelectionReadyRef.current = true;
    setConversationSelectionReady(true);
  }

  function selectProject(projectId: string) {
    if (!leaveRecurring()) return;
    setParaVisible(false); setOpportunityVisible(false);
    if (projectId === activeProjectIdRef.current) return;
    acceptManualConversationSelection();
    writeStoredSelection(browserStorage, selectionStorageKeys.project, projectId);
    activeProjectIdRef.current = projectId;
    queryRef.current = "";
    setQuery("");
    setActiveProjectId(projectId);
    retainedConversationRef.current = null;
    retainedConversationNeedsNaturalPageRef.current = null;
    selectedIdRef.current = null;
    setSelectedId(null);
    const page = projectConversationPagesRef.current[projectId];
    setConversations(page?.conversations ?? []);
    setConversationTotal(page?.total ?? 0);
    setConversationHasMore(page?.hasMore ?? false);
    if (!page) void loadProjectPage(projectId);
  }

  function selectProjectConversation(projectId: string, conversationId: string) {
    if (!leaveRecurring()) return;
    acceptManualConversationSelection();
    setParaVisible(false); setOpportunityVisible(false);
    const conversation = projectConversationPagesRef.current[projectId]?.conversations.find((item) => item.id === conversationId);
    if (conversation) {
      retainedConversationRef.current = conversation;
      retainedConversationNeedsNaturalPageRef.current = queryRef.current
        ? { id: conversation.id, projectId }
        : null;
    }
    if (projectId !== activeProjectIdRef.current) {
      writeStoredSelection(browserStorage, selectionStorageKeys.project, projectId);
      activeProjectIdRef.current = projectId;
      setActiveProjectId(projectId);
    }
    const page = projectConversationPagesRef.current[projectId];
    if (page && conversation) {
      const retained = retainProjectConversationPage(page, projectId);
      projectConversationPagesRef.current = { ...projectConversationPagesRef.current, [projectId]: retained };
      setProjectConversationPages((pages) => ({ ...pages, [projectId]: retained }));
      conversationsRef.current = retained.conversations;
      setConversations(retained.conversations);
      setConversationTotal(retained.total);
      setConversationHasMore(retained.hasMore);
    }
    selectedIdRef.current = conversationId;
    setSelectedId(conversationId);
  }

  function selectConversation(conversation: Conversation) {
    if (!leaveRecurring()) return;
    acceptManualConversationSelection();
    setParaVisible(false); setOpportunityVisible(false);
    retainedConversationRef.current = conversation;
    retainedConversationNeedsNaturalPageRef.current = null;
    selectedIdRef.current = conversation.id;
    setSelectedId(conversation.id);
  }

  async function renameProject(project: Project) {
    const name = window.prompt("新的项目名称", project.name)?.trim();
    if (!name || name === project.name) return;
    try {
      const result = await api.renameProject(project.id, name);
      setProjects((current) => current.map((item) => item.id === project.id ? { ...item, ...result.project } : item));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "项目重命名失败"); }
  }

  useLayoutEffect(() => {
    const panel = projectMenuPanelRef.current;
    if (!panel || !projectMenu) return;
    const bounds = panel.getBoundingClientRect();
    if (bounds.bottom > window.innerHeight - 8) {
      const top = Math.max(8, window.innerHeight - bounds.height - 8);
      setProjectMenu((current) => current ? { ...current, top } : current);
    }
  }, [projectMenu?.projectId]);

  async function markProjectSeen(project: Project) {
    if (markingProjectsSeenRef.current.has(project.id)) return;
    markingProjectsSeenRef.current.add(project.id);
    setMarkingProjectsSeen((current) => ({ ...current, [project.id]: true }));
    setProjectMenu(null);
    setError(""); setNotice("");
    const snapshot = new Map((projectConversationPagesRef.current[project.id]?.conversations ?? []).map((item) => [item.id, item]));
    try {
      const result = await api.markProjectSeen(project.id);
      // Also clear retained/body-search rows that a normal list refresh omits.
      // Leave any newer local result alone until the server refresh below.
      const acknowledge = (item: Conversation): Conversation => {
        const previous = snapshot.get(item.id);
        return previous && item.updated_at === previous.updated_at && item.unread_anchor_message_id === previous.unread_anchor_message_id
          ? { ...item, has_unread_result: 0, unread_anchor_message_id: null } : item;
      };
      const page = projectConversationPagesRef.current[project.id];
      if (page) storeProjectConversationPage(project.id, { ...page, conversations: page.conversations.map(acknowledge) });
      if (retainedConversationRef.current) retainedConversationRef.current = acknowledge(retainedConversationRef.current);
      setDetail((current) => current ? { ...current, conversation: acknowledge(current.conversation) } : current);
      // Fetch current state instead of blindly clearing a possibly newer result.
      await refreshList(false, project.id);
      setNotice(result.updatedCount ? `已去掉“${project.name}”的所有未读，新结果仍会正常提醒。` : `“${project.name}”没有未读任务。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "去掉未读失败，请重试");
    } finally {
      markingProjectsSeenRef.current.delete(project.id);
      setMarkingProjectsSeen((current) => ({ ...current, [project.id]: false }));
    }
  }

  function toggleProjectMenu(project: Project, button: HTMLButtonElement) {
    if (projectMenu?.projectId === project.id) { setProjectMenu(null); return; }
    setProjectSectionMenu(null);
    setTaskMenu(null);
    const bounds = button.getBoundingClientRect();
    const width = 176;
    const height = project.executor_id.startsWith("remote:") ? 300 : 220;
    const top = bounds.bottom + 6 + height <= window.innerHeight - 8
      ? bounds.bottom + 6
      : Math.max(8, bounds.top - height - 6);
    const left = Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8));
    setProjectMenu({ projectId: project.id, top, left });
  }

  function toggleProjectSectionMenu(button: HTMLButtonElement) {
    if (projectSectionMenu) { setProjectSectionMenu(null); return; }
    setProjectMenu(null);
    setTaskMenu(null);
    const bounds = button.getBoundingClientRect();
    const width = 176;
    const height = 56;
    const top = bounds.bottom + 6 + height <= window.innerHeight - 8
      ? bounds.bottom + 6
      : Math.max(8, bounds.top - height - 6);
    const left = Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8));
    setProjectSectionMenu({ top, left });
  }

  function toggleTaskMenu(conversation: Conversation, button: HTMLButtonElement) {
    if (taskMenu?.conversationId === conversation.id) { setTaskMenu(null); return; }
    setProjectMenu(null);
    const bounds = button.getBoundingClientRect();
    const width = 210;
    const height = conversation.active_wake_count ? 260 : 252;
    const top = bounds.bottom + 6 + height <= window.innerHeight - 8
      ? bounds.bottom + 6
      : Math.max(8, bounds.top - height - 6);
    const left = Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8));
    setTaskMenu({ conversationId: conversation.id, top, left });
  }

  async function archiveProject(project: Project) {
    setProjectMenu(null);
    if (!window.confirm(`归档项目“${project.name}”？\n\n项目和历史任务不会被删除。以后重新添加同一文件夹时会全部恢复。`)) return;
    setError("");
    try {
      await api.archiveProject(project.id);
      const projectIndex = projects.findIndex((candidate) => candidate.id === project.id);
      const remaining = projects.filter((candidate) => candidate.id !== project.id);
      setProjects(remaining);
      const pages = { ...projectConversationPagesRef.current };
      delete pages[project.id];
      projectConversationPagesRef.current = pages;
      setProjectConversationPages(pages);
      setProjectPageLoading((current) => { const next = { ...current }; delete next[project.id]; return next; });
      setSyncingProjects((current) => { const next = { ...current }; delete next[project.id]; return next; });
      const collapsed = { ...collapsedProjectsRef.current };
      delete collapsed[project.id];
      collapsedProjectsRef.current = collapsed;
      setCollapsedProjects(collapsed);
      if (activeProjectIdRef.current === project.id) {
        const nextProject = remaining[Math.min(Math.max(projectIndex, 0), remaining.length - 1)] ?? null;
        const nextProjectId = nextProject?.id ?? null;
        activeProjectIdRef.current = nextProjectId;
        setActiveProjectId(nextProjectId);
        writeStoredSelection(browserStorage, selectionStorageKeys.project, nextProjectId);
        const nextPage = nextProjectId ? pages[nextProjectId] : undefined;
        setConversations(nextPage?.conversations ?? []);
        setConversationTotal(nextPage?.total ?? 0);
        setConversationHasMore(nextPage?.hasMore ?? false);
        setSelectedId(null);
      }
      setNotice(`项目“${project.name}”已归档；重新添加同一文件夹即可恢复历史任务。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "项目归档失败");
    }
  }

  function projectCreated(project: Project) {
    setProjects((current) => [...current, project]);
    setProjectConversationPages((current) => ({ ...current, [project.id]: { conversations: [], total: 0, hasMore: false, nextOffset: null } }));
    setCollapsedProjects((current) => ({ ...current, [project.id]: false }));
    setProjectDialogOpen(false);
    selectProject(project.id);
  }

  function beginProjectDrag(event: DragEvent<HTMLDivElement>, projectId: string) {
    if ((event.target as HTMLElement).closest(".project-actions")) { event.preventDefault(); return; }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", `project:${projectId}`);
    setDraggedConversation(null);
    setConversationDropTarget(null);
    setConversationProjectDropTarget(null);
    setDraggedProjectId(projectId);
  }

  function projectDragOver(event: DragEvent<HTMLDivElement>, projectId: string) {
    if (draggedConversation) {
      if (draggedConversation.projectId === projectId) return;
      const project = projects.find((candidate) => candidate.id === projectId);
      if (!project) return;
      const reason = conversationProjectMoveBlockReason(draggedConversation, project, projects);
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = reason ? "none" : "move";
      setConversationDropTarget(null);
      setConversationProjectDropTarget({ projectId, allowed: !reason, reason });
      return;
    }
    if (!draggedProjectId || draggedProjectId === projectId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setProjectDropTarget({ id: projectId, placement: projectDropPlacement(event) });
  }

  async function persistProjectDrop(sourceId: string, targetId: string, placement: DropPlacement) {
    if (sourceId === targetId) return;
    const previous = projects;
    const reordered = moveRelative(previous, sourceId, targetId, placement);
    setProjects(reordered);
    setDraggedProjectId(null);
    setProjectDropTarget(null);
    try { await api.reorderProjects(reordered.map((project) => project.id)); }
    catch (reason) {
      setProjects(previous);
      setError(reason instanceof Error ? reason.message : "调整项目顺序失败");
    }
  }

  async function dropProject(event: DragEvent<HTMLDivElement>, targetId: string) {
    event.stopPropagation();
    if (draggedConversation && draggedConversation.projectId !== targetId) {
      event.preventDefault();
      const targetProject = projects.find((project) => project.id === targetId);
      if (targetProject) await persistConversationProjectDrop(draggedConversation, targetProject);
      return;
    }
    if (!draggedProjectId || draggedProjectId === targetId) return;
    event.preventDefault();
    await persistProjectDrop(draggedProjectId, targetId, projectDropTarget?.id === targetId ? projectDropTarget.placement : projectDropPlacement(event));
  }

  function projectListDragOver(event: DragEvent<HTMLDivElement>) {
    if (!draggedProjectId || !projectDropTarget) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }

  async function dropProjectInList(event: DragEvent<HTMLDivElement>) {
    if (!draggedProjectId || !projectDropTarget) return;
    event.preventDefault();
    await persistProjectDrop(draggedProjectId, projectDropTarget.id, projectDropTarget.placement);
  }

  function beginConversationDrag(event: DragEvent<HTMLDivElement>, conversation: Conversation, projectId: string) {
    if (queryRef.current || (event.target as HTMLElement).closest(".row-actions")) { event.preventDefault(); return; }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", `conversation:${conversation.id}`);
    setDraggedProjectId(null);
    setProjectDropTarget(null);
    setDraggedConversation({
      id: conversation.id,
      projectId,
      pinned: Boolean(conversation.pinned_at),
      title: conversation.title,
      projectMoveBlocked: Boolean(conversation.project_move_blocked || conversation.is_dot_coordinator),
    });
  }

  function conversationDragOver(event: DragEvent<HTMLDivElement>, conversation: Conversation, projectId: string) {
    if (!draggedConversation || draggedConversation.id === conversation.id || draggedConversation.projectId !== projectId || draggedConversation.pinned !== Boolean(conversation.pinned_at)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setConversationProjectDropTarget(null);
    setConversationDropTarget({ id: conversation.id, placement: dropPlacement(event) });
  }

  async function persistConversationDrop(source: ConversationDrag, target: Conversation, projectId: string, placement: DropPlacement) {
    if (!source || source.id === target.id || source.projectId !== projectId || source.pinned !== Boolean(target.pinned_at)) return;
    const previous = projectConversationPagesRef.current[projectId];
    if (!previous) return;
    const page = { ...previous, conversations: moveRelative(previous.conversations, source.id, target.id, placement) };
    projectConversationPagesRef.current = { ...projectConversationPagesRef.current, [projectId]: page };
    setProjectConversationPages((pages) => ({ ...pages, [projectId]: page }));
    if (activeProjectIdRef.current === projectId) setConversations(page.conversations);
    setDraggedConversation(null);
    setConversationDropTarget(null);
    setConversationProjectDropTarget(null);
    try { await api.moveConversation(source.id, target.id, placement); }
    catch (reason) {
      projectConversationPagesRef.current = { ...projectConversationPagesRef.current, [projectId]: previous };
      setProjectConversationPages((pages) => ({ ...pages, [projectId]: previous }));
      if (activeProjectIdRef.current === projectId) setConversations(previous.conversations);
      setError(reason instanceof Error ? reason.message : "调整任务顺序失败");
    }
  }

  async function dropConversation(event: DragEvent<HTMLDivElement>, target: Conversation, projectId: string) {
    const source = draggedConversation;
    if (!source || source.id === target.id || source.projectId !== projectId || source.pinned !== Boolean(target.pinned_at)) return;
    event.preventDefault();
    event.stopPropagation();
    await persistConversationDrop(source, target, projectId, conversationDropTarget?.id === target.id ? conversationDropTarget.placement : dropPlacement(event));
  }

  async function persistConversationProjectDrop(source: ConversationDrag, targetProject: Project) {
    const reason = conversationProjectMoveBlockReason(source, targetProject, projects);
    setDraggedConversation(null);
    setConversationDropTarget(null);
    setConversationProjectDropTarget(null);
    if (reason) {
      setNotice(reason);
      return;
    }
    setError("");
    setNotice("");
    try {
      const result = await api.moveConversationToProject(source.id, targetProject.id);
      if (!result.moved) return;
      if (collapsedProjectsRef.current[targetProject.id]) toggleProject(targetProject.id);
      syncConversation(result.conversation);
      if (selectedIdRef.current === source.id) {
        writeStoredSelection(browserStorage, selectionStorageKeys.project, targetProject.id);
        activeProjectIdRef.current = targetProject.id;
        setActiveProjectId(targetProject.id);
        setSelectedId(source.id);
      }
      await Promise.all([
        refreshList(true, result.fromProjectId),
        refreshList(true, result.toProjectId),
        selectedIdRef.current === source.id ? refreshDetail(source.id) : Promise.resolve(null),
      ]);
      setNotice(`任务“${source.title}”已移到项目“${targetProject.display_name || targetProject.name}”；历史和附件已保留，项目文件未复制。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "移动任务失败");
    }
  }

  function beginTouchDrag(event: ReactPointerEvent<HTMLElement>, drag: TouchDrag) {
    if (event.pointerType === "mouse") return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    touchDragRef.current = drag;
    if (drag.kind === "project") {
      setDraggedConversation(null);
      setConversationDropTarget(null);
      setConversationProjectDropTarget(null);
      setDraggedProjectId(drag.sourceId);
    } else {
      setDraggedProjectId(null);
      setProjectDropTarget(null);
      setDraggedConversation({
        id: drag.sourceId,
        projectId: drag.projectId,
        pinned: drag.pinned,
        title: drag.title,
        projectMoveBlocked: drag.projectMoveBlocked,
      });
    }
  }

  function moveTouchDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = touchDragRef.current;
    if (!drag) return;
    event.preventDefault();
    const clearTarget = () => {
      delete drag.targetId;
      delete drag.placement;
      if (drag.kind === "project") {
        setProjectDropTarget(null);
      } else {
        delete drag.targetKind;
        delete drag.targetProjectId;
        setConversationDropTarget(null);
        setConversationProjectDropTarget(null);
      }
    };
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (drag.kind === "project") {
      const target = hit?.closest<HTMLElement>(".project-group[data-project-id]");
      const targetId = target?.dataset.projectId;
      if (!target || !targetId || targetId === drag.sourceId) { clearTarget(); return; }
      drag.targetId = targetId;
      const dropElement = target.querySelector<HTMLElement>(".project-row") ?? target;
      drag.placement = elementDropPlacement(dropElement, event.clientY);
      setProjectDropTarget({ id: targetId, placement: drag.placement });
      return;
    }

    const conversationTarget = hit?.closest<HTMLElement>("[data-conversation-id]");
    const targetConversationId = conversationTarget?.dataset.conversationId;
    const targetConversationProjectId = conversationTarget?.dataset.projectId;
    const targetPinned = conversationTarget?.dataset.pinned === "true";
    if (conversationTarget && targetConversationId && targetConversationId !== drag.sourceId
      && targetConversationProjectId === drag.projectId && targetPinned === drag.pinned) {
      drag.targetKind = "conversation";
      drag.targetId = targetConversationId;
      delete drag.targetProjectId;
      drag.placement = elementDropPlacement(conversationTarget, event.clientY);
      setConversationProjectDropTarget(null);
      setConversationDropTarget({ id: targetConversationId, placement: drag.placement });
      return;
    }

    const projectTarget = hit?.closest<HTMLElement>(".project-group[data-project-id]");
    const targetProjectId = projectTarget?.dataset.projectId;
    if (!targetProjectId || targetProjectId === drag.projectId) { clearTarget(); return; }
    const targetProject = projects.find((project) => project.id === targetProjectId);
    if (!targetProject) { clearTarget(); return; }
    const source: ConversationDrag = {
      id: drag.sourceId,
      projectId: drag.projectId,
      pinned: drag.pinned,
      title: drag.title,
      projectMoveBlocked: drag.projectMoveBlocked,
    };
    const reason = conversationProjectMoveBlockReason(source, targetProject, projects);
    drag.targetKind = "project";
    drag.targetProjectId = targetProjectId;
    delete drag.targetId;
    delete drag.placement;
    setConversationDropTarget(null);
    setConversationProjectDropTarget({ projectId: targetProjectId, allowed: !reason, reason });
  }

  function endTouchDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = touchDragRef.current;
    touchDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!drag) return;
    if (drag.kind === "project") {
      if (drag.targetId && drag.placement) void persistProjectDrop(drag.sourceId, drag.targetId, drag.placement);
      else {
        setDraggedProjectId(null);
        setProjectDropTarget(null);
      }
      return;
    }
    const source: ConversationDrag = {
      id: drag.sourceId,
      projectId: drag.projectId,
      pinned: drag.pinned,
      title: drag.title,
      projectMoveBlocked: drag.projectMoveBlocked,
    };
    if (drag.targetKind === "conversation" && drag.targetId && drag.placement) {
      const target = projectConversationPagesRef.current[drag.projectId]?.conversations.find((conversation) => conversation.id === drag.targetId);
      if (target) {
        void persistConversationDrop(source, target, drag.projectId, drag.placement);
        return;
      }
    }
    if (drag.targetKind === "project" && drag.targetProjectId) {
      const targetProject = projects.find((project) => project.id === drag.targetProjectId);
      if (targetProject) {
        void persistConversationProjectDrop(source, targetProject);
        return;
      }
    }
    setDraggedConversation(null);
    setConversationDropTarget(null);
    setConversationProjectDropTarget(null);
  }

  function cancelTouchDrag(event: ReactPointerEvent<HTMLElement>) {
    touchDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDraggedProjectId(null); setProjectDropTarget(null); setDraggedConversation(null); setConversationDropTarget(null); setConversationProjectDropTarget(null);
  }

  function askAgentAbout(selectedText: string) {
    const normalized = normalizeAskAgentSelection(selectedText);
    if (!normalized) return;
    setAskAgentQuote(normalized.slice(0, ASK_AGENT_SELECTION_MAX_CHARS + 1));
    setComposerFocusRequest((request) => request + 1);
  }

  function connectJob(activeJob: Job) {
    if (connectedJobRef.current === activeJob.id && eventSourceRef.current?.readyState !== EventSource.CLOSED) {
      setActivitiesLoading(false);
      return;
    }
    eventSourceRef.current?.close();
    connectedJobRef.current = activeJob.id;
    setJob(activeJob); setSending(true);
    const after = lastEventJobRef.current === activeJob.id ? lastEventIdRef.current : 0;
    lastEventJobRef.current = activeJob.id;
    const source = new EventSource(`${BASE_PATH}/api/jobs/${activeJob.id}/events${after ? `?after=${after}` : ""}`);
    eventSourceRef.current = source;
    source.onmessage = (event) => {
      if (eventSourceRef.current !== source || selectedIdRef.current !== activeJob.conversation_id) return;
      const data = JSON.parse(event.data) as JobEvent;
      const seq = Number(event.lastEventId || data.seq || 0);
      const stored = { ...data, seq };
      if (data.type === "replay_complete") {
        setActivitiesLoading(false);
        return;
      }
      if (seq) {
        lastEventJobRef.current = activeJob.id;
        lastEventIdRef.current = Math.max(lastEventIdRef.current, seq);
      }
      if (data.type === "conversation_title") void refreshList();
      if (data.type && ["status", "progress"].includes(data.type)) setActivities((previous) => mergeJobEvents(previous, [stored]));
      const messageId = activeJob.message_id;
      const deliveryStatus = data.status;
      if (messageId && (deliveryStatus === "running" || deliveryStatus === "queued")) {
        setDetail(current => {
          const previous = current?.voiceDelivery?.[messageId];
          if (!current || !previous || current.activeJob?.id !== activeJob.id) return current;
          const state = voiceDeliveryProgress(previous, deliveryStatus, Boolean(data.inputAccepted));
          return { ...current, voiceWait: null, voiceDelivery: { ...current.voiceDelivery, [messageId]: state } };
        });
      }
      if (data.status === "running") setNotice((current) => current === MAINTENANCE_QUEUE_GUIDANCE ? "" : current);
      if (data.type && ["done", "failed", "delivery"].includes(data.type)) {
        setActivitiesLoading(false);
        source.close(); connectedJobRef.current = null;
        // Terminal job errors are rendered inline in the conversation, like the
        // native client. Keep the global toast for malformed terminal events only.
        if (data.type === "failed" && !data.message) setError("任务处理失败");
        void reconcile(activeJob.conversation_id);
      }
    };
    source.onerror = () => {
      if (eventSourceRef.current === source && selectedIdRef.current === activeJob.conversation_id) {
        window.setTimeout(() => void reconcile(activeJob.conversation_id), 250);
      }
    };
  }

  async function recoverMissingConversation(id: string) {
    const navigationGeneration = linkGenerationRef.current;
    if (selectedIdRef.current !== id) return;
    const missingProjectId = retainedConversationRef.current?.id === id
      ? retainedConversationRef.current.project_id
      : detail?.conversation.id === id
        ? detail.conversation.project_id
        : activeProjectIdRef.current;
    if (retainedConversationRef.current?.id === id) retainedConversationRef.current = null;
    forgetDraft(draftScopeFor(id)); draftCacheRef.current.delete(id);
    draftSyncedSignaturesRef.current.delete(id);
    draftMutationGenerationRef.current.delete(id);
    appliedDraftReadsRef.current.delete(id);
    discardDraftConflict(draftScopeFor(id));
    setConflictCopy.for(id, undefined);
    setRemoteConflict.for(id, undefined);

    const remaining = conversationsRef.current.filter((conversation) => conversation.id !== id);
    conversationsRef.current = remaining;
    setConversations(remaining);
    const nextPages = Object.fromEntries(Object.entries(projectConversationPagesRef.current).map(([projectId, page]) => [
      projectId,
      removeConversationFromPage(page, id),
    ]));
    projectConversationPagesRef.current = nextPages;
    setProjectConversationPages(nextPages);
    if (missingProjectId) {
      setProjects((current) => current.map((project) => project.id === missingProjectId
        ? { ...project, conversation_count: Math.max(0, project.conversation_count - 1) }
        : project));
    }

    writeStoredSelection(browserStorage, selectionStorageKeys.conversation, null);
    selectedIdRef.current = null;
    setSelectedId(null);
    setDetail(null);
    setError("");

    const items = await refreshList(false, missingProjectId ?? activeProjectIdRef.current, false).catch(() => remaining);
    if (selectedIdRef.current !== null || openingScopeRef.current || navigationGeneration !== linkGenerationRef.current) return;
    const next = chooseSelectedConversation(null, items.filter((conversation) => conversation.id !== id));
    selectedIdRef.current = next;
    setSelectedId(next);
  }

  async function reconcile(id: string, activate = false) {
    try {
      // Selecting a task already has its project page in memory.  Refresh the
      // sidebar only for background reconciliation (where ordering/status may
      // have changed), avoiding a duplicate list request during navigation.
      const value = await refreshDetail(id, activate);
      if (selectedIdRef.current !== id) return;
      if (conversationPollRef.current !== null) window.clearTimeout(conversationPollRef.current);
      conversationPollRef.current = null;
      syncConversation(value.conversation);
      if ("restoring" in value) {
        const state = value.state === "error" ? "error"
          : isTransientRestoreBlock(value.conversation.cold_storage_error) ? "waiting" : "restoring";
        setConversationLoad({ id, state });
        if (state !== "error") conversationPollRef.current = window.setTimeout(() => {
          conversationPollRef.current = null;
          if (selectedIdRef.current === id) void reconcile(id);
        }, 3_000);
        return;
      }
      setConversationLoad(null);
      if (!activate) void refreshList().catch(() => undefined);
      // The detail response already carries the same activity snapshot.  Do
      // not immediately fetch /activity again; the SSE stream is responsible
      // for subsequent changes.
      if (value.activeJob) connectJob(value.activeJob);
      else {
        eventSourceRef.current?.close(); eventSourceRef.current = null; connectedJobRef.current = null;
        const externallyRunning = value.conversation.external_status === "running";
        setSending(externallyRunning); setJob(null);
      }
    } catch (reason) {
      if (selectedIdRef.current !== id) return;
      if (conversationPollRef.current !== null) window.clearTimeout(conversationPollRef.current);
      conversationPollRef.current = null;
      if (explicitConversationRef.current === id) {
        setConversationLinkError(isApiErrorStatus(reason, 404)
          ? "会话不存在或当前账号无权访问。请检查链接，或从侧栏选择其他会话。"
          : "暂时无法打开此会话，请重试。");
        return;
      }
      if (isApiErrorStatus(reason, 404)) {
        await recoverMissingConversation(id);
        return;
      }
      // A transient list/network failure must not discard the selected task.
      setConversationLoad({ id, state: "error" });
      setError(reason instanceof Error ? reason.message : "状态刷新失败");
    }
  }

  useEffect(() => {
    if (!selectedId || job || !sending) return;
    let stopped = false;
    const poll = async () => {
      try {
        const activity = await refreshActivity(selectedId);
        if (stopped || selectedIdRef.current !== selectedId) return;
        if (activity.activeJob || activity.externalStatus !== "running") void reconcile(selectedId);
      } catch { /* The next push event or bounded poll can recover. */ }
    };
    const timer = window.setInterval(() => void poll(), 2_000);
    return () => { stopped = true; window.clearInterval(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id, refreshActivity, selectedId, sending]);

  useEffect(() => {
    if (!selectedId || detail?.conversation.id !== selectedId || !detail.pendingPrompts.some(prompt =>
      ["requested","sending"].includes(prompt.steer_state ?? "") || prompt.voiceSubmission && (["queued", "processing"].includes(prompt.voiceSubmission.state) || ["requested", "sending"].includes(prompt.voiceSubmission.steer_state ?? "")))) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && selectedIdRef.current === selectedId) void reconcile(selectedId);
    }, 3_000);
    return () => window.clearInterval(timer);
  // SSE is primary; this bounded refresh recovers a missed completion event.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, detail?.pendingPrompts]);

  useEffect(() => {
    const timers = new Map<string, number>();
    const conversations = new Map<string, Set<string>>();
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string; conversationId?: string }>).detail;
      if (!detail?.projectId || !detail.conversationId) return;
      const projectConversations = conversations.get(detail.projectId) ?? new Set<string>();
      projectConversations.add(detail.conversationId);
      conversations.set(detail.projectId, projectConversations);
      const currentTimer = timers.get(detail.projectId);
      if (currentTimer !== undefined) window.clearTimeout(currentTimer);
      const timer = window.setTimeout(() => {
        timers.delete(detail.projectId!);
        const changedConversations = conversations.get(detail.projectId!) ?? new Set<string>();
        conversations.delete(detail.projectId!);
        void refreshList(false, detail.projectId);
        const selected = selectedIdRef.current;
        if (selected && changedConversations.has(selected)) void reconcile(selected);
      }, 250);
      timers.set(detail.projectId, timer);
    };
    window.addEventListener("codex-web-conversation-changed", changed);
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      window.removeEventListener("codex-web-conversation-changed", changed);
    };
  }, [refreshList]);

  useEffect(() => {
    let timer: number | undefined;
    const changed = () => {
      const selected = selectedIdRef.current;
      if (!selected) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        if (selectedIdRef.current === selected) void refreshDetail(selected).catch(() => undefined);
      }, 250);
    };
    window.addEventListener("codex-web-executor-quota-changed", changed);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("codex-web-executor-quota-changed", changed);
    };
  }, [refreshDetail]);

  useEffect(() => {
    const moved = (event: Event) => {
      const move = (event as CustomEvent<{ conversationId?: string; fromProjectId?: string; toProjectId?: string }>).detail;
      if (!move?.conversationId || !move.fromProjectId || !move.toProjectId) return;
      void Promise.all([
        refreshList(true, move.fromProjectId),
        refreshList(true, move.toProjectId),
      ]);
      if (selectedIdRef.current !== move.conversationId) return;
      writeStoredSelection(browserStorage, selectionStorageKeys.project, move.toProjectId);
      activeProjectIdRef.current = move.toProjectId;
      setActiveProjectId(move.toProjectId);
      void refreshDetail(move.conversationId);
    };
    window.addEventListener("codex-web-conversation-moved", moved);
    return () => window.removeEventListener("codex-web-conversation-moved", moved);
  }, [refreshDetail, refreshList]);

  function newConversation(projectId = activeProjectIdRef.current ?? undefined, restoreOpening = false) {
    const key = projectId ?? "__default__";
    const openings = creatingConversationProjectsRef.current;
    const saved = restoreOpening ? readOpeningDraft(session.accountId!, key) : null;
    const existing = openings.get(key);
    const opening = (restoreOpening || existing?.scope === openingScopeRef.current ? existing : undefined) ?? { scope: saved?.scope ?? `opening:${crypto.randomUUID()}` };
    if (openingScopeRef.current === opening.scope && opening.request) return;
    if (!leaveRecurring()) return;
    // Finish saving any previous draft before the server looks for an empty
    // conversation to reuse, including a dirty draft in the current project.
    const previousId = selectedIdRef.current;
    let flushed: Promise<unknown> = Promise.resolve();
    if (previousId && !editingPendingRef.current && !composerMutationsRef.current.has(previousId) &&
      (inputRef.current || askAgentQuoteRef.current) &&
      composerDraftSignature(inputRef.current, askAgentQuoteRef.current) !== draftSyncedSignaturesRef.current.get(previousId)) {
      flushed = persistComposerDraft(previousId, inputRef.current, askAgentQuoteRef.current);
    }
    if (projectId && projectId !== activeProjectIdRef.current) selectProject(projectId);
    acceptManualConversationSelection();
    setParaVisible(false); setOpportunityVisible(false); setJudgmentVisible(false);
    queryRef.current = ""; setQuery("");
    if (projectId) setCollapsedProjects(current => ({ ...current, [projectId]: false }));
    if (restoreOpening && saved) setInput.for(opening.scope, saved.content);
    openings.set(key, opening);
    writeOpeningDraft(session.accountId!, key, {scope:opening.scope, content:setInput.get(opening.scope)});
    openingScopeRef.current = opening.scope;
    setOpeningScope(opening.scope);
    selectedIdRef.current = null; setSelectedId(null);
    setSidebarOpen(false);
    setError("");
    if (opening.request) return;
    opening.request = Promise.all([flushed, ...draftSaveQueuesRef.current.values()]).then(() => api.createConversation(projectId, !selections.hasPending(), opening.scope.slice("opening:".length))).then(result => {
      const id = result.conversation.id;
      const voiceBinding = bindOpeningVoiceDraft(session.accountId!, opening.scope.slice("opening:".length), id).catch(() => undefined);
      const content = setInput.get(opening.scope);
      const quoteExcerpt = setAskAgentQuote.get(opening.scope);
      const attachments = setFiles.get(opening.scope);
      composerSessionKeys.current.set(id, opening.scope);
      selections.opened(opening.scope, result.agentSelection);
      if (setSubmitting.get(opening.scope)) setSubmitting.for(id, true);
      if (!result.reused || content || quoteExcerpt || attachments.length) {
        setInput.for(id, content);
        setAskAgentQuote.for(id, quoteExcerpt);
        setFiles.for(id, attachments);
        draftCacheRef.current.set(id, { content, quoteExcerpt, composerDraft: null });
        if (content || quoteExcerpt) void persistComposerDraft(id, content, quoteExcerpt).then(() => forgetOpeningDraft(session.accountId!, key, opening.scope)).catch(() =>
          setError("新会话已创建，但草稿尚未同步。请在该会话重试。"));
      }
      if (openingScopeRef.current === opening.scope && !selectedIdRef.current && activeProjectIdRef.current === (projectId ?? null)) {
        dismissOpeningComposer();
        retainedConversationRef.current = result.conversation;
        selectedIdRef.current = id; setSelectedId(id);
      }
      if (!content && !quoteExcerpt) void voiceBinding.then(() => forgetOpeningDraft(session.accountId!, key, opening.scope));
      if (openings.get(key) === opening) openings.delete(key);
      setInput.for(opening.scope, ""); setAskAgentQuote.for(opening.scope, ""); setFiles.for(opening.scope, []);
      void refreshList(false, projectId ?? null).catch(reason => setError(reason instanceof Error ? reason.message : "任务列表刷新失败"));
      return result;
    }).catch(reason => {
      opening.request = undefined;
      setError(reason instanceof Error ? reason.message : "新会话创建失败，请重试新建");
      throw reason;
    });
    void opening.request.catch(() => undefined);
  }

  function createForComposer() {
    const opening = creatingConversationProjectsRef.current.get(activeProjectId ?? "__default__");
    if (opening && opening.scope === composerScope) {
      if (!opening.request) newConversation(activeProjectId ?? undefined);
      if (opening.request) return opening.request;
      throw new Error("新会话创建失败，请重试新建");
    }
    // The project welcome composer has no conversation yet. A pinned account
    // default may differ from the user's explicit choice for this first turn.
    return api.createConversation(activeProjectId ?? undefined, !selections.hasPending()).then(async created => {
      const id = created.conversation.id;
      const scope = composerSessionKeys.current.get(id) ?? id;
      const confirmed = created.agentSelection;
      selections.opened(scope, confirmed);
      if (choice?.explicit && selection && (confirmed.model !== selection.model || confirmed.reasoningEffort !== selection.reasoningEffort)) {
        await selections.save(scope, selection, async () => {
          if (!selectionSession.current) throw new Error("登录已变更");
          return (await api.updateAgentSelection(selection, id)).selection;
        });
        const saved = selections.get(scope);
        if (saved?.error || saved?.pending) throw new Error(saved.error || "模型选择已更改，请确认后重新发送。");
      }
      return created;
    });
  }

  async function requestContextHandoff() {
    const conversation = currentDetail?.conversation;
    if (!conversation || submitting) return;
    if (sending || currentDetail.pendingPrompts.length > 0 || conversation.active_wake_count > 0) {
      setNotice("请先等待当前执行、待发送消息或自动续跑计划结束，再生成交接摘要。");
      return;
    }
    if (!window.confirm("生成一份受限长度的交接摘要？\n\n摘要会在当前会话中执行；完成后仍需你确认，系统才会创建并启动新会话。")) return;
    if (conversationMenuRef.current) conversationMenuRef.current.open = false;
    setError(""); setNotice(""); setSubmitting(true);
    setActivities([{ kind: "status", label: "正在生成交接摘要" }]);
    try {
      await api.sendMessage(conversation.id, CONTEXT_HANDOFF_PROMPT, []);
      await reconcile(conversation.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "交接摘要任务提交失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function createConversationFromHandoff() {
    const source = currentDetail?.conversation;
    const handoff = currentDetail ? latestContextHandoff(currentDetail.messages) : null;
    if (!source || !handoff || submitting) return;
    if (!window.confirm(`用最新交接摘要在“${selectedProject?.display_name || selectedProject?.name || "当前项目"}”中新建并立即启动会话？\n\n原会话会保留，不会自动归档。`)) return;
    if (conversationMenuRef.current) conversationMenuRef.current.open = false;
    setError(""); setNotice(""); setSubmitting(true);
    let createdId = "";
    try {
      const created = await api.createConversation(source.project_id ?? undefined, false);
      createdId = created.conversation.id;
      await api.sendMessage(createdId, buildHandoffFirstTurn(handoff.summary), []);
      selections.opened(createdId, created.agentSelection);
      await refreshList(false, source.project_id);
      selectedIdRef.current = createdId;
      setSelectedId(createdId);
      setNotice(handoff.truncated ? "新会话已启动；交接摘要已按 12000 字符上限截断。" : "新会话已带着交接摘要启动，原会话仍然保留。" );
    } catch (reason) {
      if (createdId) {
        await refreshList(false, source.project_id).catch(() => undefined);
        selectedIdRef.current = createdId;
        setSelectedId(createdId);
      }
      setError(reason instanceof Error ? reason.message : "交接会话启动失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function syncProject(project: Project) {
    if (!project.executor_id.startsWith("remote:") || project.executor_status !== "online" || syncingProjects[project.id]) return;
    setError(""); setNotice(`正在从 ${project.machine_name} 刷新本机任务…`);
    setSyncingProjects((current) => ({ ...current, [project.id]: true }));
    try {
      const result = await api.syncProject(project.id);
      await refreshList(true, project.id);
      if (detail?.conversation.project_id === project.id && selectedIdRef.current) await refreshDetail(selectedIdRef.current);
      const summary = `已扫描 ${result.scanned} 个任务：新增 ${result.created} 个，更新 ${result.updated} 个，导入 ${result.importedMessages} 条消息和 ${result.importedActivities} 条处理记录${result.running ? `，${result.running} 个仍在本机执行` : ""}${result.truncated ? "；任务较多，本次仅同步最近 500 个" : ""}。`;
      setNotice(summary);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "远程项目同步失败");
      setNotice("");
    } finally {
      setSyncingProjects((current) => ({ ...current, [project.id]: false }));
    }
  }

  async function mergeCompletedDraftUpload(conversationId: string, upload: DraftUpload, result: { composerDraft: ComposerDraft; uploadedFiles: WorkFile[] }) {
    if (cancelledDraftUploadIdsRef.current.has(upload.id)) {
      await Promise.all(result.uploadedFiles.map((uploadedFile) => api.deleteConversationDraftFile(conversationId, uploadedFile.id)));
      return;
    }
    draftMutationGenerationRef.current.set(conversationId, (draftMutationGenerationRef.current.get(conversationId) ?? 0) + 1);
    const mergeUpload = (current: ComposerDraft | null): ComposerDraft => current ? {
      ...current,
      files: [...current.files, ...result.uploadedFiles.filter((uploadedFile) => !current.files.some((file) => file.id === uploadedFile.id))],
      updated_at: result.composerDraft.updated_at,
    } : result.composerDraft;
    setComposerDraft.for(conversationId, mergeUpload(setComposerDraft.get(conversationId)));
    if (selectedIdRef.current === conversationId && !editingPendingRef.current) {
      const merged = mergeUpload(composerDraftRef.current);
      composerDraftRef.current = merged;
      setComposerDraft(merged);
    }
    const cached = draftCacheRef.current.get(conversationId);
    const cachedDraft = mergeUpload(cached?.composerDraft ?? null);
    if (cached) draftCacheRef.current.set(conversationId, { ...cached, composerDraft: cachedDraft });
    else draftCacheRef.current.set(conversationId, {
      content: conversationId === selectedIdRef.current ? inputRef.current : result.composerDraft.content,
      quoteExcerpt: conversationId === selectedIdRef.current ? askAgentQuoteRef.current : result.composerDraft.quote_excerpt ?? "",
      composerDraft: cachedDraft,
    });
    if (selectedIdRef.current === conversationId) {
      const currentSignature = composerDraftSignature(inputRef.current, askAgentQuoteRef.current);
      setDraftSaveState(currentSignature === draftSyncedSignaturesRef.current.get(conversationId) ? "saved" : "unsaved");
    }
  }

  async function startResumableComposerUpload(conversationId: string, file: File, upload: DraftUpload) {
    let TusUpload: typeof import("tus-js-client").Upload;
    try {
      ({ Upload: TusUpload } = await import("tus-js-client"));
    } catch (reason) {
      setDraftUploads((current) => current.map((item) => item.id === upload.id ? { ...item, status: "error" } : item));
      setComposerError(reason instanceof Error ? reason.message : "无法加载断点续传组件，请检查网络后重试");
      return;
    }
    const client = new TusUpload(file, {
      endpoint: resumableUploadEndpoint(),
      chunkSize: RESUMABLE_UPLOAD_CHUNK_BYTES,
      retryDelays: [0, 1_000, 3_000, 5_000, 10_000, 20_000],
      removeFingerprintOnSuccess: true,
      storeFingerprintForResuming: true,
      headers: resumableUploadHeaders(),
      metadata: { filename: file.name, filetype: file.type || "application/octet-stream", conversationId },
      fingerprint: () => Promise.resolve(["codex-web", conversationId, file.name, file.type, file.size, file.lastModified].join("-")),
      onProgress(bytesUploaded, bytesTotal) {
        const progress = bytesTotal > 0 ? bytesUploaded / bytesTotal : 0;
        setDraftUploads((current) => current.map((item) => item.id === upload.id ? { ...item, progress, status: "uploading" } : item));
      },
      onShouldRetry(reason, retryAttempt) {
        if (cancelledDraftUploadIdsRef.current.has(upload.id)) return false;
        const status = (reason as { originalResponse?: { getStatus?: () => number } }).originalResponse?.getStatus?.();
        if (status && status < 500 && status !== 409 && status !== 423 && status !== 429) return false;
        setDraftUploads((current) => current.map((item) => item.id === upload.id ? { ...item, status: "retrying" } : item));
        return retryAttempt < 6;
      },
      onError(reason) {
        if (cancelledDraftUploadIdsRef.current.has(upload.id)) return;
        setDraftUploads((current) => current.map((item) => item.id === upload.id ? { ...item, status: "error" } : item));
        setComposerError(reason instanceof Error ? reason.message : "草稿附件断点续传失败，可点击继续重试");
      },
      onSuccess() {
        void (async () => {
          try {
            if (!client.url) throw new Error("服务器没有返回上传资源地址");
            const result = await api.resumableUploadResult(client.url);
            await mergeCompletedDraftUpload(conversationId, upload, result);
            draftTusUploadsRef.current.delete(upload.id);
            cancelledDraftUploadIdsRef.current.delete(upload.id);
            setDraftUploads((current) => current.filter((item) => item.id !== upload.id));
          } catch (reason) {
            setDraftUploads((current) => current.map((item) => item.id === upload.id ? { ...item, status: "error" } : item));
            setComposerError(reason instanceof Error ? reason.message : "上传完成登记失败，可点击继续恢复");
          }
        })();
      },
    });
    draftTusUploadsRef.current.set(upload.id, client);
    try {
      const previous = await client.findPreviousUploads();
      if (previous.length > 0) client.resumeFromPreviousUpload(previous[0]);
      client.start();
    } catch (reason) {
      setDraftUploads((current) => current.map((item) => item.id === upload.id ? { ...item, status: "error" } : item));
      setComposerError(reason instanceof Error ? reason.message : "无法启动断点续传");
    }
  }

  async function addComposerFiles(incoming: File[]) {
    if (incoming.length === 0) return;
    const conversationId = selectedIdRef.current;
    if (editingPendingRef.current || !conversationId) {
      setFiles((previous) => [...previous, ...incoming].slice(0, 12));
      return;
    }
    const available = Math.max(0, 12 - (composerDraftRef.current?.files.length ?? 0) - draftUploadsRef.current.length);
    const accepted = incoming.slice(0, available);
    if (accepted.length === 0) { setNotice("单个会话草稿最多包含 12 个附件。"); return; }
    const uploads = accepted.map((file): DraftUpload => ({
      id: crypto.randomUUID(), name: file.name, file, resumable: file.size >= RESUMABLE_UPLOAD_THRESHOLD_BYTES, progress: 0, status: "uploading",
    }));
    setDraftUploads((current) => [...current, ...uploads]);
    setComposerError("");
    await Promise.all(accepted.map(async (file, index) => {
      const upload = uploads[index];
      if (upload.resumable) {
        await startResumableComposerUpload(conversationId, file, upload);
        return;
      }
      const controller = new AbortController();
      draftUploadControllersRef.current.set(upload.id, controller);
      try {
        const result = await api.uploadConversationDraftFiles(conversationId, [file], controller.signal);
        await mergeCompletedDraftUpload(conversationId, upload, result);
      } catch (reason) {
        if (!controller.signal.aborted) setComposerError(reason instanceof Error ? reason.message : "草稿附件上传失败");
      } finally {
        draftUploadControllersRef.current.delete(upload.id);
        cancelledDraftUploadIdsRef.current.delete(upload.id);
        setDraftUploads((current) => current.filter((currentUpload) => currentUpload.id !== upload.id));
      }
    }));
  }

  function cancelComposerDraftUpload(uploadId: string) {
    cancelledDraftUploadIdsRef.current.add(uploadId);
    draftUploadControllersRef.current.get(uploadId)?.abort();
    const resumable = draftTusUploadsRef.current.get(uploadId);
    if (resumable) {
      draftTusUploadsRef.current.delete(uploadId);
      void resumable.abort(true).catch((reason) => setError(reason instanceof Error ? reason.message : "取消上传失败，服务器会在到期后自动清理"));
    }
    setDraftUploads((current) => current.filter((upload) => upload.id !== uploadId));
  }

  function pauseComposerDraftUpload(uploadId: string) {
    const upload = draftTusUploadsRef.current.get(uploadId);
    if (!upload) return;
    void upload.abort(false).then(() => {
      setDraftUploads((current) => current.map((item) => item.id === uploadId ? { ...item, status: "paused" } : item));
    }).catch((reason) => setError(reason instanceof Error ? reason.message : "暂停上传失败"));
  }

  function resumeComposerDraftUpload(uploadId: string) {
    const upload = draftTusUploadsRef.current.get(uploadId);
    if (!upload) return;
    setDraftUploads((current) => current.map((item) => item.id === uploadId ? { ...item, status: "uploading" } : item));
    upload.start();
  }

  async function removeComposerDraftFile(file: WorkFile) {
    const conversationId = selectedIdRef.current;
    if (!conversationId || file.id === "") return;
    const removing = removingDraftFilesRef.current.get(conversationId) ?? new Set<string>();
    if (removing.has(file.id)) return;
    removing.add(file.id);
    removingDraftFilesRef.current.set(conversationId,removing);
    setError("");
    try {
      const result = await api.deleteConversationDraftFile(conversationId, file.id);
      draftMutationGenerationRef.current.set(conversationId, (draftMutationGenerationRef.current.get(conversationId) ?? 0) + 1);
      if (selectedIdRef.current !== conversationId || editingPendingRef.current) return;
      composerDraftRef.current = result.composerDraft;
      setComposerDraft(result.composerDraft);
      const cached = draftCacheRef.current.get(conversationId);
      if (cached) {
        draftCacheRef.current.set(conversationId, { ...cached, composerDraft: result.composerDraft });
        if (composerDraftSignature(cached.content,cached.quoteExcerpt)!==draftSyncedSignaturesRef.current.get(conversationId)) {
          rememberDraft(draftScopeFor(conversationId),{content:cached.content,quoteExcerpt:cached.quoteExcerpt,
            revision:result.composerDraft?.updated_at??null,latestJob:latestDraftJobRef.current.get(conversationId)??null});
        }
      }
      const currentSignature = composerDraftSignature(inputRef.current, askAgentQuoteRef.current);
      setDraftSaveState(currentSignature === draftSyncedSignaturesRef.current.get(conversationId)
        ? result.composerDraft ? "saved" : "idle"
        : "unsaved");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "删除草稿附件失败"); }
    finally {
      removing.delete(file.id);
      if (!removing.size) removingDraftFilesRef.current.delete(conversationId);
    }
  }

  function beginComposerMutation(conversationId: string) {
    composerMutationsRef.current.set(conversationId, (composerMutationsRef.current.get(conversationId) ?? 0) + 1);
    if (selectedIdRef.current === conversationId && draftSaveTimerRef.current !== null) {
      window.clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      const remaining = (composerMutationsRef.current.get(conversationId) ?? 1) - 1;
      if (remaining > 0) composerMutationsRef.current.set(conversationId, remaining);
      else composerMutationsRef.current.delete(conversationId);
      // Invalidate reads started both before and during this mutation, even
      // when it failed. A later fresh read can resume cross-device hydration.
      draftMutationGenerationRef.current.set(conversationId, (draftMutationGenerationRef.current.get(conversationId) ?? 0) + 1);
    };
  }

  function resolveDraftConflict(useLocal:boolean) {
    if (!selectedId || editingPending || remoteConflict === undefined || submitting) return;
    const id=selectedId, remote=remoteConflict, scope=draftScopeFor(id);
    const server={content:remote?.content??"",quoteExcerpt:remote?.quote_excerpt??""};
    const local={content:setInput.get(id),quoteExcerpt:setAskAgentQuote.get(id)};
    const backup=useLocal?server:local;
    const next=useLocal?local:server;
    keepDraftConflict(scope,backup);
    setConflictCopy.for(id,backup);
    setRemoteConflict.for(id,undefined);
    draftMutationGenerationRef.current.set(id,(draftMutationGenerationRef.current.get(id)??0)+1);
    draftSyncedSignaturesRef.current.set(id,composerDraftSignature(server.content,server.quoteExcerpt));
    draftCacheRef.current.set(id,{...next,composerDraft:remote});
    composerDraftRef.current=remote;
    setComposerDraft.for(id,remote);
    if (useLocal) {
      rememberDraft(scope,{...local,revision:remote?.updated_at??null,latestJob:latestDraftJobRef.current.get(id)??null});
      void persistComposerDraft(id,local.content,local.quoteExcerpt).catch(()=>undefined);
    } else {
      setInput.for(id,next.content);
      setAskAgentQuote.for(id,next.quoteExcerpt);
      setDraftSaveState.for(id,remote?"saved":"idle");
    }
  }

  async function clearComposerDraft() {
    const conversationId = selectedIdRef.current;
    if (!conversationId || editingPendingRef.current || draftUploads.length > 0) return;
    if (!window.confirm("清空这个会话尚未发送的正文、引用和附件？")) return;
    setSubmitting(true);
    const finishMutation = beginComposerMutation(conversationId);
    try {
      await draftSaveQueue(conversationId);
      await api.deleteConversationDraft(conversationId);
      setRemoteConflict.for(conversationId,undefined);
      discardDraftConflict(draftScopeFor(conversationId));
      setConflictCopy.for(conversationId,undefined);
      draftMutationGenerationRef.current.set(conversationId, (draftMutationGenerationRef.current.get(conversationId) ?? 0) + 1);
      forgetDraft(draftScopeFor(conversationId)); draftCacheRef.current.delete(conversationId);
      setComposerDraft.for(conversationId, null); setInput.for(conversationId, ""); setAskAgentQuote.for(conversationId, ""); setFiles.for(conversationId, []);
      draftSyncedSignaturesRef.current.set(conversationId, composerDraftSignature("", ""));
      if (selectedIdRef.current === conversationId) {
        composerDraftRef.current = null; inputRef.current = ""; askAgentQuoteRef.current = "";
        setComposerDraft(null); setInput(""); setAskAgentQuote(""); setFiles([]); setDraftSaveState("idle");
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : "清空草稿失败"); }
    finally { finishMutation(); setSubmitting(false); }
  }

  async function persistVoiceDraft(conversationId: string | null, content: string, quoteExcerpt: string, transcriptionId: string, linkedIds?: string[]) {
    if (!conversationId) return;
    const selected = selectedIdRef.current === conversationId;
    const cached = draftCacheRef.current.get(conversationId);
    const cachedDraft = selected ? composerDraftRef.current : cached?.composerDraft ?? null;
    draftCacheRef.current.set(conversationId, { content, quoteExcerpt, composerDraft: cachedDraft });
    if (!setEditingPending.get(conversationId) && (!selected || !editingPendingRef.current)) {
      setInput.for(conversationId, content); setAskAgentQuote.for(conversationId, quoteExcerpt);
    }
    if (selected && !editingPendingRef.current) {
      inputRef.current = content;
      askAgentQuoteRef.current = quoteExcerpt;
      setDraftSaveState.for(conversationId, "unsaved");
    }
    await persistComposerDraft(conversationId, content, quoteExcerpt, false, linkedIds ?? [transcriptionId]);
  }

  function ensureAttachmentsReady(id:string) {
    if (removingDraftFilesRef.current.has(id) || setDraftUploads.get(id).length)
      throw new Error("请等附件上传或移除完成后再发送。");
  }

  // A guarded POST rejected the version. Show the actual attachment list, or
  // pause autosave and present the conflicting text for explicit resolution.
  function showDraftChange(id:string,reason:unknown) {
    if (!(reason instanceof ApiError) || reason.changedDraft===undefined || setEditingPending.get(id)) return;
    const remote=reason.changedDraft;
    const local={content:setInput.get(id),quoteExcerpt:setAskAgentQuote.get(id)};
    const cached=draftCacheRef.current.get(id);
    const sameText=remote && ((remote.content===local.content && (remote.quote_excerpt??"")===local.quoteExcerpt)
      || (remote.content===(cached?.composerDraft?.content??"") && (remote.quote_excerpt??"")===(cached?.composerDraft?.quote_excerpt??"")));
    draftMutationGenerationRef.current.set(id,(draftMutationGenerationRef.current.get(id)??0)+1);
    if (!sameText) {
      setRemoteConflict.for(id,remote);
      draftSyncedSignaturesRef.current.set(id,"");
      setDraftSaveState.for(id,"unsaved");
      rememberDraft(draftScopeFor(id),{...local,revision:cached?.composerDraft?.updated_at??null,latestJob:latestDraftJobRef.current.get(id)??null});
    } else {
      draftCacheRef.current.set(id,{...local,composerDraft:remote});
      setComposerDraft.for(id,remote);
      if (selectedIdRef.current===id) composerDraftRef.current=remote;
    }
  }

  async function prepareDraftSend(id:string,body:string,quote:string,visible:string[],picked:File[] = []) {
    ensureAttachmentsReady(id);
    await draftSaveQueue(id);
    if (picked.length) {
      const uploaded=await api.uploadConversationDraftFiles(id,picked);
      visible.push(...uploaded.uploadedFiles.map(f=>f.id));
      setComposerDraft.for(id,uploaded.composerDraft);
      setFiles.for(id,[]);
    }
    const draft=await persistComposerDraft(id,body,quote);
    ensureAttachmentsReady(id);
    if (!draft || !sameDraftFiles(visible,draft))
      throw new Error("附件列表已变化，本次没有发送。请核对当前草稿。");
    return draftReceipt(draft);
  }

  async function sendVoiceTranscription(conversationId: string | null, content: string, quoteExcerpt: string, voiceTranscriptionIds: string[]) {
    if (!conversationId || !content.trim()) return;
    const finishMutation = beginComposerMutation(conversationId);
    const selected = selectedIdRef.current === conversationId;
    if (selected) {
      setError(""); setComposerError(""); setNotice(""); setSubmitting(true);
      if (!sending) setActivities([{ kind: "status", label: "正在提交语音任务" }]);
    }
    try {
      const visible=draftReceipt(setComposerDraft.get(conversationId)).fileIds;
      const receipt=await prepareDraftSend(conversationId,content,quoteExcerpt,visible);
      const result = await api.sendMessage(conversationId, content, [], quoteExcerpt, true, voiceTranscriptionIds, undefined, receipt);
      draftMutationGenerationRef.current.set(conversationId, (draftMutationGenerationRef.current.get(conversationId) ?? 0) + 1);
      forgetDraft(draftScopeFor(conversationId)); draftCacheRef.current.delete(conversationId);
      setComposerDraft.for(conversationId, null); setInput.for(conversationId, ""); setAskAgentQuote.for(conversationId, ""); setFiles.for(conversationId, []);
      draftSyncedSignaturesRef.current.set(conversationId, composerDraftSignature("", ""));
      if (selectedIdRef.current === conversationId) {
        composerDraftRef.current = null;
        inputRef.current = "";
        askAgentQuoteRef.current = "";
        setComposerDraft(null); setInput(""); setAskAgentQuote(""); setFiles([]); setDraftSaveState("idle");
        if (result.needsInstruction) setNotice(result.guidance || "文件已上传，请输入具体操作后再发送。");
        else if (result.externalRunning) setNotice(result.guidance || "任务正在本机客户端中执行；刷新项目确认空闲后会自动开始。");
        else if (result.maintenance) setNotice(result.guidance || MAINTENANCE_QUEUE_GUIDANCE);
        finishMutation();
        void reconcile(conversationId);
      } else {
        void refreshList(false).catch(() => undefined);
      }
    } catch (reason) {
      showDraftChange(conversationId,reason);
      if (selectedIdRef.current === conversationId) setError(reason instanceof Error ? reason.message : "语音任务发送失败");
      else setNotice("原会话的语音任务发送失败；切回该会话后可以从草稿重试。");
    } finally {
      finishMutation();
      setSubmitting(false);
    }
  }

  function resumeComposerAfterEdit(id:string, promptId:string, revision:string) {
    const owner=setEditingPending.get(id);
    if (owner?.id!==promptId || owner.updated_at!==revision) return false;
    const scope=draftScopeFor(id);
    const cached=draftCacheRef.current.get(id);
    const server=cached ? cached.composerDraft : setComposerDraft.get(id);
    const dirty=!!cached && composerDraftSignature(cached.content,cached.quoteExcerpt)!==draftSyncedSignaturesRef.current.get(id);
    const submitted=!cached && currentDetail?.conversation.id===id
      ? [owner,...currentDetail.pendingPrompts,...currentDetail.messages.filter(m=>m.role==="user")] : [owner];
    const body=draftAfterEdit(scope,latestDraftJobRef.current.get(id)??null,{server,submitted},cached,dirty);
    if (!cached) {
      const copy=draftConflict(scope);
      if (copy) setConflictCopy.for(id,copy);
    }
    if (!dirty) draftSyncedSignaturesRef.current.set(id,composerDraftSignature(server?.content??"",server?.quote_excerpt??""));
    draftCacheRef.current.set(id,{...body,composerDraft:server});
    forgetDraft(draftScopeFor(id,promptId));
    setRemovedEditingFileIds.for(id,[]);
    setFiles.for(id,[]);
    setComposerDraft.for(id,server);
    setInput.for(id,body.content);
    setAskAgentQuote.for(id,body.quoteExcerpt);
    if (selectedIdRef.current===id) {
      draftLoadedConversationRef.current=id;
      composerDraftRef.current=server;
      inputRef.current=body.content;
      askAgentQuoteRef.current=body.quoteExcerpt;
      editingPendingRef.current=null;
    }
    setEditingPending.for(id,null);
    return true;
  }

  async function sendVoiceRecording(audio: Blob, fileName: string, context: VoiceInputContext, voiceTranscriptionIds: string[], upload: VoiceUploadOptions) {
    setError(""); setComposerError(""); setNotice(""); setSubmitting(true);
    let finishMutation: (() => void) | undefined;
    let targetId = context.conversationId;
    try {
      let id = context.conversationId;
      if (!id) {
        const created = await createForComposer();
        id = created.conversation.id; context.conversationId = id; targetId = id; setSubmitting.for(id, true);
        if (!openingScope && selectedIdRef.current === null && activeProjectIdRef.current === activeProjectId) { selectedIdRef.current = id; setSelectedId(id); }
      }
      finishMutation = beginComposerMutation(id);
      if (context.pendingPromptId) {
        const {pendingPromptId,edit}=context;
        if (!edit) throw new Error("请回到原消息恢复录音。");
        const {pendingPrompt}=await api.sendPendingVoiceEdit(id,pendingPromptId,edit,audio,fileName,
          context.clientRecordingId,context.draftText,context.quoteExcerpt,upload);
        if (resumeComposerAfterEdit(id,pendingPromptId,edit.expectedUpdatedAt)) {
          setDetail(current=>current?.conversation.id !== id ? current : {
            ...current, editingPrompt:null,
            pendingPrompts: [...current.pendingPrompts.filter(row=>row.id!==pendingPromptId),
              ...(pendingPrompt && !current.messages.some(m=>m.id===pendingPromptId)?[pendingPrompt]:[])].sort((a,b)=>a.position-b.position),
          });
        }
        finishMutation();
        void reconcile(id);
        return;
      }
      if (selectedIdRef.current === id && draftSaveTimerRef.current !== null) window.clearTimeout(draftSaveTimerRef.current);
      const original=context.sendReceipt;
      const visible=original ?? draftReceipt(composerDraft);
      await draftSaveQueue(id);
      ensureAttachmentsReady(id);
      let current=draftCacheRef.current.has(id) ? draftCacheRef.current.get(id)!.composerDraft : setComposerDraft.get(id);
      let receipt:DraftReceipt;
      const owner=id;
      const sameInput=()=>setInput.get(owner)===context.draftText && setAskAgentQuote.get(owner)===context.quoteExcerpt;
      if (!original && context.retrying && !sameInput() && (current || setInput.get(id) || setAskAgentQuote.get(id) || files.length)) {
        // An older browser may have saved audio without a guard. This is a
        // receipt lookup only if an unrelated draft now owns the composer.
        receipt={...visible,receiptOnly:true};
      } else if (original) {
        // Replays can arrive after another draft has taken the composer's
        // place. Only ask for the old receipt in that case, never consume it.
        const unchanged=sameDraftFiles(original.fileIds,current) && !files.length && !setEditingPending.get(id)
          && setRemoteConflict.get(id)===undefined && (sameInput() || (!current && !setInput.get(id) && !setAskAgentQuote.get(id)));
        const savedAgain=unchanged && current && current.content===context.draftText &&
          (current.quote_excerpt??"")===context.quoteExcerpt;
        receipt=savedAgain ? draftReceipt(current) : {...original,receiptOnly:!unchanged};
      } else {
        if (setRemoteConflict.get(id)!==undefined) throw new Error("请先核对两个版本的草稿，录音已保留。");
        if ((current?.updated_at??null)!==visible.revision &&
            (!current || current.updated_at!==localDraftReceiptsRef.current.get(id)))
          throw new Error("草稿已变化，录音已保留，请核对后重试。");
        if (files.length) {
          const uploaded=await api.uploadConversationDraftFiles(id,files);
          visible.fileIds.push(...uploaded.uploadedFiles.map(f=>f.id));
          const before=current;
          current=uploaded.composerDraft;
          setComposerDraft.for(id,current);
          setFiles.for(id,[]);
          if (current.content!==(before?.content??"") || (current.quote_excerpt??"")!==(before?.quote_excerpt??""))
            throw new ApiError("上传期间草稿已变化，录音已保留，请核对后重试。",412,undefined,current);
        }
        if (!sameDraftFiles(visible.fileIds,current)) throw new Error("附件列表已变化，录音已保留，请核对后重试。");
        receipt=draftReceipt(current);
        await context.retainReceipt?.(receipt);
      }
      const response = await api.sendVoiceMessage(id, audio, fileName, context.clientRecordingId, context.draftText, context.quoteExcerpt, voiceTranscriptionIds, upload, receipt);
      const {pendingPrompt}=response;
      draftMutationGenerationRef.current.set(id, (draftMutationGenerationRef.current.get(id) ?? 0) + 1);
      if (pendingPrompt) setDetail(current => current?.conversation.id === id &&
        !current.pendingPrompts.some(item => item.id === pendingPrompt.id) && !current.messages.some(item => item.id === pendingPrompt.id)
        ? { ...current, pendingPrompts: [...current.pendingPrompts, pendingPrompt] } : current);
      if (response.replay && (response.composerDraft || !sameInput())) {
        finishMutation();
        void reconcile(id);
        return;
      }
      forgetDraft(draftScopeFor(id)); draftCacheRef.current.delete(id);
      setComposerDraft.for(id, null); setInput.for(id, ""); setAskAgentQuote.for(id, ""); setFiles.for(id, []);
      draftSyncedSignaturesRef.current.set(id, composerDraftSignature("", ""));
      if (selectedIdRef.current === id) {
        composerDraftRef.current = null; inputRef.current = ""; askAgentQuoteRef.current = "";
        setComposerDraft(null); setInput(""); setAskAgentQuote(""); setFiles([]); setDraftSaveState("idle");
      }
      finishMutation();
      void reconcile(id);
    } catch(reason) {
      if(targetId && !context.pendingPromptId) showDraftChange(targetId,reason);
      throw reason;
    } finally { finishMutation?.(); if (targetId) setSubmitting.for(targetId, false); setSubmitting(false); }
  }

  async function send(message = input, voiceTranscriptionIds: string[] = [], onEditAccepted?: () => void) {
    const hasRetainedEditingFile = Boolean(editingPending?.files.some((file) => !removedEditingFileIds.includes(file.id)));
    const hasComposerDraftFile = Boolean(!editingPending && composerDraft?.files.length);
    if ((!message.trim() && !askAgentQuote && files.length === 0 && !hasRetainedEditingFile && !hasComposerDraftFile && !editingPending?.voice_editor) || submitting || selectionSaving) return;
    if (draftUploads.length > 0) { setNotice("请等待草稿附件上传完成后再发送。"); return; }
    setError(""); setComposerError(""); setNotice(""); setSubmitting(true);
    if (!sending) setActivities([{ kind: "status", label: files.length ? "正在上传并准备文件" : "正在提交任务" }]);
    let finishMutation: (() => void) | undefined;
    let targetId = selectedId;
    try {
      let id = selectedId;
      const useComposerDraft = Boolean((id || openingScope) && !editingPending);
      if (!id) {
        const created = await createForComposer(); id = created.conversation.id; targetId = id; setSubmitting.for(id, true);
        if (!openingScope && selectedIdRef.current === null && activeProjectIdRef.current === activeProjectId) { selectedIdRef.current = id; setSelectedId(id); }
      }
      finishMutation = beginComposerMutation(id);
      if (editingPending) {
        const result = await api.updatePendingPrompt(id, editingPending.id, message, files, removedEditingFileIds, askAgentQuote, voiceTranscriptionIds,editingPending.updated_at);
        if (!result.needsInstruction) {
          // A hidden editor can outlive a successful send. Retire its consumed receipts only after acknowledgement.
          onEditAccepted?.();
          resumeComposerAfterEdit(id,editingPending.id,editingPending.updated_at);
          if (result.maintenance) setNotice(result.guidance || MAINTENANCE_QUEUE_GUIDANCE);
          finishMutation();
          void reconcile(id);
          return;
        }
        if (selectedIdRef.current === id) {
          const persisted = result.editingPrompt ?? result.pendingPrompt ?? editingPending;
          editingPendingRef.current = persisted; setEditingPending(persisted); setRemovedEditingFileIds([]);
          setNotice(result.guidance || "文件已上传，请输入具体操作后再发送。");
        }
        if (result.maintenance) setNotice(result.guidance || MAINTENANCE_QUEUE_GUIDANCE);
      } else {
        const receipt = useComposerDraft
          ? await prepareDraftSend(id,message,askAgentQuote,draftReceipt(composerDraft).fileIds,files)
          : undefined;
        const result = await api.sendMessage(id, message, useComposerDraft ? [] : files, askAgentQuote, useComposerDraft, voiceTranscriptionIds,undefined,receipt);
        if (result.needsInstruction) setNotice(result.guidance || "文件已上传，请输入具体操作后再发送。");
        else if (result.externalRunning) setNotice(result.guidance || "任务正在本机客户端中执行；刷新项目确认空闲后会自动开始。");
        else if (result.maintenance) setNotice(result.guidance || MAINTENANCE_QUEUE_GUIDANCE);
        if (useComposerDraft) {
          draftMutationGenerationRef.current.set(id, (draftMutationGenerationRef.current.get(id) ?? 0) + 1);
          forgetDraft(draftScopeFor(id)); draftCacheRef.current.delete(id);
          setComposerDraft.for(id, null); setDraftSaveState.for(id, "idle");
          draftSyncedSignaturesRef.current.set(id, composerDraftSignature("", ""));
          if (selectedIdRef.current === id) {
            composerDraftRef.current = null; setComposerDraft(null); setDraftSaveState("idle");
          }
        }
      }
      setInput.for(id, ""); setAskAgentQuote.for(id, ""); setFiles.for(id, []);
      if (selectedIdRef.current === id) {
        inputRef.current = ""; askAgentQuoteRef.current = "";
        setInput(""); setAskAgentQuote(""); setFiles([]);
      }
      finishMutation();
      void reconcile(id);
    } catch (reason) {
      if (targetId && !editingPending) showDraftChange(targetId,reason);
      setComposerError(reason instanceof Error ? reason.message : "发送失败");
    } finally { finishMutation?.(); if (targetId) setSubmitting.for(targetId, false); setSubmitting(false); }
  }

  async function beginPendingEdit(prompt: PendingPrompt) {
    if (!selectedId || editingPending || submitting) return;
    setError(""); setSubmitting(true);
    const finishMutation = beginComposerMutation(selectedId);
    try {
      if (draftLoadedConversationRef.current === selectedId) {
        if (draftSaveTimerRef.current !== null) window.clearTimeout(draftSaveTimerRef.current);
        await draftSaveQueue(selectedId);
        await persistComposerDraft(selectedId, inputRef.current, askAgentQuoteRef.current);
      }
      const result = await api.editPendingPrompt(selectedId, prompt.id);
      if (selectedIdRef.current !== selectedId) return;
      editingPendingRef.current = result.editingPrompt;
      inputRef.current = result.editingPrompt.content;
      askAgentQuoteRef.current = result.editingPrompt.quote_excerpt ?? "";
      setEditingPending(result.editingPrompt); setRemovedEditingFileIds([]); setFiles([]); setAskAgentQuote(result.editingPrompt.quote_excerpt ?? ""); setInput(result.editingPrompt.content);
      draftLoadedConversationRef.current = null;
      if (selectedModel !== prompt.agent_model || reasoningEffort !== prompt.reasoning_effort) {
        await persistAgentSelection({ model: prompt.agent_model, reasoningEffort: prompt.reasoning_effort });
      }
      finishMutation();
      void reconcile(selectedId);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "进入编辑状态失败"); }
    finally { finishMutation(); setSubmitting(false); }
  }

  async function cancelPendingEdit() {
    if (!selectedId || !editingPending || submitting) return;
    setSubmitting(true); setError("");
    const finishMutation = beginComposerMutation(selectedId);
    try {
      if (editingPending.voice_editor || editingPending.voiceSubmission?.editable || editingPending.content.trim() || editingPending.quote_excerpt || editingPending.files.length) await api.restorePendingPrompt(selectedId, editingPending.id, editingPending.updated_at);
      else await api.deletePendingPrompt(selectedId, editingPending.id, editingPending.updated_at);
      resumeComposerAfterEdit(selectedId,editingPending.id,editingPending.updated_at);
      if (selectedIdRef.current !== selectedId) return;
      setNotice("");
      finishMutation();
      void reconcile(selectedId);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "取消编辑失败"); }
    finally { finishMutation(); setSubmitting(false); }
  }

  async function deletePendingPrompt(prompt: PendingPrompt) {
    if (!selectedId || submitting) return;
    setSubmitting(true); setError("");
    try { await api.deletePendingPrompt(selectedId, prompt.id, prompt.updated_at); void reconcile(selectedId); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "删除待发送消息失败"); }
    finally { setSubmitting(false); }
  }

  async function steerPendingPrompt(prompt: PendingPrompt, intent: PendingAction) {
    if (!selectedId || selectedIdRef.current !== selectedId || prompt.conversation_id !== selectedId
        || submitting || steeringRef.current.has(selectedId)) return;
    const id = selectedId;
    steeringRef.current.add(id); setSteering(true); setError("");
    try {
      const result = await api.steerPendingPrompt(id, prompt.id, intent, prompt.steer_version ?? 0);
      // The durable acknowledgement supplies the position before the next refresh.
      draftMutationGenerationRef.current.set(id, (draftMutationGenerationRef.current.get(id) ?? 0) + 1);
      setDetail((current) => current?.conversation.id === id
        ? { ...current, pendingPrompts: result.mode === "deferred"
          ? current.pendingPrompts.map(item => item.id === prompt.id && result.pendingPrompt &&
              (item.steer_version ?? 0) <= (result.pendingPrompt.steer_version ?? 0) ? result.pendingPrompt : item)
          : current.pendingPrompts.filter((item) => item.id !== prompt.id) }
        : current);
      if (selectedIdRef.current === id) void reconcile(id);
    } catch (reason) {
      if (selectedIdRef.current === id) setError(reason instanceof ApiError ? reason.message : "引导回执未确认，请先核对本会话，避免重复发送。");
      if (selectedIdRef.current === id) void reconcile(id);
    } finally { steeringRef.current.delete(id); setSteering(false); }
  }

  async function reorderPendingPrompts(ordered: PendingPrompt[]) {
    if (!selectedId || !detail) return;
    const previous = detail.pendingPrompts;
    let index = 0;
    const all = previous.map(prompt => prompt.voiceSubmission?.slot_at ? prompt : ordered[index++]);
    setDetail({ ...detail, pendingPrompts: all });
    try {
      const result = await api.reorderPendingPrompts(selectedId, all.map((prompt) => prompt.id));
      setDetail((current) => current?.conversation.id === selectedId ? { ...current, pendingPrompts: result.pendingPrompts } : current);
    } catch (reason) {
      setDetail((current) => current?.conversation.id === selectedId ? { ...current, pendingPrompts: previous } : current);
      setError(reason instanceof Error ? reason.message : "调整待发送顺序失败");
      await refreshDetail(selectedId).catch(() => undefined);
    }
  }

  async function deleteConversation(conversation: Conversation, retry = false) {
    if (!retry && !window.confirm(`删除“${conversation.title}”？\n\n会话会先立即隐藏并停止入队，然后清理受管 Codex 线程、本机工作文件、结果文件和关联记录。Antigravity 原生历史需在 Google 官方客户端管理。操作完成后无法恢复。`)) return;
    setError("");
    try {
      await api.deleteConversation(conversation.id);
      setCleanupRetry(null);
      if (selectedId === conversation.id) {
        retainedConversationRef.current = null;
        setSelectedId(null);
      }
      await refreshList();
    } catch (reason) {
      setCleanupRetry(conversation);
      setError(reason instanceof Error ? reason.message : "会话已隐藏，但清理失败；可安全重试");
      if (selectedId === conversation.id) {
        retainedConversationRef.current = null;
        setSelectedId(null);
      }
      await refreshList().catch(() => undefined);
    }
  }

  async function archiveConversation(conversation: Conversation) {
    setTaskMenu(null);
    if (conversationMenuRef.current) conversationMenuRef.current.open = false;
    if (!window.confirm(`归档“${conversation.title}”？\n\n它会从侧边栏隐藏，但消息、附件、草稿和 rollout 都会继续保存在磁盘上。`)) return;
    setError("");
    try {
      const result = await api.archiveConversation(conversation.id);
      if (retainedConversationRef.current?.id === conversation.id) retainedConversationRef.current = null;
      setDetail((current) => current?.conversation.id === conversation.id ? { ...current, conversation: result.conversation } : current);
      await refreshList(false, conversation.project_id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "归档失败");
    }
  }

  async function restoreConversation(conversation: Conversation) {
    setTaskMenu(null);
    if (conversationMenuRef.current) conversationMenuRef.current.open = false;
    setError("");
    try {
      const result = await api.restoreConversation(conversation.id);
      if (selectedIdRef.current === conversation.id) retainedConversationRef.current = result.conversation;
      setDetail((current) => current?.conversation.id === conversation.id ? { ...current, conversation: result.conversation } : current);
      await refreshList(false, conversation.project_id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "恢复归档失败");
    }
  }

  async function renameConversation(conversation: Conversation) {
    const title = window.prompt("修改任务名称", conversation.title)?.trim();
    if (!title || title === conversation.title) return;
    await api.renameConversation(conversation.id, title); await refreshList(); if (selectedId === conversation.id) await refreshDetail(conversation.id);
  }

  async function toggleConversationPin(conversation: Conversation) {
    setError("");
    try {
      const result = await api.setConversationPinned(conversation.id, !conversation.pinned_at);
      setDetail((current) => current?.conversation.id === result.conversation.id
        ? { ...current, conversation: result.conversation }
        : current);
      await refreshList();
      if (conversationMenuRef.current) conversationMenuRef.current.open = false;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "更新置顶状态失败");
    }
  }

  async function refreshWakeView(conversation: Conversation) {
    await refreshList(false, conversation.project_id);
    if (selectedIdRef.current === conversation.id) await refreshDetail(conversation.id);
  }

  function openWakeDetails(conversation: Conversation) {
    setTaskMenu(null);
    if (conversationMenuRef.current) conversationMenuRef.current.open = false;
    setWakeDetailsConversation(conversation);
  }

  function openConversationProjects(conversation: Conversation) {
    setTaskMenu(null);
    if (conversationMenuRef.current) conversationMenuRef.current.open = false;
    setLinkedProjectsConversation(conversation);
  }

  async function cancelWakePlan(plan: WakePlan) {
    const conversation = detail?.conversation;
    if (!conversation || conversation.id !== plan.conversation_id) return;
    setError("");
    try { await api.cancelWake(conversation.id, plan.id); await refreshWakeView(conversation); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "取消等待失败"); }
  }

  async function postponeWakePlan(plan: WakePlan) {
    const conversation = detail?.conversation;
    if (!conversation || conversation.id !== plan.conversation_id) return;
    setError("");
    try { await api.rescheduleWake(conversation.id, plan.id, 30 * 60); await refreshWakeView(conversation); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "调整等待时间失败"); }
  }

  async function triggerWakePlan(plan: WakePlan) {
    const conversation = detail?.conversation;
    if (!conversation || conversation.id !== plan.conversation_id) return;
    setError("");
    try { await api.triggerWake(conversation.id, plan.id); await refreshWakeView(conversation); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "立即继续失败"); }
  }

  async function logout() { try { await api.logout(); } finally { clearAntigravityUsageSnapshots(); onLogout(); } }

  function persistAgentSelection(selection: { model: string; reasoningEffort: ReasoningEffort }) {
    const opening = creatingConversationProjectsRef.current.get(activeProjectId ?? "__default__");
    const creating = opening?.scope === openingScope ? opening.request : undefined;
    setError("");
    return selections.save(selectionScope, selection, async () => {
      if (openingScope && !creating) throw new Error("新会话创建失败，请重试新建");
      const targetId = creating ? (await creating).conversation.id : selectedId ?? undefined;
      if (!selectionSession.current) throw new Error("登录已变更");
      return (await api.updateAgentSelection(selection, targetId, executorId)).selection;
    });
  }

  function changeModel(modelId: string) {
    const options = agentOptions;
    const model = options?.models.find((candidate) => candidate.id === modelId);
    if (!options || !model) return;
    const nextEffort = reasoningForModel(options, model.id, selectedModel, reasoningEffort);
    void persistAgentSelection({ model: model.id, reasoningEffort: nextEffort });
  }

  function changeReasoning(effort: ReasoningEffort) {
    if (!selectedModel) return;
    void persistAgentSelection({ model: selectedModel, reasoningEffort: effort });
  }

  async function changeChatFontSize(delta: number) {
    if (fontSizeSaving) return;
    const previous = chatFontSize;
    const next = normalizeChatFontSize(previous + delta, previous);
    if (next === previous) return;
    setChatFontSize(next);
    setFontSizeSaving(true);
    setError("");
    try {
      const saved = await api.updateChatFontSize(next);
      setChatFontSize(saved.chatFontSize);
    } catch (reason) {
      setChatFontSize(previous);
      setError(reason instanceof Error ? reason.message : "字号设置保存失败");
    } finally {
      setFontSizeSaving(false);
    }
  }

  async function fetchRemoteMessageFile(messageId: string, sourcePath: string): Promise<WorkFile> {
    const conversationId = selectedIdRef.current;
    if (!conversationId) throw new Error("请先选择任务");
    setError("");
    const result = await api.fetchRemoteFile(conversationId, messageId, sourcePath);
    setDetail((current) => current?.conversation.id === conversationId ? {
      ...current,
      messages: current.messages.map((message) => message.id !== messageId || message.files.some((file) => file.id === result.file.id)
        ? message
        : { ...message, files: [...message.files, result.file] }),
    } : current);
    if (result.warnings?.length) {
      const notice = `文件已取回为阅读文档：${result.warnings.map(warning => `${warning.fileName}：${warning.reason}`).join("；")}。需要交互时，可从附件的分享面板或阅读器设置选择“以交互网页打开”并校验。`;
      setError(notice);
      throw new Error(notice);
    }
    return result.file;
  }

  const filtered = conversations;
  const currentDetail = detail?.conversation.id === selectedId ? detail : null;
  const queuePrompts = currentDetail?.pendingPrompts.filter(prompt => !prompt.voiceSubmission?.slot_at) ?? [];
  const retryVoice: RetryVoice = async (prompt, provider) => {
    const submission = prompt.voiceSubmission;
    if (submission?.state !== "failed") return;
    try { await api.retryVoiceMessage(prompt.conversation_id, prompt.id, submission, provider); }
    finally { if (selectedIdRef.current === prompt.conversation_id) await reconcile(prompt.conversation_id); }
  };
  const showingGeminiMetrics = Boolean((job?.status === "running" ? job.agent_model : selectedModel)?.startsWith("antigravity:"));
  const showingClaudeMetrics = Boolean((job?.status === "running" ? job.agent_model : selectedModel)?.startsWith("claude:"));
  const displayedContextUsage = contextUsageForModel(job?.status === "running" ? job.agent_model : selectedModel, currentDetail?.contextUsage);
  const currentProject = currentDetail ? projects.find((project) => project.id === currentDetail.conversation.project_id) : undefined;
  const destination = pendingDestination(selectedId, job, currentDetail?.activeJob, currentDetail?.pendingPrompts ?? [],
    currentProject?.gemini_steering_capable);
  const slotButton = usePendingAction(steerPendingPrompt);
  const remoteFileFetchEnabled = Boolean(currentProject?.executor_id.startsWith("remote:"));
  const restoringConversationSelection = !conversationSelectionReady;
  const loadingConversation = restoringConversationSelection || Boolean(selectedId && !currentDetail);
  const projectConversations = Object.values(projectConversationPages).flatMap((page) => Array.isArray(page?.conversations) ? page.conversations : []);
  const selectedConversation = conversations.find((conversation) => conversation.id === selectedId)
    ?? projectConversations.find((conversation) => conversation.id === selectedId)
    ?? currentDetail?.conversation
    ?? null;
  const latestHandoff = currentDetail ? latestContextHandoff(currentDetail.messages) : null;
  const selectedProject = selectedConversation?.project_id
    ? projects.find((project) => project.id === selectedConversation.project_id)
    : undefined;
  const workspaceTitle = selectedConversation?.title || instance.productName;
  usePageTitle(judgmentVisible ? "判断簿" : opportunityVisible ? "机会卡片" : recurringView ? (recurringTasks.find(task => task.id === recurringView.taskId)?.name ?? "定时任务") : paraVisible ? null : selectedConversation?.title);
  const workspaceSubtitle = selectedProject?.display_name || selectedProject?.name || instance.tagline;
  const projectMenuProject = projectMenu ? projects.find((project) => project.id === projectMenu.projectId) : undefined;
  const taskMenuConversation = taskMenu
    ? [...conversations, ...projectConversations, ...(currentDetail ? [currentDetail.conversation] : [])]
      .find((conversation) => conversation.id === taskMenu.conversationId)
    : undefined;
  const account = resolveAccountIdentity(session);
  const isConversationUploading = (id: string) => Boolean(setSubmitting.get(id) || setSteering.get(id) || voiceTransfers[id] || setDraftUploads.get(id).some((upload) => upload.status === "uploading" || upload.status === "retrying"));
  const conversationRow = (conversation: Conversation, projectId?: string) => {
    const waitingLabel = conversationWaitingLabel(conversation, maintenancePhase);
    return <div
    key={conversation.id}
    className={`conversation-row ${!judgmentVisible && !opportunityVisible && !recurringView && !paraVisible && selectedId === conversation.id ? "active" : ""} ${conversation.pinned_at ? "pinned" : ""} ${conversation.has_unread_result ? "unread" : ""} ${taskMenu?.conversationId === conversation.id ? "menu-open" : ""} ${draggedConversation?.id === conversation.id ? "dragging" : ""} ${conversationDropTarget?.id === conversation.id ? `drop-${conversationDropTarget.placement}` : ""}`}
    data-reply-status={conversation.latest_reply_status ?? "unknown"}
    draggable={Boolean(projectId && !query)}
    aria-grabbed={projectId ? draggedConversation?.id === conversation.id : undefined}
    onDragStart={projectId ? (event) => beginConversationDrag(event, conversation, projectId) : undefined}
    onDragOver={projectId ? (event) => conversationDragOver(event, conversation, projectId) : undefined}
    onDrop={projectId ? (event) => void dropConversation(event, conversation, projectId) : undefined}
    onDragEnd={projectId ? () => { setDraggedConversation(null); setConversationDropTarget(null); setConversationProjectDropTarget(null); } : undefined}
    data-conversation-id={projectId ? conversation.id : undefined}
    data-project-id={projectId}
    data-pinned={projectId ? String(Boolean(conversation.pinned_at)) : undefined}
  >
    {projectId && <span
      className="touch-drag-handle"
      aria-hidden="true"
      onPointerDown={(event) => beginTouchDrag(event, {
        kind: "conversation",
        sourceId: conversation.id,
        projectId,
        pinned: Boolean(conversation.pinned_at),
        title: conversation.title,
        projectMoveBlocked: Boolean(conversation.project_move_blocked || conversation.is_dot_coordinator),
      })}
      onPointerMove={moveTouchDrag}
      onPointerUp={endTouchDrag}
      onPointerCancel={cancelTouchDrag}
    ><GripVertical size={12} /></span>}
    <button className="conversation-select" title={conversation.has_unread_result ? replyStatusDescription(conversation.latest_reply_status) : undefined} aria-label={conversation.has_unread_result ? `${conversation.title}，${replyStatusDescription(conversation.latest_reply_status)}` : undefined} onClick={() => projectId ? selectProjectConversation(projectId, conversation.id) : selectConversation(conversation)}>
      <span>{conversation.title}</span>
      {conversation.pinned_at && <Pin className="conversation-pin-icon" size={14} strokeWidth={2.4} role="img" aria-label="已置顶" />}
      {isConversationUploading(conversation.id)
        ? <span className="conversation-upload-icon" role="img" aria-label="正在上传到服务器" title="正在上传到服务器"><ArrowUp size={10} aria-hidden="true" /><LoaderCircle size={16} className="spin" aria-hidden="true" /></span>
        : conversation.cold_storage_state === "restoring"
        ? <span className="conversation-cold-icon" role="img" aria-label="正在恢复历史" title="正在恢复历史"><LoaderCircle size={14} className="spin" aria-hidden="true" /></span>
        : conversation.cold_storage_state === "cold"
        ? <span className="conversation-cold-icon" role="img" aria-label="已冷存储" title="已冷存储"><FolderArchive size={14} aria-hidden="true" /></span>
        : conversation.status === "running" || conversation.external_status === "running"
        ? <LoaderCircle size={14} className="spin" role="img" aria-label="正在执行" />
        : waitingLabel
          ? <Clock size={14} className="conversation-waiting" role="img" aria-label={waitingLabel}><title>{waitingLabel}</title></Clock>
          : null}
    </button>
    {!isConversationUploading(conversation.id) && Boolean(conversation.active_wake_count) && conversation.status !== "running" && conversation.external_status !== "running" && <button
      type="button"
      className="conversation-wake-trigger"
      aria-label={`查看 ${conversation.title} 的自动续跑详情`}
      title={wakeMenuDescription(conversation)}
      onClick={() => openWakeDetails(conversation)}
    ><Clock size={14} /></button>}
    <div className="row-actions">
      <button type="button" className="task-menu-trigger" data-task-menu aria-label={`任务 ${conversation.title} 操作`} aria-haspopup="menu" aria-expanded={taskMenu?.conversationId === conversation.id} title="任务操作" onClick={(event) => toggleTaskMenu(conversation, event.currentTarget)}><MoreHorizontal size={15} /></button>
    </div>
  </div>;
  };

  function beginSidebarResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (window.matchMedia("(max-width: 720px)").matches) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    sidebarResizeRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: sidebarWidth };
    document.documentElement.classList.add("sidebar-resizing");
  }

  function moveSidebarResize(event: ReactPointerEvent<HTMLDivElement>) {
    const resize = sidebarResizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    setSidebarWidth(normalizeSidebarWidth(resize.startWidth + event.clientX - resize.startX));
  }

  function endSidebarResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (sidebarResizeRef.current?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    sidebarResizeRef.current = null;
    document.documentElement.classList.remove("sidebar-resizing");
  }

  function resizeSidebarWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    const delta = event.key === "ArrowLeft" ? -16 : event.key === "ArrowRight" ? 16 : 0;
    if (!delta && event.key !== "Home") return;
    event.preventDefault();
    setSidebarWidth((width) => event.key === "Home" ? SIDEBAR_WIDTH_DEFAULT : normalizeSidebarWidth(width + delta));
  }

  return <div className="shell" style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}>
    {sidebarOpen && <button className="sidebar-backdrop" aria-label="关闭侧栏" onClick={() => setSidebarOpen(false)} />}
    <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
      <div className="sidebar-top">
        <div className="wordmark"><span className="brand-mark small"><BrandIcon size={15} /></span><span className="brand-copy"><strong>{instance.productName}</strong><small>{instance.tagline}</small></span></div>
        <button className="icon-button mobile-only" onClick={() => setSidebarOpen(false)} aria-label="关闭"><X size={19} /></button>
      </div>
      <div className="sidebar-content" onScroll={(event) => { setProjectMenu(null); setProjectSectionMenu(null); setTaskMenu(null); if (!session.projectMode) handleConversationListScroll(event); }}>
      <div className="search-box"><Search size={16} /><input ref={searchInputRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索" aria-label="搜索" /><SearchVoiceInput query={query} projectId={activeProjectId} key={activeProjectId} disabled={conversationListLoading} onClear={() => { setQuery(""); searchInputRef.current?.focus(); }} onTranscript={(text) => setQuery((current) => current ? `${current} ${text}` : text)} /></div>
      <ExtensionsSidebar dot={Boolean(session.dotEligible) && features.ppDot !== false && <DotEntry onOpen={selectProjectConversation} onError={setError} />} judgments={features.judgmentBook && <JudgmentSidebar selected={judgmentVisible} query={query} onOpen={()=>openJudgments()} />} key={session.accountId} accountId={session.accountId!} query={query} onSettings={() => setFeatureSelectionOpen(true)} opportunities={features.opportunityCards && <OpportunitySidebar key={session.accountId} query={query} selected={opportunityVisible ? opportunityTopic : null} onOpen={openOpportunities} onCreate={() => openOpportunities(undefined, true)} />} boards={features.paraBoard && <ParaSidebar key={session.accountId} accountId={session.accountId!} query={query} selected={paraVisible ? paraBoardId : null} selectedProject={paraVisible ? paraProjectId : null} onOpen={openPara} onCreate={() => setCreateTypeOpen(true)} onDeleted={(id) => { if (id === paraBoardId) { setParaVisible(false); setOpportunityVisible(false); setParaBoardId(null); setParaProjectId(null); } }} />} />
      <div className="conversation-section">
        {session.projectMode && <div className="project-section">
          <div className="section-label project-label"><span>文件夹工程</span><button type="button" data-project-menu aria-label="项目操作" aria-haspopup="menu" aria-expanded={Boolean(projectSectionMenu)} title="项目操作" onClick={(event) => toggleProjectSectionMenu(event.currentTarget)}><MoreHorizontal size={15} /></button></div>
          <div className="sidebar-scroll-region"><div className="project-list" onScroll={() => { setProjectMenu(null); setProjectSectionMenu(null); setTaskMenu(null); }} onDragOver={projectListDragOver} onDrop={(event) => void dropProjectInList(event)}>
            {projects.map((project) => {
              const collapsed = query ? searchProjectCollapse.query === query && Boolean(searchProjectCollapse.values[project.id]) : Boolean(collapsedProjects[project.id]);
              const storedPage = projectConversationPages[project.id];
              const page = Array.isArray(storedPage?.conversations) ? storedPage : undefined;
              const failed = projectPageFailed[project.id] || Boolean(storedPage && !page);
              const initialTasksLoading = recurringLoading || (!page && !failed && projectPageLoading[project.id] !== false);
              const retryPage = <div className="project-empty" role="status">{page ? "任务刷新失败" : "任务加载失败"}<button type="button" className="project-show-more" disabled={projectPageLoading[project.id]} onClick={() => void loadProjectPage(project.id, true)}>重试</button></div>;
              const conversationMoveCandidate = Boolean(draggedConversation && draggedConversation.projectId !== project.id);
              const conversationMoveReason = draggedConversation && conversationMoveCandidate
                ? conversationProjectMoveBlockReason(draggedConversation, project, projects)
                : null;
              const conversationProjectTarget = conversationProjectDropTarget?.projectId === project.id
                ? conversationProjectDropTarget
                : null;
              return <div
                key={project.id}
                className={`project-group ${draggedProjectId === project.id ? "dragging" : ""} ${projectDropTarget?.id === project.id ? `drop-${projectDropTarget.placement}` : ""} ${conversationProjectTarget ? `conversation-drop-${conversationProjectTarget.allowed ? "allowed" : "blocked"}` : ""}`}
                data-project-id={project.id}
                onDragOver={(event) => projectDragOver(event, project.id)}
                onDrop={(event) => void dropProject(event, project.id)}
              >
                <div
                  className={`project-row ${(recurringView ? recurringView.projectId === project.id : activeProjectId === project.id) ? "active" : ""}`}
                  draggable
                  aria-grabbed={draggedProjectId === project.id}
                  onDragStart={(event) => beginProjectDrag(event, project.id)}
                  onDragEnd={() => { setDraggedProjectId(null); setProjectDropTarget(null); }}
                >
                  <span
                    className="touch-drag-handle"
                    aria-hidden="true"
                    onPointerDown={(event) => beginTouchDrag(event, { kind: "project", sourceId: project.id })}
                    onPointerMove={moveTouchDrag}
                    onPointerUp={endTouchDrag}
                    onPointerCancel={cancelTouchDrag}
                  ><GripVertical size={12} /></span>
                  <button type="button" className="project-select" onClick={() => toggleProject(project.id)} title={project.root_path} aria-expanded={!collapsed}>
                    {project.executor_id.startsWith("remote:")
                      ? (collapsed ? <Monitor size={16} /> : <MonitorUp size={16} />)
                      : (collapsed ? <Folder size={16} /> : <FolderOpen size={16} />)}
                    <span>{project.display_name || project.name}</span>
                    {conversationMoveCandidate && <small
                      className={`project-move-hint ${conversationMoveReason ? "blocked" : "allowed"}`}
                      title={conversationMoveReason ?? "可将任务移到这个项目"}
                    >{conversationMoveReason ? "不可移动" : "移到这里"}</small>}
                    {project.executor_status !== "online" && <i className="executor-offline-dot" title={`${project.machine_name} 已离线`} aria-label={`${project.machine_name} 已离线`} />}
                  </button>
                  <div className="project-actions">
                    <button type="button" data-project-menu aria-label={`项目 ${project.name} 操作`} aria-haspopup="menu" aria-expanded={projectMenu?.projectId === project.id} title="项目操作" onClick={(event) => toggleProjectMenu(project, event.currentTarget)}><MoreHorizontal size={15} /></button>
                    <button type="button" onClick={() => void newConversation(project.id)} aria-label={`在项目 ${project.name} 中新建对话`} title="在此项目中新建对话"><SquarePen size={14} /></button>
                  </div>
                </div>
                {!collapsed && <div className="project-conversations" aria-busy={initialTasksLoading || Boolean(projectPageLoading[project.id])}>
                  {initialTasksLoading ? <div className="list-loading" role="status"><LoaderCircle className="spin" size={14} /><span>{query ? "正在搜索…" : "正在加载…"}</span></div> : !page ? retryPage : <>
                  <RecurringSidebar tasks={recurringTasks.filter(task => task.project_id === project.id)} selected={recurringView?.projectId === project.id ? recurringView.taskId : null} onOpen={id => openRecurring(project.id, id)} />
                  {page.conversations.map((conversation) => conversationRow(conversation, project.id))}
                  {failed && retryPage}
                  {projectPageLoading[project.id] && <div className="list-loading" aria-live="polite"><LoaderCircle className="spin" size={14} /><span>{query ? "正在搜索…" : "正在加载…"}</span></div>}
                  {!failed && !projectPageLoading[project.id] && page.conversations.length === 0 && <div className="project-empty">{query ? "没有匹配任务" : "还没有任务"}</div>}
                  {page?.hasMore && <button type="button" className="project-show-more" disabled={projectPageLoading[project.id]} onClick={() => void loadMoreProjectConversations(project.id)}>展开显示</button>}
                  </>}
                </div>}
              </div>;
            })}
          </div></div>
        </div>}
        {!session.projectMode && <>
          <div className="section-label"><span>任务</span><strong>{conversationTotal}</strong></div>
          <div className="sidebar-scroll-region"><div className="conversation-list">
            {filtered.map((conversation) => conversationRow(conversation))}
            {filtered.length === 0 && !conversationListLoading && !conversationBodySearchLoading && <div className="empty-list">{query ? "没有匹配任务" : "还没有任务"}</div>}
            {conversationListLoading && <div className="list-loading"><LoaderCircle className="spin" size={15} /><span>正在加载…</span></div>}
            {conversationBodySearchLoading && <div className="list-loading"><LoaderCircle className="spin" size={15} /><span>正在搜索正文…</span></div>}
            {!conversationHasMore && !conversationBodySearchLoading && filtered.length > 0 && <div className="list-end">已显示全部 {conversationTotal} 条</div>}
          </div></div>
        </>}
      </div>
      </div>
      <div className="account-area" ref={accountAreaRef}>
        {accountSettingsOpen && <section className="account-settings" aria-label="个人设置">
          <div className="account-settings-heading"><Settings2 size={15} /><strong>个人设置</strong></div>
          <button ref={transcriptionTrigger} className="account-settings-archive" type="button" aria-haspopup="dialog" aria-expanded={transcriptionDialogOpen}
            onClick={() => { setAccountSettingsOpen(false); setTranscriptionDialogOpen(true); }}>
            <AudioLines size={16} /><span>语音识别</span>
          </button>
          <button className="account-settings-archive display-settings-trigger" type="button" aria-haspopup="dialog" aria-expanded={displaySettingsDialogOpen} onClick={() => { setAccountSettingsOpen(false); setDisplaySettingsDialogOpen(true); }}><Settings2 size={16} /><span>显示设置</span></button>
          <button className="account-settings-archive" type="button" aria-haspopup="dialog" aria-expanded={featureSelectionOpen} onClick={() => { setAccountSettingsOpen(false); setFeatureSelectionOpen(true); }}><LayoutDashboard size={16} /><span>功能选择</span></button>
          {session.accountId === HOST_ROOT_ACCOUNT_ID && <button className="account-settings-archive" type="button" onClick={() => { setAccountSettingsOpen(false); setNodeTransfersOpen(true); }}><Share2 size={16} /><span>节点文件传输</span></button>}
          {session.accountId === HOST_ROOT_ACCOUNT_ID && <button className="account-settings-archive" type="button" onClick={() => { setAccountSettingsOpen(false); setAccountAuthDialogOpen(true); }}><KeyRound size={16} /><span>账号管理</span></button>}
          <button className="account-settings-archive" type="button" onClick={() => { setAccountSettingsOpen(false); setPersonalMemoryDialogOpen(true); }}><BookOpen size={16} /><span>个人知识</span></button>
          <button className="account-settings-archive" type="button" onClick={() => { setAccountSettingsOpen(false); setVoiceLexiconDialogOpen(true); }}><Mic size={16} /><span>语音关键词</span></button>
          <button className="account-settings-archive" type="button" onClick={() => { setAccountSettingsOpen(false); setPublicSharesDialogOpen(true); }}><Share2 size={16} /><span>公开分享管理</span></button>
          <button className="account-settings-archive" type="button" onClick={() => { setAccountSettingsOpen(false); setArchivedDialogOpen(true); }}><Archive size={16} /><span>查看已归档的会话</span></button>
          <button className="account-settings-logout" type="button" onClick={() => void logout()}><LogOut size={16} /><span>退出登录</span></button>
        </section>}
        <div className="account-row">
          <button className="account-profile" type="button" aria-expanded={accountSettingsOpen} onClick={() => setAccountSettingsOpen((open) => !open)}>
            <span className="avatar" aria-label={`${account.displayName} 头像`}>{account.initials}</span><span className="account-copy"><strong>{account.displayName}</strong><small>私人工作站</small></span><Settings2 size={15} />
          </button>
        </div>
      </div>
      {featureSelectionOpen && createPortal(<FeatureSelectionDialog dotEligible={Boolean(session.dotEligible)} onClose={closeFeatureSelection} />, document.body)}
      {transcriptionDialogOpen && <TranscriptionProviderDialog onBack={() => {
        setTranscriptionDialogOpen(false);
        setAccountSettingsOpen(true);
        requestAnimationFrame(() => transcriptionTrigger.current?.focus({ preventScroll: true }));
      }} />}
      {displaySettingsDialogOpen && <DisplaySettingsDialog
        chatFontSize={chatFontSize}
        fontSizeSaving={fontSizeSaving}
        onChangeFontSize={(delta) => void changeChatFontSize(delta)}
        themePreference={themePreference}
        onThemePreferenceChange={onThemePreferenceChange}
        onClose={() => setDisplaySettingsDialogOpen(false)}
      />}
      <div
        className="sidebar-resizer"
        role="separator"
        aria-label="调整侧边栏宽度"
        aria-orientation="vertical"
        aria-valuemin={SIDEBAR_WIDTH_MIN}
        aria-valuemax={SIDEBAR_WIDTH_MAX}
        aria-valuenow={sidebarWidth}
        tabIndex={0}
        title="拖动调整侧边栏宽度，双击恢复默认"
        onPointerDown={beginSidebarResize}
        onPointerMove={moveSidebarResize}
        onPointerUp={endSidebarResize}
        onPointerCancel={endSidebarResize}
        onDoubleClick={() => setSidebarWidth(SIDEBAR_WIDTH_DEFAULT)}
        onKeyDown={resizeSidebarWithKeyboard}
      />
    </aside>

    {projectSectionMenu && createPortal(<div
      className="project-menu-panel project-section-menu"
      data-project-menu
      role="menu"
      aria-label="项目操作"
      style={{ top: projectSectionMenu.top, left: projectSectionMenu.left }}
    >
      <button type="button" role="menuitem" onClick={() => { setProjectSectionMenu(null); if (features.paraBoard) setCreateTypeOpen(true); else setProjectDialogOpen(true); }}><Plus size={16} /><span>新建项目</span></button>
    </div>, document.body)}

    {projectMenu && projectMenuProject && createPortal(<div
      ref={projectMenuPanelRef}
      className="project-menu-panel"
      data-project-menu
      role="menu"
      aria-label={`项目 ${projectMenuProject.name} 操作`}
      style={{ top: projectMenu.top, left: projectMenu.left, maxHeight: "calc(100dvh - 16px)", overflowY: "auto" }}
    >
      {projectMenuProject.executor_id.startsWith("remote:") && <button
        type="button"
        role="menuitem"
        disabled={projectMenuProject.executor_status !== "online" || syncingProjects[projectMenuProject.id]}
        onClick={() => { setProjectMenu(null); void syncProject(projectMenuProject); }}
      title="导入此节点的 Codex 客户端会话；暂不导入 Antigravity 原生历史"
      ><RefreshCw size={16} className={syncingProjects[projectMenuProject.id] ? "spin" : ""} /><span>{syncingProjects[projectMenuProject.id] ? "正在刷新" : "刷新 Codex 任务"}</span></button>}
      <button type="button" role="menuitem" disabled={markingProjectsSeen[projectMenuProject.id]} onClick={() => void markProjectSeen(projectMenuProject)}><Check size={16} /><span>{markingProjectsSeen[projectMenuProject.id] ? "正在去掉未读" : "去掉所有未读"}</span></button>
      <button type="button" role="menuitem" onClick={() => openRecurring(projectMenuProject.id, null)}><Clock size={16} /><span>管理定时任务</span></button>
      <button type="button" role="menuitem" disabled={projectMenuProject.executor_id.startsWith("remote:")} title={projectMenuProject.executor_id.startsWith("remote:") ? "远端项目暂不支持网页管理技能" : "管理项目技能"} onClick={() => { setProjectMenu(null); setProjectSkillsDialogProject(projectMenuProject); }}><Pencil size={16} /><span>管理项目技能{projectMenuProject.executor_id.startsWith("remote:") ? "（远端暂不支持）" : ""}</span></button>
      <button type="button" role="menuitem" onClick={() => { setProjectMenu(null); void renameProject(projectMenuProject); }}><Pencil size={16} /><span>改名</span></button>
      <button type="button" role="menuitem" className="danger" disabled={projectMenuProject.has_dot_coordinator} title={projectMenuProject.has_dot_coordinator ? "项目包含固定 PP Dot 总管，不能归档" : undefined} onClick={() => void archiveProject(projectMenuProject)}><Archive size={16} /><span>归档项目</span></button>
    </div>, document.body)}

    {taskMenu && taskMenuConversation && createPortal(<div
      className="task-menu-panel"
      data-task-menu
      role="menu"
      aria-label={`任务 ${taskMenuConversation.title} 操作`}
      style={{ top: taskMenu.top, left: taskMenu.left }}
    >
      <button type="button" role="menuitem" onClick={() => void copyConversationLink(taskMenuConversation.id)}><Copy size={16} /><span>复制会话链接</span></button>
      <button type="button" role="menuitem" className={taskMenuConversation.pinned_at ? "active" : undefined} onClick={() => { setTaskMenu(null); void toggleConversationPin(taskMenuConversation); }}>{taskMenuConversation.pinned_at ? <PinOff size={16} /> : <Pin size={16} />}<span>{taskMenuConversation.pinned_at ? "取消置顶" : "置顶"}</span></button>
      <button type="button" role="menuitem" onClick={() => { setTaskMenu(null); void renameConversation(taskMenuConversation); }}><Pencil size={16} /><span>重命名</span></button>
      {features.paraBoard && <button type="button" role="menuitem" onClick={() => openConversationProjects(taskMenuConversation)}><LayoutDashboard size={16} /><span>关联项目</span></button>}
      {taskMenuConversation.active_wake_count
        ? <button type="button" role="menuitem" className="wake-menu-item active" title="查看自动续跑详情" onClick={() => openWakeDetails(taskMenuConversation)}><Clock size={16} /><span className="menu-item-copy"><strong>已安排的任务</strong><small>{wakeMenuDescription(taskMenuConversation)}</small></span></button>
        : <button type="button" role="menuitem" disabled={Boolean(taskMenuConversation.archived_at)} onClick={() => { setTaskMenu(null); setWakeDialogConversation(taskMenuConversation); }}><Clock size={16} /><span>安排自动续跑</span></button>}
      {!taskMenuConversation.is_dot_coordinator && <button type="button" role="menuitem" onClick={() => void archiveConversation(taskMenuConversation)}><Archive size={16} /><span>归档</span></button>}
      {!taskMenuConversation.is_dot_coordinator && <button type="button" role="menuitem" className="danger" onClick={() => { setTaskMenu(null); void deleteConversation(taskMenuConversation); }}><Trash2 size={16} /><span>删除</span></button>}
    </div>, document.body)}

    {features.paraBoard && createTypeOpen && <NewProjectChoice engines={projects} onClose={() => setCreateTypeOpen(false)} onFolder={() => { setCreateTypeOpen(false); setProjectDialogOpen(true); }} onBoard={(board) => { setCreateTypeOpen(false); openPara(board.id); }} />}
    {features.paraBoard && linkedProjectsConversation && <ParaConversationProjectsDialog key={linkedProjectsConversation.id} conversationId={linkedProjectsConversation.id} conversationTitle={linkedProjectsConversation.title} onClose={() => setLinkedProjectsConversation(null)} onOpen={(board, project) => { setLinkedProjectsConversation(null); openPara(board, project); }} />}
    {projectDialogOpen && <ProjectDialog onClose={() => setProjectDialogOpen(false)} onCreated={projectCreated} />}
    {projectSkillsDialogProject && <ProjectSkillsDialog project={projectSkillsDialogProject} onClose={() => setProjectSkillsDialogProject(null)} />}
    {wakeDialogConversation && <WakePlanDialog conversation={wakeDialogConversation} onClose={() => setWakeDialogConversation(null)} onCreated={(result) => {
      const conversation = wakeDialogConversation;
      setWakeDialogConversation(null);
      void refreshWakeView(conversation).then(() => {
        if (result.targetConversation && result.targetConversation.id !== conversation.id) {
          selectedIdRef.current = result.targetConversation.id;
          setSelectedId(result.targetConversation.id);
        }
      });
    }} />}
    {wakeDetailsConversation && <WakePlanDetailsDialog
      conversation={wakeDetailsConversation}
      onClose={() => setWakeDetailsConversation(null)}
      onChanged={() => refreshWakeView(wakeDetailsConversation)}
    />}
    {archivedDialogOpen && <ArchivedConversationsDialog
      onClose={() => setArchivedDialogOpen(false)}
      onSelect={(conversation) => { if (!leaveRecurring()) return; setArchivedDialogOpen(false); setAccountSettingsOpen(false); setSelectedId(conversation.id); }}
      onRestored={(conversation) => void refreshList(false, conversation.project_id).catch((reason) => setError(reason instanceof Error ? reason.message : "任务列表刷新失败"))}
    />}
    {personalMemoryDialogOpen && <PersonalMemoryDialog onClose={() => setPersonalMemoryDialogOpen(false)} />}
    {voiceLexiconDialogOpen && <VoiceLexiconDialog onClose={() => setVoiceLexiconDialogOpen(false)} />}
    {publicSharesDialogOpen && <PublicSharesDialog onClose={() => setPublicSharesDialogOpen(false)} onSelect={(id) => { if (!leaveRecurring()) return; setPublicSharesDialogOpen(false); setSelectedId(id); }} />}
    {nodeTransfersOpen && createPortal(<NodeTransfersDialog onClose={() => setNodeTransfersOpen(false)} />, document.body)}
    {accountAuthDialogOpen && createPortal(<AccountAuthDialog onClose={() => setAccountAuthDialogOpen(false)} />, document.body)}

    {features.judgmentBook && <JudgmentWorkspace projects={projects} visible={judgmentVisible} onMenu={()=>setSidebarOpen(true)} initialId={judgmentId} onIdChange={setJudgmentId} onDirty={markJudgmentDirty} onConversation={(pid,cid)=>{selectProjectConversation(pid,cid);void refreshList(false,pid);}}/>}
    {features.opportunityCards && <OpportunityWorkspace key={session.accountId} accountId={session.accountId!} projects={projects} visible={opportunityVisible} topicId={opportunityTopic} onTopicChange={setOpportunityTopic} createTopic={opportunityCreate} navigation={opportunityNavigation} onMenu={() => setSidebarOpen(true)} onCreateProject={() => setProjectDialogOpen(true)}
      onConversation={(pid, cid) => { selectProjectConversation(pid, cid); void refreshList(false, pid); }}
      onRecurring={(pid, tid) => { openRecurring(pid, tid); }} onProject={(bid, pid) => openPara(bid, pid)} />}
    {features.paraBoard && paraBoardId && <ParaWorkspace key={paraBoardId} boardId={paraBoardId} openProjectId={paraProjectId} navigationKey={paraNavigation} onNavigate={openPara} visible={paraVisible} accountId={session.accountId!} engines={projects}
      onMenu={() => setSidebarOpen(true)}
      onOpenConversation={(id, engineId) => { setParaVisible(false); setOpportunityVisible(false); setSidebarOpen(false); selectProjectConversation(engineId, id); void refreshList(false, engineId); }} />}
    {recurringView && projects.find(p => p.id === recurringView.projectId) && <WorkspaceLoadBoundary onBack={() => setRecurringView(null)}><Suspense fallback={<main className="workspace" role="status">正在加载定时任务…</main>}><RecurringWorkspace onJudgment={features.judgmentBook ? id=>openJudgments(id):undefined} onOpportunity={features.opportunityCards ? id => openOpportunities(id) : undefined} loading={recurringLoading} loadError={recurringError} project={projects.find(p => p.id === recurringView.projectId)!} tasks={recurringTasks.filter(t => t.project_id === recurringView.projectId)} taskId={recurringView.taskId} onOpen={id => openRecurring(recurringView.projectId, id)} onChanged={refreshRecurring} onMenu={() => setSidebarOpen(true)} onDirty={markRecurringDirty} onConversation={id => { selectProjectConversation(recurringView.projectId, id); void refreshList(false, recurringView.projectId); }} /></Suspense></WorkspaceLoadBoundary>}
    <ConversationVoiceProvider onActivityChange={handleRealtimeVoiceActivity} recordingBusy={voiceInputActive} conversationId={selectedId} enabled={Boolean(session.dotEligible)} workspaceVisible={!(judgmentVisible || opportunityVisible || recurringView || (features.paraBoard && paraVisible))} onOpen={id=>{setJudgmentVisible(false);setOpportunityVisible(false);setParaVisible(false);setRecurringView(null);setConversationRoute({...readConversationLocation(conversationLocation(window.location.href,id)),fromHistory:true});}}><CallPreview renderReader={id=><FilePreviewPage key={id} fileId={id} userInitials={resolveAccountIdentity(session).initials} onSessionExpired={onLogout} resolvedTheme={resolveTheme(themePreference,window.matchMedia("(prefers-color-scheme: dark)").matches)} themePreference={themePreference} onThemePreferenceChange={onThemePreferenceChange}/>}/><DotProvider conversationId={selectedId} enabled={Boolean(session.dotEligible)}><main style={judgmentVisible || opportunityVisible || recurringView || (features.paraBoard && paraVisible) ? { display: "none" } : undefined} className={`workspace ${queuePrompts.length ? "has-pending-queue" : ""}`}>
      <header className="workspace-header workspace-context-header" ref={workspaceHeaderRef}>
        <div className="workspace-header-row">
          <button className="icon-button context-round-button mobile-only" onClick={() => setSidebarOpen(true)} aria-label="打开侧栏"><Menu size={19} /></button>
          <details className={`conversation-menu context-capsule${showingGeminiMetrics ? " has-antigravity-usage" : ""}`} ref={conversationMenuRef} onToggle={(event) => {
            const menu = event.currentTarget;
            setConversationMenuOpen(menu.open);
            if (menu.open) menu.closest("header")?.querySelectorAll<HTMLDetailsElement>("details[open]").forEach((other) => { if (other !== menu) other.open = false; });
            if (!menu.open && menu.contains(document.activeElement)) menu.querySelector("summary")?.focus();
          }} onBlur={(event) => {
            if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }}>
            <summary className="context-capsule-trigger" title={`${workspaceTitle} · ${workspaceSubtitle}`} aria-label={`会话上下文与操作：${workspaceTitle} · ${workspaceSubtitle}`} aria-haspopup="dialog" aria-expanded={conversationMenuOpen} aria-controls="conversation-context-panel" onKeyDown={(event) => {
              if (event.key !== "ArrowDown") return;
              event.preventDefault();
              if (conversationMenuRef.current) conversationMenuRef.current.open = true;
              requestAnimationFrame(() => conversationMenuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus());
            }}>
              <span className="workspace-context-copy"><strong>{workspaceTitle}</strong><small>{workspaceSubtitle}</small></span>
              <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <div id="conversation-context-panel" className="conversation-menu-panel ui-dialog" role="dialog" aria-label="会话上下文与操作">
              {selectedConversation && <>
              <div className="conversation-menu-actions" role="menu" aria-label="会话操作" onKeyDown={(event) => {
                if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)"));
                const index = items.indexOf(document.activeElement as HTMLButtonElement);
                if (index < 0) return;
                event.preventDefault();
                items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
              }}>
                <DotLedgerMenuItem onSelect={() => { if (conversationMenuRef.current) conversationMenuRef.current.open = false; }} />
                <button role="menuitem" onClick={() => void copyConversationLink(selectedConversation.id)}><Copy size={17} /><span>复制会话链接</span></button>
                {features.paraBoard && <button role="menuitem" onClick={() => openConversationProjects(selectedConversation)}><LayoutDashboard size={17} /><span>关联项目</span></button>}
                {selectedConversation.archived_at
                ? <button role="menuitem" onClick={() => void restoreConversation(selectedConversation)}><RotateCcw size={17} /><span>恢复到侧边栏</span></button>
                : <>
                  <button role="menuitem" onClick={() => void toggleConversationPin(selectedConversation)}>{selectedConversation.pinned_at ? <PinOff size={17} /> : <Pin size={17} />}<span>{selectedConversation.pinned_at ? "取消置顶" : "置顶"}</span></button>
                  {selectedConversation.active_wake_count
                    ? <button role="menuitem" className="wake-menu-item active" title="查看自动续跑详情" onClick={() => openWakeDetails(selectedConversation)}><Clock size={17} /><span className="menu-item-copy"><strong>已安排的任务</strong><small>{wakeMenuDescription(selectedConversation)}</small></span></button>
                    : <button role="menuitem" onClick={() => { if (conversationMenuRef.current) conversationMenuRef.current.open = false; setWakeDialogConversation(selectedConversation); }}><Clock size={17} /><span>安排自动续跑</span></button>}
                  {latestHandoff
                    ? <button role="menuitem" disabled={submitting || sending} onClick={() => void createConversationFromHandoff()}><BookOpen size={17} /><span>用交接摘要新建会话</span></button>
                    : <button role="menuitem" disabled={submitting || sending || Boolean(selectedConversation.has_pending_work) || Boolean(selectedConversation.active_wake_count)} onClick={() => void requestContextHandoff()}><BookOpen size={17} /><span>生成交接摘要</span></button>}
                  {!selectedConversation.is_dot_coordinator && <button role="menuitem" onClick={() => void archiveConversation(selectedConversation)}><Archive size={17} /><span>归档</span></button>}
                </>}</div>
              <div className="conversation-menu-separator" role="separator" />
              <div className="conversation-menu-info" role="group" aria-label="会话容量信息">
                {!showingGeminiMetrics && !showingClaudeMetrics && <div className="conversation-menu-info-row" title="Codex 在磁盘上维护的当前会话记录文件大小">
                  <HardDrive size={16} /><span><small>Rollout 文件</small><strong>{currentDetail ? currentDetail.rolloutBytes === null ? "暂无数据" : formatRolloutBytes(currentDetail.rolloutBytes) : "读取中…"}</strong></span>
                </div>}
                <div className="conversation-menu-info-row" title="最近一次请求使用的输入上下文 / 当前模型上下文窗口">
                  <Bot size={16} /><span><small>{showingClaudeMetrics ? "Claude Code 上下文" : showingGeminiMetrics ? "Antigravity 上下文" : "Codex 上下文"}</small><strong>{currentDetail ? displayedContextUsage ? formatContextUsage(displayedContextUsage.inputTokens, displayedContextUsage.modelContextWindow) : "暂无数据" : "读取中…"}</strong></span>
                </div>
                {!showingGeminiMetrics && !showingClaudeMetrics && <div className="conversation-menu-info-row" title="当前 Codex 套餐周期的剩余额度">
                  <Gauge size={16} /><span><small>套餐额度</small><strong>{currentDetail ? currentDetail.packageQuota ? `${Math.round(currentDetail.packageQuota.remainingPercent)}%` : "暂无数据" : "读取中…"}</strong></span>
                </div>}
                {showingGeminiMetrics && conversationMenuOpen && currentProject?.executor_id && <AntigravityUsagePanel key={currentProject.executor_id} executorId={currentProject.executor_id} />}
                {showingClaudeMetrics && conversationMenuOpen && currentProject?.executor_id && <ClaudeUsagePanel key={currentProject.executor_id} executorId={currentProject.executor_id} />}
              </div>
              </>}
            </div>
          </details>

          <button className="icon-button context-round-button context-new" onClick={() => void newConversation()} aria-label="新建会话" title="新建会话"><SquarePen size={19} /></button>
        </div>
        {(maintenancePhase !== "idle" || maintenanceStatus?.deployment || (currentDetail && !showingGeminiMetrics && !showingClaudeMetrics && shouldWarnAboutRollout(currentDetail.rolloutBytes))) && <div className="workspace-header-statuses">
          {maintenancePhase !== "idle" && <span className="maintenance-state" role="status" aria-live="polite" title={maintenanceStatus?.message ?? undefined}><LoaderCircle className="spin" size={13} /><span>{maintenanceStatusLabel(maintenancePhase, maintenanceStatus)}</span></span>}
          {maintenanceStatus?.deployment && <DeploymentStatusPanel status={maintenanceStatus.deployment} />}
          {currentDetail && !showingGeminiMetrics && !showingClaudeMetrics && shouldWarnAboutRollout(currentDetail.rolloutBytes) && <details className="rollout-warning" key={currentDetail.conversation.id} ref={rolloutWarningRef}>
            <summary className="icon-button" aria-label={`rollout 容量提醒：${formatRolloutBytes(currentDetail.rolloutBytes!)}`} title="rollout 容量提醒"><HardDrive size={17} /><span /></summary>
            <div className="rollout-warning-panel" role="status">
              <strong>rollout 已达到 {formatRolloutBytes(currentDetail.rolloutBytes!)}</strong>
              <p>超过 {formatRolloutBytes(ROLLOUT_WARNING_BYTES)} 提醒阈值。rollout 是 Codex 维护的本地会话记录；容量大表示会话历史和磁盘占用较重，并不代表每轮都会上传整个文件，也不能单独说明网络超时。</p>
            </div>
          </details>}
        </div>}
      </header>
      <ConversationVoiceWorkspace>
      {currentDetail?.conversation.cold_storage_state === "restoring" && <ConversationRestoreStatus key={currentDetail.conversation.id} conversationId={currentDetail.conversation.id} compact/>}
      {conversationLinkError ? <section className="conversation-loading" role="alert"><span>{conversationLinkError}</span><button type="button" onClick={() => { resolvingLinkRef.current = true; setConversationRoute({ ...readConversationLocation(window.location.href), fromHistory: true }); }}>重试打开会话</button></section>
          : currentDetail ? <Chat detail={currentDetail} agentOptions={agentOptions} renderVoiceStatus={(prompt, waiting, editOnly) => {
            const edit = <button type="button" className="voice-slot-edit" aria-label="编辑" title="编辑"
              disabled={Boolean(editingPending) || voiceInputActive || submitting || steering || Boolean(selectedId && voiceTransfers[selectedId])}
              onClick={() => void beginPendingEdit(prompt)}><Pencil size={12} />编辑</button>;
            const available = !prompt.voiceDelegation && !prompt.voice_editor && prompt.voiceSubmission?.editable
              && !prompt.voiceSubmission.steer_state && prompt.steer_state !== "requested" && prompt.steer_state !== "sending";
            if (editOnly) return available ? edit : null;
            const failedGuide = prompt.voiceSubmission?.state !== "failed" && prompt.voiceSubmission?.steer_state === "failed";
            const retryButton = failedGuide && slotButton(prompt, guideFor(prompt, destination));
            return <span className="voice-slot-status">
              <PendingVoiceStatus prompt={prompt} waiting={waiting} disabled={submitting || steering} onRetry={retryVoice} onDiscard={() => void deletePendingPrompt(prompt)} />
              {available && !failedGuide ? edit : null}
              {failedGuide && <>
                {retryButton && <button type="button" disabled={submitting || steering} {...retryButton}>重新引导</button>}
                {edit}
                <button type="button" disabled={submitting || steering} onClick={() => void deletePendingPrompt(prompt)}>删除</button>
              </>}
            </span>;
          }} activities={activities} activitiesLoading={activitiesLoading} sending={sending} loadingOlderMessages={loadingOlderMessages} messagesRef={messagesRef} onMessageLayout={followMessageLayout} onMessagesScroll={handleMessagesScroll} onAskAgent={askAgentAbout} onFetchRemoteFile={fetchRemoteMessageFile} remoteFileFetchEnabled={remoteFileFetchEnabled} userInitials={account.initials} chatFontSize={chatFontSize} onCancelWake={cancelWakePlan} onPostponeWake={postponeWakePlan} onTriggerWake={triggerWakePlan} onEditWake={() => openWakeDetails(currentDetail.conversation)} />
        : loadingConversation ? <ConversationLoading conversationId={selectedId??undefined} restoring={restoringConversationSelection} state={conversationLoad?.id === selectedId ? conversationLoad.state : undefined} onRetry={() => { if (selectedId) { setError(""); void reconcile(selectedId, true); } }} />
        : <Welcome onSuggestion={(text) => setInput(text)} />}
      {(error || choice?.error || composerError) && <TransientNotice className="toast" role="alert" message={error || choice?.error || composerError} revision={`${errorRevision}:${composerScope}:${composerErrorNotice.revision}`} onDismiss={() => { setError(""); if (choice?.error) selections.clearError(selectionScope); setComposerError(""); setCleanupRetry(null); }}><span>{error || choice?.error || composerError}</span>{cleanupRetry && <button type="button" onClick={() => void deleteConversation(cleanupRetry, true)}>重试清理</button>}<button aria-label="关闭错误提示" onClick={() => { setError(""); if (choice?.error) selections.clearError(selectionScope); setComposerError(""); setCleanupRetry(null); }}><X size={16} /></button></TransientNotice>}
      {notice && <TransientNotice className="toast info" message={notice} revision={noticeRevision} onDismiss={() => setNotice("")}><span>{notice}</span><button aria-label="关闭提示" onClick={() => setNotice("")}><X size={16} /></button></TransientNotice>}
      {selectedId && !editingPending && remoteConflict !== undefined && <div className="archived-conversation-banner draft-recovery" data-draft-versions>
        <details>
          <summary>另一页修改了草稿，自动保存已暂停。展开核对</summary>
          <div className="draft-copy">
            {remoteConflict?.quote_excerpt && <div>引用「{remoteConflict.quote_excerpt}」</div>}
            {remoteConflict?.content || "（服务器正文为空）"}
          </div>
          <button type="button" disabled={submitting} onClick={()=>resolveDraftConflict(true)}>保存当前输入</button>
          <button type="button" disabled={submitting} onClick={()=>resolveDraftConflict(false)}>使用服务器草稿</button>
        </details>
      </div>}
      {selectedId && conflictCopy && <div className="archived-conversation-banner draft-recovery" data-draft-conflict>
        <details>
          <summary>已单独保留一份{conflictCopy.editing?"待发送编辑":"本页草稿"}，展开核对</summary>
          <div className="draft-copy">
            {conflictCopy.quoteExcerpt && <div>引用「{conflictCopy.quoteExcerpt}」</div>}
            {conflictCopy.content || "（正文为空）"}
          </div>
          {conflictCopy.files?.map((file,index)=><button key={index} type="button" onClick={()=>{
            const link=document.createElement("a");
            link.href=URL.createObjectURL(file); link.download=file.name; link.click();
            window.setTimeout(()=>URL.revokeObjectURL(link.href),60_000);
          }}>另存本页附件 {file.name}</button>)}
          <button type="button" onClick={()=>void copyTextToClipboard([conflictCopy.quoteExcerpt,conflictCopy.content].filter(Boolean).join("\n"))
            .then(()=>setNotice("已复制草稿")).catch(()=>setError("请选中文字后手动复制。"))}>复制草稿</button>
          <button type="button" onClick={()=>{
            discardDraftConflict(draftScopeFor(selectedId,conflictCopy.editing));
            setConflictCopy(undefined);
          }}>移除此副本</button>
        </details>
      </div>}
      {currentDetail?.conversation.archived_at && <div className="archived-conversation-banner"><Archive size={15} /><span>这是已归档会话，只读查看；消息、附件和 rollout 仍保存在原处。</span><button type="button" onClick={() => void restoreConversation(currentDetail.conversation)}>恢复</button></div>}
      {conversationSelectionReady && !conversationLinkError && currentDetail?.finalChoices &&
        currentDetail.conversation.id === selectedId && !sending && !currentDetail.activeJob && !currentDetail.wakePlan &&
        !currentDetail.pendingPrompts.length && currentDetail.messages.at(-1)?.id === currentDetail.finalChoices.messageId &&
        <FinalChoices key={currentDetail.finalChoices.messageId} source={currentDetail.finalChoices}
          conversationId={currentDetail.conversation.id} refresh={() => reconcile(currentDetail.conversation.id)} />}
      {conversationSelectionReady && !conversationLinkError && (!selectedId || !selectedConversation?.archived_at) && <ComposerSessions sessionKey={selectedId ? composerSessionKeys.current.get(selectedId) ?? selectedId : composerScope} focusOnMount={Boolean(openingScope)} onTransfersChange={setVoiceTransfers} accountId={session.accountId ?? null} input={input} setInput={value => {
        setInput(value);
        if (openingScope && openingScopeRef.current === openingScope) writeOpeningDraft(session.accountId!, activeProjectId ?? "__default__", {scope:openingScope, content:value});
      }} askAgentQuote={askAgentQuote} onClearAskAgentQuote={() => setAskAgentQuote("")} focusRequest={composerFocusRequest} files={files} setFiles={setFiles} draftFiles={composerDraft?.files ?? []} draftUploads={draftUploads} draftSaveState={draftSaveState} sending={sending} submitting={submitting} pendingBusy={submitting || steering} selectionSaving={selectionSaving}
        conversationId={selectedId}
        savedVoiceLinks={composerDraft?.voice_transcription_ids_json}
        openingRecording={openingScope ? { requestId: openingScope.slice("opening:".length), projectId: activeProjectId, request: creatingConversationProjectsRef.current.get(activeProjectId ?? "__default__")?.request } : undefined}
        pendingPrompts={queuePrompts} editingPending={editingPending && currentDetail?.editingPrompt?.id === editingPending.id
          && currentDetail.editingPrompt.updated_at === editingPending.updated_at ? currentDetail.editingPrompt : editingPending} removedEditingFileIds={removedEditingFileIds}
        agentOptions={agentOptions} selectedModel={selectedModel} reasoningEffort={reasoningEffort}
        onModelChange={changeModel} onReasoningChange={changeReasoning}
        onReorderPending={(ordered) => void reorderPendingPrompts(ordered)} onEditPending={(prompt) => void beginPendingEdit(prompt)}
        onDeletePending={(prompt) => void deletePendingPrompt(prompt)} onSteerPending={steerPendingPrompt} destination={destination}
        onRetryVoice={retryVoice}
        waitingForWake={Boolean(currentDetail?.wakePlan)} onCancelPendingEdit={() => void cancelPendingEdit()}
        onAddFiles={(incoming) => void addComposerFiles(incoming)} onCancelDraftUpload={cancelComposerDraftUpload} onPauseDraftUpload={pauseComposerDraftUpload} onResumeDraftUpload={resumeComposerDraftUpload} onRemoveDraftFile={(file) => void removeComposerDraftFile(file)} onClearDraft={() => void clearComposerDraft()}
        onRemoveEditingFile={(fileId) => setRemovedEditingFileIds((current) => [...current, fileId])}
        onRestoreEditingFile={(fileId) => setRemovedEditingFileIds((current) => current.filter((id) => id !== fileId))}
        onVoiceActivityChange={(active, _keep, _upload, mic) => { voiceInputActiveRef.current = active; setVoiceInputActive(Boolean(mic)); }}
        onVoiceTranscript={persistVoiceDraft}
        onVoiceSendRecording={sendVoiceRecording}
        onVoiceSendAfterTranscription={(conversationId, content, quoteExcerpt, voiceTranscriptionIds) => { void sendVoiceTranscription(conversationId, content, quoteExcerpt, voiceTranscriptionIds); }}
        onSend={send} onCancel={job && selectedId ? () => void api.cancelConversation(selectedId).then(() => reconcile(selectedId)) : undefined} />}
    </ConversationVoiceWorkspace></main></DotProvider></ConversationVoiceProvider>
  </div>;
}

function ConversationLoading({ conversationId, restoring = false, state, onRetry }: { conversationId?:string; restoring?: boolean; state?: "loading" | "restoring" | "waiting" | "error"; onRetry?: () => void }) {
  const failed = state === "error";
  if(conversationId && !failed && (state==="restoring" || state==="waiting"))return <section className="conversation-loading"><ConversationRestoreStatus conversationId={conversationId}/></section>;
  return <section className="conversation-loading" role={failed ? "alert" : "status"} aria-live="polite">
    {!failed && <LoaderCircle className="spin" size={23} />}
    <span>{failed ? "任务或历史加载失败，请重试。" : state === "waiting" ? "正在等待恢复历史" : state === "restoring" ? "正在恢复历史…" : restoring ? "正在恢复上次任务…" : "正在加载任务…"}</span>
    {state === "waiting" && <span>同账号其他任务正在运行，结束后会自动恢复。</span>}
    {failed && <button type="button" onClick={onRetry}>重试恢复历史</button>}
  </section>;
}

function ArchivedConversationsDialog({ onClose, onSelect, onRestored }: {
  onClose: () => void;
  onSelect: (conversation: Conversation) => void;
  onRestored: (conversation: Conversation) => void;
}) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async (offset = 0) => {
    setLoading(true); setError("");
    try {
      const page = await api.archivedConversations({ limit: 100, offset });
      setConversations((current) => offset ? [...current, ...page.conversations] : page.conversations);
      setTotal(page.total);
      setHasMore(page.hasMore);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "已归档会话加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const close = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [onClose]);

  async function restore(conversation: Conversation) {
    if (restoringId) return;
    setRestoringId(conversation.id); setError("");
    try {
      const result = await api.restoreConversation(conversation.id);
      setConversations((current) => current.filter((item) => item.id !== conversation.id));
      setTotal((current) => Math.max(0, current - 1));
      onRestored(result.conversation);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "恢复归档失败");
    } finally {
      setRestoringId(null);
    }
  }

  return <div className="project-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="project-dialog archived-dialog" role="dialog" aria-modal="true" aria-labelledby="archived-dialog-title">
      <header><div><h2 id="archived-dialog-title">已归档的会话</h2><p>共 {total} 条。归档只影响侧边栏显示，历史消息、附件、草稿和 rollout 均未删除。</p></div><button type="button" onClick={onClose} aria-label="关闭已归档会话"><X size={18} /></button></header>
      <div className="archived-conversation-list" aria-busy={loading}>
        {conversations.map((conversation) => <div className="archived-conversation-row" key={conversation.id}>
          <button type="button" className="archived-conversation-open" onClick={() => onSelect(conversation)}>
            <Archive size={16} /><span><strong>{conversation.title}</strong><small>归档于 {formatFullDateTime(conversation.archived_at!)}</small></span>
          </button>
          <button type="button" className="archived-conversation-restore" disabled={Boolean(restoringId)} onClick={() => void restore(conversation)} title="恢复到侧边栏" aria-label={`恢复 ${conversation.title}`}>
            {restoringId === conversation.id ? <LoaderCircle className="spin" size={15} /> : <RotateCcw size={15} />}
          </button>
        </div>)}
        {!loading && conversations.length === 0 && <div className="archived-conversation-empty">还没有已归档会话</div>}
        {loading && conversations.length === 0 && <div className="archived-conversation-empty"><LoaderCircle className="spin" size={17} />正在加载…</div>}
      </div>
      {hasMore && <button type="button" className="archived-load-more" disabled={loading} onClick={() => void load(conversations.length)}>{loading ? "正在加载…" : "加载更多"}</button>}
      {error && <div className="project-dialog-error">{error}</div>}
    </section>
  </div>;
}

function WakePlanDialog({ conversation, onClose, onCreated }: {
  conversation: Conversation;
  onClose: () => void;
  onCreated: (result: Awaited<ReturnType<typeof api.createTimeWake>>) => void;
}) {
  const [delay, setDelay] = useState("2");
  const [unit, setUnit] = useState<"minutes" | "hours" | "days">("hours");
  const [label, setLabel] = useState("两小时后自动继续");
  const [prompt, setPrompt] = useState("请检查之前任务的最新状态和结果，并从中断处继续；如果仍需等待，请根据实际情况再次安排下一次自动续跑。");
  const [newConversation, setNewConversation] = useState(false);
  const [agentOptions, setAgentOptions] = useState<AgentOptions | null>(null);
  const [model, setModel] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setAgentOptions(null);
    setError("");
    void api.agentOptions({ conversationId: conversation.id }).then((options) => {
      if (!active) return;
      setAgentOptions(options);
      setModel(options.selection.model);
      setReasoningEffort(options.selection.reasoningEffort);
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "续跑模型选项加载失败");
    });
    return () => { active = false; };
  }, [conversation.id]);

  const selectedModel = agentOptions?.models.find((option) => option.id === model);
  const effortOptions = modelReasoningOptions(agentOptions, model);

  function changeModel(nextModel: string) {
    setModel(nextModel);
    if (agentOptions) setReasoningEffort(reasoningForModel(agentOptions, nextModel, model, reasoningEffort));
  }

  useEffect(() => {
    const close = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [busy, onClose]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const amount = Number(delay);
    const multiplier = unit === "minutes" ? 60 : unit === "hours" ? 3600 : 86400;
    if (!Number.isFinite(amount) || amount <= 0 || !prompt.trim() || !model || !reasoningEffort) { setError("请填写有效的等待时间、续跑指令、模型和思考深度。"); return; }
    setBusy(true); setError("");
    try {
      const result = await api.createTimeWake(conversation.id, {
        delaySeconds: Math.round(amount * multiplier),
        label: label.trim(),
        prompt: prompt.trim(),
        newConversation,
        model,
        reasoningEffort,
      });
      onCreated(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "自动续跑安排失败");
      setBusy(false);
    }
  }

  return <div className="project-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <form className="project-dialog wake-plan-dialog" role="dialog" aria-modal="true" aria-labelledby="wake-plan-dialog-title" onSubmit={submit}>
      <header><div><h2 id="wake-plan-dialog-title">安排自动续跑</h2><p>“{conversation.title}”会在时间到达后{newConversation ? "在新会话中" : "回到原会话"}继续。每次触发一次；Agent 可在下一轮按需再次安排。</p></div><button type="button" onClick={onClose} disabled={busy} aria-label="关闭"><X size={18} /></button></header>
      <div className="project-dialog-body wake-plan-fields">
        <label>等待时间<div className="wake-delay-row"><input type="number" min="1" step="0.1" value={delay} onChange={(event) => setDelay(event.target.value)} /><select value={unit} onChange={(event) => setUnit(event.target.value as typeof unit)}><option value="minutes">分钟</option><option value="hours">小时</option><option value="days">天</option></select></div></label>
        <label>显示名称<input value={label} maxLength={120} onChange={(event) => setLabel(event.target.value)} placeholder="例如：两小时后检查" /></label>
        <label className="wake-conversation-toggle"><input type="checkbox" checked={newConversation} onChange={(event) => setNewConversation(event.target.checked)} /><span><strong>新建会话继续</strong><small>{newConversation ? "安排时立即创建新会话，等待和结果都留在新会话。" : "保持关闭时，到点后接着当前会话继续。"}</small></span></label>
        <div className="wake-selection-row">
          <label>续跑模型<select value={model} disabled={!agentOptions} onChange={(event) => changeModel(event.target.value)}>{agentOptions && model && !selectedModel && <option value={model} disabled>{model}（当前不可用）</option>}{agentOptions?.models.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
          <label>思考深度<select value={reasoningEffort} disabled={!agentOptions || effortOptions.length === 0} onChange={(event) => setReasoningEffort(event.target.value)}>{effortOptions.map((effort) => <option key={effort.id} value={effort.id}>{effort.label}</option>)}</select></label>
        </div>
        {agentOptions && <p className="wake-selection-summary">本次续跑：{selectedModel?.label ?? model} · {effortOptions.find((effort) => effort.id === reasoningEffort)?.label ?? reasoningEffort}</p>}
        <label>到点后交给 Agent 的指令<textarea value={prompt} maxLength={20_000} rows={6} onChange={(event) => setPrompt(event.target.value)} /></label>
        <p className="wake-plan-note"><Clock size={14} />等待不占用 Worker，也不会用 sleep 保持任务；到点后仍会遵守会话串行和机器容量。</p>
        {error && <div className="project-dialog-error">{error}</div>}
      </div>
      <footer><span /><div><button type="button" onClick={onClose} disabled={busy}>取消</button><button type="submit" className="primary-button" disabled={busy || !agentOptions}>{busy ? <><LoaderCircle className="spin" size={15} />正在安排</> : "确认安排"}</button></div></footer>
    </form>
  </div>;
}

function wakeDeadlineInputValue(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const part = (number: number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}T${part(date.getHours())}:${part(date.getMinutes())}:${part(date.getSeconds())}`;
}

function wakeDeadlineIso(value: string): string | null {
  if (!value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function WakePlanDetailsDialog({ conversation, onClose, onChanged }: { conversation: Conversation; onClose: () => void; onChanged: () => Promise<void> }) {
  const [plan, setPlan] = useState<WakePlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"cancel" | "postpone" | "trigger" | "reschedule" | "save" | "">("");
  const [editingPrompts, setEditingPrompts] = useState(true);
  const [deadlineInput, setDeadlineInput] = useState("");
  const [successPrompt, setSuccessPrompt] = useState("");
  const [failurePrompt, setFailurePrompt] = useState("");
  const [timeoutPrompt, setTimeoutPrompt] = useState("");
  const [agentOptions, setAgentOptions] = useState<AgentOptions | null>(null);
  const [model, setModel] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>("");
  const [openSettingMenu, setOpenSettingMenu] = useState<"model" | "effort" | null>(null);
  const [error, setError] = useState("");

  function applyPlan(next: WakePlan | null) {
    setPlan(next);
    setDeadlineInput(wakeDeadlineInputValue(next?.deadline_at));
    setSuccessPrompt(next?.success_prompt ?? "");
    setFailurePrompt(next?.failure_prompt ?? "");
    setTimeoutPrompt(next?.timeout_prompt ?? "");
    setModel(next?.agent_model ?? "");
    setReasoningEffort(next?.reasoning_effort ?? "");
  }

  const promptDirty = Boolean(plan && editingPrompts && (
    successPrompt !== plan.success_prompt
    || (plan.mode === "event_or_deadline" && (failurePrompt !== plan.failure_prompt || timeoutPrompt !== plan.timeout_prompt))
    || model !== plan.agent_model
    || reasoningEffort !== plan.reasoning_effort
  ));
  const deadlineDirty = Boolean(plan && deadlineInput !== wakeDeadlineInputValue(plan.deadline_at));
  const dirty = promptDirty || deadlineDirty;

  function requestClose() {
    if (busy) return;
    if (dirty && !window.confirm("等待计划修改尚未保存，确定放弃修改并关闭吗？")) return;
    onClose();
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    setAgentOptions(null);
    void Promise.all([api.activeWake(conversation.id), api.agentOptions({ conversationId: conversation.id })]).then(([wake, options]) => {
      if (!active) return;
      setAgentOptions(options);
      applyPlan(wake.wakePlan);
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "等待详情读取失败");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [conversation.id]);

  useEffect(() => {
    if (!dirty) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    const close = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") requestClose(); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [busy, dirty, onClose]);

  async function run(kind: "cancel" | "postpone" | "trigger") {
    if (!plan || busy) return;
    if (dirty && !window.confirm("续跑修改尚未保存，继续此操作将放弃当前修改，确定继续吗？")) return;
    setBusy(kind); setError("");
    try {
      if (kind === "postpone") {
        const result = await api.rescheduleWake(conversation.id, plan.id, 30 * 60);
        applyPlan(result.wakePlan);
        await onChanged();
        return;
      }
      if (kind === "cancel") await api.cancelWake(conversation.id, plan.id);
      else await api.triggerWake(conversation.id, plan.id);
      await onChanged();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "等待计划操作失败");
    } finally {
      setBusy("");
    }
  }

  async function saveDeadline() {
    if (!plan || busy || !deadlineDirty) return;
    const deadlineAt = wakeDeadlineIso(deadlineInput);
    if (!deadlineAt) {
      setError("请输入有效的安排时间。");
      return;
    }
    setBusy("reschedule");
    setError("");
    try {
      const result = await api.rescheduleWakeAt(conversation.id, plan.id, deadlineAt);
      if (result.wakePlan.state !== "armed") {
        await onChanged();
        onClose();
        return;
      }
      setPlan(result.wakePlan);
      setDeadlineInput(wakeDeadlineInputValue(result.wakePlan.deadline_at));
      await onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "安排时间保存失败");
    } finally {
      setBusy("");
    }
  }

  function cancelPromptEdit() {
    if (!plan || busy) return;
    setSuccessPrompt(plan.success_prompt);
    setFailurePrompt(plan.failure_prompt);
    setTimeoutPrompt(plan.timeout_prompt);
    setModel(plan.agent_model);
    setReasoningEffort(plan.reasoning_effort);
    setEditingPrompts(false);
    setOpenSettingMenu(null);
    setError("");
  }

  function changeModel(nextModel: string) {
    setModel(nextModel);
    if (agentOptions) setReasoningEffort(reasoningForModel(agentOptions, nextModel, model, reasoningEffort));
  }

  async function savePrompts() {
    if (!plan || busy) return;
    const prompts = plan.mode === "time"
      ? [successPrompt]
      : [successPrompt, failurePrompt, timeoutPrompt];
    if (prompts.some((prompt) => !prompt.trim() || prompt.trim().length > 20_000)) {
      setError("续跑提示词不能为空，且每段不能超过 20,000 个字符。");
      return;
    }
    setBusy("save");
    setError("");
    try {
      const result = await api.updateWakePrompts(conversation.id, plan.id, {
        revision: plan.revision,
        successPrompt: successPrompt.trim(),
        failurePrompt: plan.mode === "event_or_deadline" ? failurePrompt.trim() : undefined,
        timeoutPrompt: plan.mode === "event_or_deadline" ? timeoutPrompt.trim() : undefined,
        model,
        reasoningEffort,
      });
      setPlan(result.wakePlan);
      setSuccessPrompt(result.wakePlan.success_prompt);
      setFailurePrompt(result.wakePlan.failure_prompt);
      setTimeoutPrompt(result.wakePlan.timeout_prompt);
      setModel(result.wakePlan.agent_model);
      setReasoningEffort(result.wakePlan.reasoning_effort);
      await onChanged();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "续跑提示词保存失败";
      setError(message);
      if (/其他页面|已经触发|触发或取消/.test(message)) {
        try {
          const latest = await api.activeWake(conversation.id);
          applyPlan(latest.wakePlan);
        } catch { /* Keep the actionable save error visible. */ }
      }
    } finally {
      setBusy("");
    }
  }

  return <div className="project-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) requestClose(); }}>
    <section className="project-dialog wake-plan-details-dialog" role="dialog" aria-modal="true" aria-labelledby="wake-plan-details-title">
      <header><div><h2 id="wake-plan-details-title">已安排的任务</h2><p>“{conversation.title}”当前的持久等待与自动续跑详情。</p></div><button type="button" onClick={requestClose} disabled={Boolean(busy)} aria-label="关闭等待详情"><X size={18} /></button></header>
      <div className="project-dialog-body wake-plan-details-body">
        {loading && <div className="wake-plan-details-state"><LoaderCircle className="spin" size={18} />正在读取等待详情…</div>}
        {!loading && !plan && !error && <div className="wake-plan-details-state"><Clock size={18} />这项等待刚刚已触发或取消。</div>}
        {plan && <article className="wake-plan-details-card">
          <div className="wake-plan-details-heading"><span><Clock size={18} /></span><div><strong>{plan.label}</strong><small>{wakePlanTypeTitle(plan.mode)}</small></div></div>
          <p>{wakePlanTypeDescription(plan)}</p>
          <dl>
            <div><dt>等待条件</dt><dd>{plan.mode === "event_or_deadline" ? "外部事件完成，或到达底线时间" : "到达安排的时间"}</dd></div>
            <div><dt>{plan.mode === "event_or_deadline" ? "底线时间" : "唤醒时间"}</dt><dd><div className="wake-plan-deadline-editor"><input type="datetime-local" step="1" aria-label={plan.mode === "event_or_deadline" ? "编辑底线时间" : "编辑唤醒时间"} value={deadlineInput} disabled={Boolean(busy)} onChange={(event) => setDeadlineInput(event.target.value)} /><button type="button" className="wake-plan-inline-save" disabled={Boolean(busy) || !deadlineDirty} onClick={() => void saveDeadline()}>{busy === "reschedule" ? <LoaderCircle className="spin" size={13} /> : <Check size={13} />}保存时间</button></div><small className="wake-plan-deadline-hint">早于当前时间时，保存后立即继续。</small></dd></div>
            <div><dt>续跑位置</dt><dd>{plan.new_conversation ? "当前新对话（安排时已创建）" : "继续当前对话"}</dd></div>
            <div><dt>续跑模型</dt><dd>{editingPrompts ? <SettingMenu menuId="wake-plan-model-menu" className="model wake-plan-setting" label="模型" value={model} options={modelMenuOptions(agentOptions)} placeholder="加载中" unavailableValueLabel={agentOptions ? `${model}（当前不可用）` : undefined} title="选择续跑模型" disabled={!agentOptions || Boolean(busy)} open={openSettingMenu === "model"} onOpenIntent={() => undefined} onOpenIntentCancel={() => undefined} onOpenChange={(open) => setOpenSettingMenu(open ? "model" : openSettingMenu === "model" ? null : openSettingMenu)} onChange={changeModel} /> : plan.agent_model}</dd></div>
            <div><dt>思考深度</dt><dd>{editingPrompts ? <SettingMenu menuId="wake-plan-effort-menu" className="effort wake-plan-setting" label="思考" value={reasoningEffort} options={modelReasoningOptions(agentOptions, model)} placeholder="加载中" title="选择续跑思考深度" disabled={!agentOptions || Boolean(busy)} open={openSettingMenu === "effort"} onOpenIntent={() => undefined} onOpenIntentCancel={() => undefined} onOpenChange={(open) => setOpenSettingMenu(open ? "effort" : openSettingMenu === "effort" ? null : openSettingMenu)} onChange={(value) => setReasoningEffort(value as ReasoningEffort)} /> : plan.reasoning_effort}</dd></div>
            <div><dt>安排时间</dt><dd><time dateTime={plan.created_at}>{formatFullDateTime(plan.created_at)}</time></dd></div>
            {plan.last_heartbeat_at && <div><dt>最近心跳</dt><dd><time dateTime={plan.last_heartbeat_at}>{formatFullDateTime(plan.last_heartbeat_at)}</time></dd></div>}
          </dl>
          {plan.last_event_summary && <div className="wake-plan-last-event"><strong>最近状态</strong><span>{plan.last_event_summary}</span></div>}
          <section className="wake-plan-prompts" aria-label="续跑提示词">
            <header><div><strong>续跑提示词</strong><span>{plan.mode === "event_or_deadline" ? "按完成、失败或超时原因选择对应指令" : "到达唤醒时间后交给 Codex 的指令"}</span></div>{!editingPrompts && <button type="button" disabled={Boolean(busy)} onClick={() => { setEditingPrompts(true); setError(""); }}><Pencil size={13} />编辑</button>}</header>
            {editingPrompts ? <div className="wake-plan-prompt-editor">
              <label><span>{plan.mode === "event_or_deadline" ? "成功提示词" : "续跑提示词"}</span><textarea rows={7} maxLength={20_000} value={successPrompt} onChange={(event) => setSuccessPrompt(event.target.value)} /><small>{successPrompt.length.toLocaleString()} / 20,000</small></label>
              {plan.mode === "event_or_deadline" && <>
                <label><span>失败提示词</span><textarea rows={7} maxLength={20_000} value={failurePrompt} onChange={(event) => setFailurePrompt(event.target.value)} /><small>{failurePrompt.length.toLocaleString()} / 20,000</small></label>
                <label><span>超时提示词</span><textarea rows={7} maxLength={20_000} value={timeoutPrompt} onChange={(event) => setTimeoutPrompt(event.target.value)} /><small>{timeoutPrompt.length.toLocaleString()} / 20,000</small></label>
              </>}
              <div className="wake-plan-prompt-actions"><button type="button" disabled={Boolean(busy)} onClick={cancelPromptEdit}>取消编辑</button><button type="button" className="primary-button" disabled={Boolean(busy) || !promptDirty} onClick={() => void savePrompts()}>{busy === "save" ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}保存提示词</button></div>
            </div> : <div className="wake-plan-prompt-view">
              <div><strong>{plan.mode === "event_or_deadline" ? "成功" : "续跑"}</strong><pre>{plan.success_prompt}</pre></div>
              {plan.mode === "event_or_deadline" && <><div><strong>失败</strong><pre>{plan.failure_prompt}</pre></div><div><strong>超时</strong><pre>{plan.timeout_prompt}</pre></div></>}
            </div>}
          </section>
        </article>}
        {error && <div className="project-dialog-error">{error}</div>}
      </div>
      <footer><span />{plan ? <div className="wake-plan-details-actions"><button type="button" className="danger" disabled={Boolean(busy)} onClick={() => void run("cancel")}>{busy === "cancel" ? <LoaderCircle className="spin" size={14} /> : null}取消等待</button><button type="button" disabled={Boolean(busy)} onClick={() => void run("postpone")}>{busy === "postpone" ? <LoaderCircle className="spin" size={14} /> : null}推迟 30 分钟</button><button type="button" className="primary-button" disabled={Boolean(busy)} onClick={() => void run("trigger")}>{busy === "trigger" ? <LoaderCircle className="spin" size={14} /> : null}立即继续</button></div> : <div><button type="button" onClick={onClose}>关闭</button></div>}</footer>
    </section>
  </div>;
}

function ProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (project: Project) => void }) {
  type RuntimeAction = "refresh" | "upgrade" | "worker" | "credential";
  type RuntimeBusy = { action: RuntimeAction; executorId: string; requestId: number } | null;
  const [executors, setExecutors] = useState<Executor[]>([]);
  const [executorId, setExecutorId] = useState("");
  const [page, setPage] = useState<ProjectDirectoryPage | null>(null);
  const [pathInput, setPathInput] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(true);
  const [runtimeBusy, setRuntimeBusy] = useState<RuntimeBusy>(null);
  const [workerBootstrap, setWorkerBootstrap] = useState<RemoteWorkerBootstrap | null>(null);
  const [error, setError] = useState("");
  const nameTouchedRef = useRef(false);
  const runtimeRequestRef = useRef(0);
  const selectedExecutor = executors.find((executor) => executor.id === executorId) ?? null;
  const tenantLocal = selectedExecutor?.kind === "tenant_container";
  const selectedProjectDirectory = Boolean(page && (tenantLocal || page.parent));
  const selectedWorker = selectedExecutor?.worker ?? null;
  const workerUpdateState = selectedWorker?.update?.state ?? null;
  const workerUpdateActive = workerUpdateState === "queued" || workerUpdateState === "dispatching" || workerUpdateState === "updating";
  const workerCurrent = Boolean(selectedWorker && selectedWorker.installedVersion === selectedWorker.targetVersion && selectedWorker.installedRef === selectedWorker.targetRef);
  const selectedRuntimeBusy = runtimeBusy?.executorId === executorId ? runtimeBusy : null;

  const browse = useCallback(async (selectedExecutorId: string, directory = "", tenantRoot = false) => {
    if (!selectedExecutorId) return;
    setBusy(true); setError("");
    try {
      const result = await api.projectDirectories(selectedExecutorId, directory);
      setPage(result); setPathInput(result.directory);
      if (!nameTouchedRef.current) {
        if (tenantRoot && !result.parent) setName("");
        else {
          const parts = result.directory.replace(/\\/g, "/").split("/").filter(Boolean);
          setName(parts.at(-1)?.replace(/:$/, "") ?? "新项目");
        }
      }
    } catch (reason) { setPage(null); setError(reason instanceof Error ? reason.message : "文件夹读取失败"); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => {
    api.executors().then(({ executors: available }) => {
      setExecutors(available);
      const initial = available.find((executor) => executor.status === "online") ?? available[0];
      if (!initial) { setError("当前没有可用机器"); setBusy(false); return; }
      setExecutorId(initial.id);
      if (initial.status === "online") void browse(initial.id, "", initial.kind === "tenant_container");
      else { setError(`${initial.machineName} 当前离线`); setBusy(false); }
    }).catch((reason) => { setError(reason instanceof Error ? reason.message : "机器列表读取失败"); setBusy(false); });
  }, [browse]);
  useEffect(() => {
    const close = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [onClose]);
  useEffect(() => {
    if (!workerUpdateActive && selectedWorker?.credentialState !== "pending") return;
    const timer = window.setInterval(() => {
      void api.executors().then(({ executors: available }) => setExecutors(available)).catch(() => undefined);
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [workerUpdateActive, selectedWorker?.credentialState]);
  function chooseExecutor(nextExecutorId: string) {
    if (nextExecutorId === NEW_REMOTE_WORKER_OPTION) {
      setPage(null); setPathInput(""); setError(""); setBusy(true); setRuntimeBusy(null);
      void api.createRemoteWorkerBootstrap().then((result) => setWorkerBootstrap(result)).catch((reason) => setError(reason instanceof Error ? reason.message : "Worker 安装包生成失败")).finally(() => setBusy(false));
      return;
    }
    const executor = executors.find((item) => item.id === nextExecutorId);
    setExecutorId(nextExecutorId); setPage(null); setPathInput(""); setError(""); setRuntimeBusy(null);
    void api.executors().then(({ executors: available }) => setExecutors(available)).catch(() => undefined);
    if (!executor) return;
    if (executor.status === "offline") { setBusy(false); setError(`${executor.machineName} 当前离线，连接恢复后即可浏览目录和创建项目。`); return; }
    void browse(nextExecutorId, "", executor.kind === "tenant_container");
  }

  async function createFolder() {
    if (!page || !executorId) return;
    const folderName = window.prompt("新文件夹名称")?.trim();
    if (!folderName) return;
    setBusy(true); setError("");
    try {
      const result = await api.createProjectDirectory(executorId, page.directory, folderName);
      setPage(result); setPathInput(result.directory); setName(folderName); nameTouchedRef.current = true;
    } catch (reason) { setError(reason instanceof Error ? reason.message : "文件夹创建失败"); }
    finally { setBusy(false); }
  }

  async function refreshRuntime() {
    const actionExecutorId = executorId;
    if (!actionExecutorId || selectedRuntimeBusy) return;
    const requestId = ++runtimeRequestRef.current;
    setRuntimeBusy({ action: "refresh", executorId: actionExecutorId, requestId }); setError("");
    try {
      const { runtime } = await api.refreshExecutorRuntime(actionExecutorId);
      setExecutors((current) => current.map((executor) => executor.id === actionExecutorId ? { ...executor, runtime } : executor));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Codex 信息刷新失败"); }
    finally { setRuntimeBusy((current) => current?.requestId === requestId ? null : current); }
  }

  async function upgradeCodex() {
    const actionExecutorId = executorId;
    if (!actionExecutorId || selectedRuntimeBusy) return;
    const requestId = ++runtimeRequestRef.current;
    setRuntimeBusy({ action: "upgrade", executorId: actionExecutorId, requestId }); setError("");
    try {
      const result = await api.upgradeExecutorCodex(actionExecutorId);
      setExecutors((current) => current.map((executor) => executor.id === actionExecutorId ? { ...executor, runtime: result.runtime } : executor));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Codex 升级失败"); }
    finally { setRuntimeBusy((current) => current?.requestId === requestId ? null : current); }
  }

  async function upgradeWorker() {
    const actionExecutorId = executorId;
    if (!actionExecutorId || selectedRuntimeBusy) return;
    const requestId = ++runtimeRequestRef.current;
    setRuntimeBusy({ action: "worker", executorId: actionExecutorId, requestId }); setError("");
    try {
      const result = await api.upgradeRemoteWorker(actionExecutorId);
      setExecutors((current) => current.map((executor) => executor.id === actionExecutorId ? result.executor : executor));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Worker 升级请求失败"); }
    finally { setRuntimeBusy((current) => current?.requestId === requestId ? null : current); }
  }

  async function updateWorkerCredential(action: "rotate" | "revoke") {
    const actionExecutorId = executorId;
    if (!actionExecutorId || selectedRuntimeBusy) return;
    if (action === "revoke" && !window.confirm("吊销这台设备的连接凭据？设备将离线，重新接入需要管理员配置恢复凭据。其他设备不受影响。")) return;
    const requestId = ++runtimeRequestRef.current;
    setRuntimeBusy({ action: "credential", executorId: actionExecutorId, requestId }); setError("");
    try {
      const result = await api.updateWorkerCredential(actionExecutorId, action);
      setExecutors((current) => current.map((executor) => executor.id === actionExecutorId ? result.executor : executor));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "设备凭据更新失败"); }
    finally { setRuntimeBusy((current) => current?.requestId === requestId ? null : current); }
  }

  async function createProject() {
    if (!page || !name.trim() || !executorId || busy) return;
    setBusy(true); setError("");
    try {
      let directory = page.directory;
      if (tenantLocal && !page.parent) {
        const existing = page.directories.find((candidate) => candidate.name === name.trim());
        directory = existing?.path ?? (await api.createProjectDirectory(executorId, page.directory, name.trim())).directory;
      }
      onCreated((await api.createProject(name.trim(), directory, executorId)).project);
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "项目创建失败"); setBusy(false); }
  }

  if (workerBootstrap) return <div className="project-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="project-dialog worker-onboarding-dialog" role="dialog" aria-modal="true" aria-labelledby="worker-onboarding-title">
      <header><div><h2 id="worker-onboarding-title">新建远程 Worker</h2><p>下载对应系统的安装器，把这台电脑接入 {instance.productName}。</p></div><button type="button" onClick={onClose} aria-label="关闭 Worker 安装向导"><X size={18} /></button></header>
      <div className="project-dialog-body worker-onboarding-body">
        <div className="worker-onboarding-intro"><Monitor size={22} /><div><strong>安装后会自动完成连接配置</strong><span>安装器会准备 Node.js、安装或更新 Codex，并设置登录后自动启动。运行时只需输入这台电脑的显示名称。</span></div></div>
        <div className="worker-download-list">
          {workerBootstrap.platforms.map((platform) => <a key={platform.platform} className="worker-download-card" href={platform.url} download>
            <Download size={19} /><span><strong>下载 {platform.label} 安装器</strong><small>{platform.label === "Windows" ? "下载后右键选择“使用 PowerShell 运行”" : "下载后在终端运行 bash 安装器"}</small></span>
          </a>)}
        </div>
        <ol className="worker-onboarding-steps"><li>下载与你电脑匹配的安装器</li><li>运行安装器并输入机器名称</li><li>等待 Codex 和 Worker 配置完成，回到这里刷新节点</li></ol>
        {workerBootstrap.version && <small className="worker-onboarding-version">Worker 目标版本 {workerBootstrap.version}</small>}
        <div className="worker-onboarding-note">安装链接约 30 分钟有效，只能使用一次；不要转发给其他人。Worker 只发起到 {instance.productName} 的出站连接，不开放本机端口。</div>
      </div>
      <footer><button type="button" onClick={() => setWorkerBootstrap(null)}>返回机器选择</button><div><button type="button" onClick={onClose}>关闭</button></div></footer>
    </section>
  </div>;

  return <div className="project-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="project-dialog" role="dialog" aria-modal="true" aria-labelledby="project-dialog-title">
      <header><div><h2 id="project-dialog-title">创建项目</h2>{selectedExecutor && <p>{tenantLocal ? "输入项目名称即可创建。" : "选择执行机器和该机器上的文件夹。项目任务会由所选机器上的本地任务引擎执行。"}</p>}</div><button type="button" onClick={onClose} aria-label="关闭创建项目"><X size={18} /></button></header>
      <div className="project-dialog-body">
        {!tenantLocal && <label className="executor-field">执行机器
          <select value={executorId} disabled={busy && executors.length === 0} onChange={(event) => chooseExecutor(event.target.value)}>
            {executors.map((executor) => <option key={executor.id} value={executor.id}>{executor.machineName} · {executor.status === "online" ? "在线" : "离线"}</option>)}
            <option value={NEW_REMOTE_WORKER_OPTION}>＋新建远程 Worker</option>
          </select>
        </label>}
        {selectedExecutor && !tenantLocal && <div className="executor-runtime-card">
          <div><strong>当前版本 {selectedExecutor.runtime?.installedVersion ?? "待检测"}</strong><small>{selectedExecutor.runtime?.latestVersion ? `最新版本 ${selectedExecutor.runtime.latestVersion}` : "最新版本待检测"}</small></div>
          <div>
            <button type="button" disabled={selectedExecutor.status !== "online" || Boolean(selectedRuntimeBusy) || selectedExecutor.runtime?.updateState === "updating"} onClick={() => void refreshRuntime()}>{selectedRuntimeBusy?.action === "refresh" ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}检查更新</button>
            <button type="button" disabled={selectedExecutor.status !== "online" || Boolean(selectedRuntimeBusy) || selectedExecutor.runtime?.updateState === "updating" || selectedExecutor.activeJobs > 0 || !selectedExecutor.runtime?.latestVersion || selectedExecutor.runtime.installedVersion === selectedExecutor.runtime.latestVersion} onClick={() => void upgradeCodex()}>{selectedRuntimeBusy?.action === "upgrade" ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />}升级 Codex</button>
          </div>
          {selectedExecutor.runtime?.updateError && <small className="runtime-error">{selectedExecutor.runtime.updateError}</small>}
        </div>}
        {selectedExecutor?.kind === "remote_worker" && selectedWorker && <div className="executor-runtime-card">
          <div><strong>当前版本 {selectedWorker.installedVersion}</strong><small>最新版本 {selectedWorker.targetVersion} · {
            !selectedWorker.updaterCapable ? "需最后一次手动引导，之后可由服务器更新"
            : workerUpdateState === "queued" ? "升级已排队，等待节点空闲"
            : workerUpdateState === "dispatching" ? "正在下发升级请求"
            : workerUpdateState === "updating" ? "节点正在拉取、测试并准备重启"
            : workerUpdateState === "succeeded" ? "已升级至最新版本"
            : workerUpdateState === "failed" ? "上次升级失败，节点已回滚"
            : workerCurrent ? "已是最新版本" : "可升级到最新版本"
          }</small><small>{formatRemoteWorkerCapacity(selectedExecutor.capacity)} · 当前运行 {selectedExecutor.activeJobs} · 以 Worker 本机配置为准</small></div>
          <div className="worker-card-actions"><button type="button" disabled={!selectedWorker.updaterCapable || workerCurrent || workerUpdateActive || Boolean(selectedRuntimeBusy)} onClick={() => void upgradeWorker()}>{selectedRuntimeBusy?.action === "worker" || workerUpdateActive ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />}升级 Worker</button></div>
          <div><small>连接凭据：{selectedWorker.credentialState === "active" ? "每台设备独立" : selectedWorker.credentialState === "pending" ? "轮换已下发，等待设备保存确认" : selectedWorker.credentialState === "revoked" ? "已吊销或过期" : "尚未注册独立凭据"}</small></div>
          <div className="worker-card-actions">
            <button type="button" disabled={!selectedWorker.credentialRotationCapable || selectedWorker.credentialState !== "active" || Boolean(selectedRuntimeBusy)} onClick={() => void updateWorkerCredential("rotate")}>轮换连接凭据</button>
            <button type="button" disabled={!selectedWorker.credentialState || ["revoked", "unregistered"].includes(selectedWorker.credentialState) || selectedExecutor.activeJobs > 0 || Boolean(selectedRuntimeBusy)} onClick={() => void updateWorkerCredential("revoke")}>吊销设备连接</button>
          </div>
          {selectedWorker.update?.error && <small className="runtime-error">{selectedWorker.update.error}</small>}
        </div>}
        <label className="project-name-field">项目名称
          <input autoFocus value={name} maxLength={80} onChange={(event) => { nameTouchedRef.current = true; setName(event.target.value); }} placeholder="例如：网站维护" />
          {selectedExecutor && name.trim() && <small>侧栏显示为 {projectDisplayName(name.trim(), selectedExecutor.machineName, selectedExecutor.kind)}</small>}
        </label>
        {selectedExecutor && !tenantLocal && <>
          <div className="directory-toolbar">
            <button type="button" disabled={!page?.parent || busy} onClick={() => page?.parent && void browse(executorId, page.parent)} aria-label="返回上级文件夹" title="返回上级"><CornerUpLeft size={16} /></button>
            <input aria-label="机器文件夹路径" value={pathInput} placeholder="此电脑" disabled={selectedExecutor.status !== "online"} onChange={(event) => setPathInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void browse(executorId, pathInput); }} />
            <button type="button" disabled={busy || selectedExecutor.status !== "online"} onClick={() => void browse(executorId, pathInput)}>打开</button>
          </div>
          <div className="directory-list" aria-busy={busy}>
            {busy && !page ? <div className="directory-state"><LoaderCircle className="spin" size={18} />正在读取机器文件夹…</div> : page?.directories.map((directory) => <button type="button" key={directory.path} onClick={() => void browse(executorId, directory.path)}><FolderOpen size={17} /><span>{directory.name}</span></button>)}
            {!busy && page?.directories.length === 0 && <div className="directory-state">此文件夹没有子文件夹</div>}
            {!busy && !page && !error && <div className="directory-state">请选择在线机器</div>}
          </div>
        </>}
        {error && <div className="project-dialog-error">{error}</div>}
      </div>
      <footer>{selectedExecutor && !tenantLocal ? <button type="button" className="create-folder-button" disabled={!page || busy || selectedExecutor.status !== "online"} onClick={() => void createFolder()}><FolderOpen size={15} />新建文件夹</button> : <span />}<div><button type="button" onClick={onClose}>取消</button><button type="button" className="primary-button" disabled={!selectedProjectDirectory || !name.trim() || busy || selectedExecutor?.status !== "online"} onClick={() => void createProject()}>{busy ? <LoaderCircle className="spin" size={16} /> : "创建项目"}</button></div></footer>
    </section>
  </div>;
}

function Welcome({ onSuggestion }: { onSuggestion: (value: string) => void }) {
  const suggestions = [
    [<FileText key="a" />, "处理文档", "整理、改写或生成 Word/PDF"],
    [<FolderOpen key="b" />, "制作演示", "分析资料并制作一份 PPT"],
    [<FileImage key="c" />, "分析图片", "识别截图并给出处理结果"],
    [<Bot key="d" />, "执行临时任务", "在独立工作区完成复杂操作"],
  ];
  return <section className="welcome"><div className="welcome-logo"><BrandIcon size={27} /></div><h1>今天想完成什么？</h1><p>文字、图片和文件都会交给本机 Agent 处理</p><div className="suggestions">
    {suggestions.map(([icon, title, description]) => <button key={String(title)} onClick={() => onSuggestion(`${title}：`)}>{icon}<strong>{title}</strong><span>{description}</span></button>)}
  </div></section>;
}

type AskAgentSelection = { text: string; left: number; top: number; below: boolean };

type AssistantFileLinkContextValue = {
  files: WorkFile[];
  messageId: string;
  remoteFileFetchEnabled: boolean;
  onFetchRemoteFile: (messageId: string, sourcePath: string) => Promise<WorkFile>;
};

const AssistantFileLinkContext = createContext<AssistantFileLinkContextValue | null>(null);

// A stable component type preserves native selection even when the toolbar or
// live conversation data re-renders the message. Defining `a` inside the render
// function would replace its entire subtree, including unavailable-file spans.
function AssistantFileLink({ href, children }: { href?: string; children?: ReactNode }) {
  const context = useContext(AssistantFileLinkContext)!;
  const { files, messageId, remoteFileFetchEnabled, onFetchRemoteFile } = context;
  const resolved = resolveMessageFileLink(href, files, remoteFileFetchEnabled);
  if (resolved.kind === "preview") return <a href={resolved.href} target={resolved.kind === "preview" && resolved.web ? "_blank" : undefined} rel={resolved.kind === "preview" && resolved.web ? "noreferrer" : undefined} onClick={resolved.kind === "preview" && resolved.web ? undefined : handleReaderLinkClick}>{children}</a>;
  if (resolved.kind === "raw") return <a href={resolved.href} target="_blank" rel="noreferrer">{children}</a>;
  if (resolved.kind === "download") return <a href={resolved.href} download>{children}</a>;
  if (resolved.kind === "unavailable" && remoteFileFetchEnabled && resolved.path) return <RemoteFileInlineLink sourcePath={resolved.path} onFetch={() => onFetchRemoteFile(messageId, resolved.path!)}>{children}</RemoteFileInlineLink>;
  if (resolved.kind === "unavailable") return <span className="unavailable-file-link" title="该本机文件未登记为此消息的附件">{children}（不可下载）</span>;
  return <a href={resolved.href} target="_blank" rel="noreferrer">{children}</a>;
}

const assistantMarkdownComponents = { a: AssistantStatusLink };
function AssistantStatusLink(props: React.ComponentProps<typeof AssistantFileLink>) {
  return <ReplyStatusLink {...props} fallback={AssistantFileLink} />;
}

function AssistantMarkdown({ content, files, citationFiles, messageId, remoteFileFetchEnabled, onFetchRemoteFile }: AssistantFileLinkContextValue & {
  content: string;
  citationFiles: WorkFile[];
}) {
  const sanitized = useMemo(() => sanitizeAgentMarkdown(content, citationFiles), [citationFiles, content]);
  const math = useAsyncMarkdownMath(sanitized);
  const linkContext = useMemo(() => ({ files, messageId, remoteFileFetchEnabled, onFetchRemoteFile }), [files, messageId, remoteFileFetchEnabled, onFetchRemoteFile]);
  return <AssistantFileLinkContext.Provider value={linkContext}><div className="markdown" data-agent-selectable="true" aria-busy={math.loading || undefined}><ReactMarkdown
    remarkPlugins={math.plugins ? [remarkGfm, math.plugins.remarkMath] : [remarkGfm]}
    rehypePlugins={math.plugins ? [[math.plugins.rehypeKatex, { throwOnError: false, strict: "ignore", trust: false }]] : []}
    urlTransform={(url) => isLocalMarkdownUrl(url) ? url : defaultUrlTransform(url)}
    components={assistantMarkdownComponents}
  >{math.content}</ReactMarkdown></div></AssistantFileLinkContext.Provider>;
}

async function copyTextToClipboard(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    if (!document.execCommand("copy")) throw new Error("copy command failed");
  } finally {
    textarea.remove();
  }
}

function AssistantCopyButton({ content, messageId }: { content: string; messageId?: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
  }, []);

  async function copyReply() {
    if (!content || copied) return;
    try {
      await copyTextToClipboard(content);
      setCopied(true);
      setFailed(false);
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
      setFailed(true);
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = window.setTimeout(() => setFailed(false), 2200);
    }
  }

  return <div className="assistant-message-actions">
    <button type="button" className="assistant-copy-button" onClick={() => void copyReply()} aria-label={failed ? "复制失败，重试" : copied ? "已复制" : "复制回复"} title={failed ? "复制失败，点击重试" : copied ? "已复制" : "复制回复"}>
      {copied ? <Check size={12} aria-hidden="true" /> : failed ? <CircleAlert size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
    </button>
    {messageId && <ParaCollectButton messageId={messageId} />}
  </div>;
}

function isErrorNoticeMessage(message: { role: string; content: string }): boolean {
  if (message.role === "assistant" && /^\[(?:失败|已中断)\]\(#pp-status-(?:failure|pending)\)/.test(message.content)) return false;
  return message.role === "system"
    || (message.role === "assistant" && /(?:本轮已经开始执行，但随后连接中断|服务重启而中断)/.test(message.content));
}

function ErrorBubble({ content }: { content: string }) {
  return <div className="error-bubble" role="alert">
    <CircleAlert size={17} aria-hidden="true" />
    <div><strong>任务未完成</strong><p data-agent-selectable="true">{content}</p></div>
  </div>;
}

function Chat({ detail, agentOptions, renderVoiceStatus, activities, activitiesLoading, sending, loadingOlderMessages, messagesRef, onMessageLayout, onMessagesScroll, onAskAgent, onFetchRemoteFile, remoteFileFetchEnabled, userInitials, chatFontSize, onCancelWake, onPostponeWake, onTriggerWake, onEditWake }: { detail: ConversationDetail; agentOptions: AgentOptions | null; renderVoiceStatus: (prompt: PendingPrompt, waiting: boolean, editOnly?: boolean) => React.ReactNode; activities: JobEvent[]; activitiesLoading: boolean; sending: boolean; loadingOlderMessages: boolean; messagesRef: React.RefObject<HTMLDivElement | null>; onMessageLayout: () => void; onMessagesScroll: (event: React.UIEvent<HTMLDivElement>) => void; onAskAgent: (selectedText: string) => void; onFetchRemoteFile: (messageId: string, sourcePath: string) => Promise<WorkFile>; remoteFileFetchEnabled: boolean; userInitials: string; chatFontSize: number; onCancelWake: (plan: WakePlan) => Promise<void>; onPostponeWake: (plan: WakePlan) => Promise<void>; onTriggerWake: (plan: WakePlan) => Promise<void>; onEditWake: () => void }) {
  const slots = detail.pendingPrompts.filter(prompt => prompt.voiceSubmission?.slot_at)
    .sort((a,b) => a.voiceSubmission!.slot_at!.localeCompare(b.voiceSubmission!.slot_at!) || a.id.localeCompare(b.id));
  const messages = slots.length ? [...detail.messages, ...slots.filter(prompt => !detail.messages.some(message => message.id === prompt.id))
    .map(prompt => ({ id: prompt.id, role: "user" as const, content: prompt.content, quote_excerpt: prompt.quote_excerpt,
      files: prompt.files, attachment_references: [], created_at: prompt.voiceSubmission!.slot_at! }))]
    .sort((a,b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)) : detail.messages;
  const citationFiles = detail.messages.flatMap((message) => message.files);
  const latestJobError = detail.latestJob && ["failed", "interrupted"].includes(detail.latestJob.status)
    ? detail.latestJob.error?.trim() ?? ""
    : "";
  const hasPersistedErrorNotice = Boolean(latestJobError && detail.messages.some((message) => {
    if (!isErrorNoticeMessage(message) && !(message.role === "assistant" && ["failure", "pending"].includes(parseReplyStatus(message.content) ?? ""))) return false;
    return message.content === latestJobError
      || message.content.includes(latestJobError)
      || latestJobError.includes(message.content);
  }));
  const workflow = detail.workflow && (detail.workflowCapacity ?? -1) > 0 && !["completed", "aborted"].includes(detail.workflow.state)
    ? detail.workflow : undefined;
  const chatRef = useRef<HTMLElement>(null);
  const [askSelection, setAskSelection] = useState<AskAgentSelection | null>(null);
  useEffect(() => {
    const messages = messagesRef.current;
    if (messages) return observeMessageLayout(messages, onMessageLayout);
  }, [detail.conversation.id, messagesRef, onMessageLayout]);

  useEffect(() => {
    let frame = 0;
    const clear = () => setAskSelection(null);
    const selectableParent = (node: Node | null) => {
      const element = node instanceof Element ? node : node?.parentElement;
      return element?.closest<HTMLElement>("[data-agent-selectable]") ?? null;
    };
    const update = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) return clear();
        const text = normalizeAskAgentSelection(selection.toString());
        if (!text) return clear();
        const range = selection.getRangeAt(0);
        const start = selectableParent(range.startContainer);
        const end = selectableParent(range.endContainer);
        if (!start || start !== end || !chatRef.current?.contains(start)) return clear();
        const messages = messagesRef.current;
        if (!messages) return clear();
        const messagesRect = messages.getBoundingClientRect();
        const viewport = {
          left: Math.max(0, messagesRect.left),
          top: Math.max(0, messagesRect.top, chatRef.current?.closest(".workspace")?.querySelector(".workspace-context-header")?.getBoundingClientRect().bottom ?? 0),
          right: Math.min(window.innerWidth, messagesRect.right),
          bottom: Math.min(window.innerHeight, messagesRect.bottom),
        };
        const rect = visibleSelectionBounds(Array.from(range.getClientRects()), viewport);
        if (!rect) return clear();
        const horizontalInset = Math.min(56, (viewport.right - viewport.left) / 2);
        const left = Math.min(viewport.right - horizontalInset, Math.max(viewport.left + horizontalInset, rect.left + (rect.right - rect.left) / 2));
        const below = viewport.bottom - rect.bottom >= 54;
        const top = below
          ? Math.min(rect.bottom + 8, viewport.bottom - 44)
          : Math.max(rect.top - 8, viewport.top + 44);
        setAskSelection({ text, left, top, below });
      });
    };
    document.addEventListener("selectionchange", update);
    window.addEventListener("resize", update);
    const messages = messagesRef.current;
    messages?.addEventListener("scroll", update, { passive: true });
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("resize", update);
      messages?.removeEventListener("scroll", update);
    };
  }, [detail.conversation.id, messagesRef]);

  function useSelectedText() {
    if (!askSelection) return;
    onAskAgent(askSelection.text);
    setAskSelection(null);
  }

  return <section ref={chatRef} className="chat"><ConversationMessageList
      messages={messages}
      variant="main"
      containerRef={messagesRef}
      className="messages"
      onScroll={onMessagesScroll}
      style={{ "--chat-font-size": `${chatFontSize}px` } as CSSProperties}
      beforeMessages={detail.messagePage.hasMore ? <div className="history-loader" aria-live="polite">{loadingOlderMessages ? <><LoaderCircle className="spin" size={14} /><span>正在加载更早消息…</span></> : <span>向上滚动加载更早消息</span>}</div> : null}
      messageProps={(message) => {
        const slot = message.voice_delivery ? undefined : slots.find(prompt => prompt.id === message.id);
        const voice = slot?.voiceSubmission;
        const failed = voice?.state === "failed" || voice?.steer_state === "failed";
        const transcribing = !failed && (voice?.state === "queued" || voice?.state === "processing");
        const waiting = Boolean(slot?.voiceSubmission?.steer_state && slots.some(prompt =>
          prompt.voiceSubmission?.slot_at && !prompt.steer_expired && prompt.voiceSubmission.state !== "cancelled"
          && prompt.voiceSubmission.slot_at < slot.voiceSubmission!.slot_at!));
        const errorNotice = isErrorNoticeMessage(message);
        const scheduledMessage = message.role === "user" && Boolean(message.is_scheduled);
        const remoteFiles = message.role === "assistant" && remoteFileFetchEnabled && !message.resultDelivery
          ? remoteMessageFileReferences(message.content, message.files, true)
          : [];
        return {
          className: errorNotice ? "error" : slot ? "voice-message voice-slot" : message.voice_delivery ? "voice-message" : undefined,
          avatarClassName: scheduledMessage ? "scheduled" : undefined,
          avatar: errorNotice ? <CircleAlert size={16} /> : scheduledMessage ? <Clock size={15} /> : message.role === "assistant" ? <BrandIcon size={15} /> : userInitials,
          name: errorNotice ? "任务错误" : scheduledMessage ? "定时任务" : message.role === "assistant" ? instance.productName : "你",
          nameDetail: message.role === "assistant" && !errorNotice ? <ExecutionLabel execution={message} options={agentOptions} /> : null,
          timeLabel: formatMessageDateTime(message.created_at),
          timeTitle: formatFullDateTime(message.created_at),
          hideQuote: errorNotice,
          renderEmptyUser: transcribing,
          statusLabel: slot && !failed ? (transcribing
            ? (voice?.steer_action === "steer" ? "等待引导" : renderVoiceStatus(slot, waiting, true))
            : detail.voiceWait && !voice?.steer_action ? `已转录，${detail.voiceWait}`
            : renderVoiceStatus(slot, waiting)) : message.voice_delivery === "steer" ? "已引导"
              : message.voice_delivery ? voiceDeliveryLabel(detail.voiceDelivery?.[message.id]) : undefined,
          beforeContent: slot && failed ? renderVoiceStatus(slot, waiting) : message.voice_playback === "unconfirmed" ? <small className="live-label">语音转写（部分内容可能未播出）</small> : !errorNotice && message.role !== "assistant" && message.attachment_references.length > 0 ? <div className="message-reference" title={message.attachment_references.join("、")}><Paperclip size={14} /><span><strong>引用</strong>{message.attachment_references.join("、")}</span></div> : null,
          renderAssistant: () => errorNotice ? <ErrorBubble content={message.content} /> : <>{message.resultDelivery && <RemoteResult delivery={message.resultDelivery} />}<AssistantMarkdown content={message.content} files={message.files} citationFiles={citationFiles} messageId={message.id} remoteFileFetchEnabled={remoteFileFetchEnabled && !message.resultDelivery} onFetchRemoteFile={onFetchRemoteFile} />{message.content && <AssistantCopyButton content={message.content} messageId={message.id} />}</>,
          renderUser: () => errorNotice ? <ErrorBubble content={message.content} /> : <>
            <p data-agent-selectable={message.content ? "true" : undefined}>{transcribing && <VoiceTranscriptionStatus retry={voice?.retry} clipProgress={voice?.clipProgress} />}{message.content}</p>
            <ParaCollectButton messageId={message.id} />
          </>,
          afterContent: !errorNotice && (message.files.length > 0 || remoteFiles.length > 0) ? <div className="file-grid">
            {message.files.map((file) => <FileCard key={file.id} file={file} />)}
            {remoteFiles.map((file) => <RemoteFileCard key={file.sourcePath} sourcePath={file.sourcePath} onFetch={() => onFetchRemoteFile(message.id, file.sourcePath)} />)}
          </div> : null,
        };
      }}
      afterMessages={<>
        {latestJobError && !hasPersistedErrorNotice && <article className="message system error" data-message-id={`job-error-${detail.latestJob?.id}`}>
          <div className="message-avatar"><CircleAlert size={16} /></div>
          <div className="message-body"><div className="message-meta"><span className="message-name">任务错误</span>{detail.latestJob?.updated_at && <time dateTime={detail.latestJob.updated_at} title={formatFullDateTime(detail.latestJob.updated_at)}>{formatMessageDateTime(detail.latestJob.updated_at)}</time>}</div><ErrorBubble content={latestJobError} /></div>
        </article>}
        {(sending || workflow) && <article className="message assistant running"><div className="message-avatar"><BrandIcon size={15} /></div><div className="message-body"><div className="message-meta"><span className="message-name">{instance.productName}<ExecutionLabel execution={detail.activeJob} options={agentOptions} /></span><span className="live-label">{sending ? "实时进度" : "任务状态"}</span></div><ProcessPanel key={`${detail.conversation.id}:${detail.remoteTurnId ?? "job"}`} activities={activities} loading={activitiesLoading} jobId={detail.activeJob?.status === "running" ? detail.activeJob.id : undefined} messages={detail.messages} runningModel={detail.activeJob?.agent_model} workflow={workflow} activeAttempt={sending} /></div></article>}
        {detail.wakePlan && <WakePlanCard plan={detail.wakePlan} onCancel={onCancelWake} onPostpone={onPostponeWake} onTrigger={onTriggerWake} onEdit={onEditWake} />}
        <div />
      </>}
    />{askSelection && <button type="button" className={`ask-agent-selection ${askSelection.below ? "below" : "above"}`} style={{ left: askSelection.left, top: askSelection.top }} onPointerDown={(event) => { event.preventDefault(); useSelectedText(); }} onClick={(event) => { if (event.detail === 0) useSelectedText(); }} title="询问 Agent" aria-label="询问 Agent"><Bot size={14} /></button>}
  </section>;
}

function WakePlanCard({ plan, onCancel, onPostpone, onTrigger, onEdit }: { plan: WakePlan; onCancel: (plan: WakePlan) => Promise<void>; onPostpone: (plan: WakePlan) => Promise<void>; onTrigger: (plan: WakePlan) => Promise<void>; onEdit: () => void }) {
  const [busy, setBusy] = useState<"cancel" | "postpone" | "trigger" | "">("");
  const eventMode = plan.mode === "event_or_deadline";
  const run = async (kind: "cancel" | "postpone" | "trigger", action: (plan: WakePlan) => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    try { await action(plan); } finally { setBusy(""); }
  };
  return <article className="wake-plan-card" role="status">
    <div className="wake-plan-icon"><Clock size={18} /></div>
    <div className="wake-plan-copy"><strong>{plan.label}</strong><span>{eventMode ? "等待外部事件；若未收到，截止时自动检查" : "等待时间到达后自动继续"}</span><time dateTime={plan.deadline_at}>最晚 {formatFullDateTime(plan.deadline_at)}</time>{eventMode && plan.last_heartbeat_at && <small>最近心跳：{formatFullDateTime(plan.last_heartbeat_at)}</small>}{plan.last_event_summary && <small>{plan.last_event_summary}</small>}</div>
    <div className="wake-plan-actions"><button type="button" disabled={Boolean(busy)} onClick={onEdit}><Pencil size={13} />编辑</button><button type="button" disabled={Boolean(busy)} onClick={() => void run("postpone", onPostpone)}>{busy === "postpone" ? <LoaderCircle className="spin" size={13} /> : null}推迟 30 分钟</button><button type="button" disabled={Boolean(busy)} onClick={() => void run("trigger", onTrigger)}>立即继续</button><button type="button" className="danger" disabled={Boolean(busy)} onClick={() => void run("cancel", onCancel)}>取消等待</button></div>
  </article>;
}

function ProcessPanel({ activities, loading, runningModel, workflow, activeAttempt, jobId, messages }: { jobId?: string; messages: ConversationDetail["messages"]; activities: JobEvent[]; loading: boolean; runningModel?: string; workflow?: ConversationDetail["workflow"]; activeAttempt: boolean }) {
  if (loading && activeAttempt && !workflow) return <div className="activity-card activity-loading" role="status" aria-live="polite" aria-busy="true">
    <div className="activity-title"><LoaderCircle className="spin" size={17} /><strong>正在加载运行记录</strong><span>正在恢复完整上下文，加载完成后显示实时进度</span></div>
  </div>;
  const { latestStatus, queueStatus, queued, retrying, starting } = resolveProcessStatus(activities);
  const plan = activities.findLast((activity) => activity.kind === "todo" && Boolean(activity.items?.length));
  const journal = buildProcessJournal(activities);
  const subagents = buildSubagentActivity(activities);
  const completedPlanItems = plan?.items?.filter((item) => item.completed).length ?? 0;
  const waitingForWorkflow = workflow?.state === "queued";
  const idleWorkflow = Boolean(workflow && !activeAttempt);
  const compact = idleWorkflow || ((queued || waitingForWorkflow) && !journal.length && !plan?.items?.length && !subagents.agents.length);
  const exitUnverified = workflow?.recovery?.phase === "exit_unverified";
  const pendingAcceptance = !activeAttempt && workflow?.recovery?.phase === "pending_acceptance";
  const validation = workflow?.recovery?.validation;
  const validationTitle = validation && (waitingForWorkflow || activeAttempt)
    ? waitingForWorkflow ? validation.ready ? "验证已就绪，等待名额" : workflow?.phase
      : validation.ready ? "正在验证" : "等待执行退出" : undefined;
  const workflowTitle = validationTitle ?? (exitUnverified ? "等待核验退出" : pendingAcceptance ? "发布待验收" : waitingForWorkflow ? "正在排队" : workflow?.state === "closing" ? "正在收尾" : workflow?.state === "blocked" ? "等待处理" : idleWorkflow ? "等待续跑或验收" : undefined);
  const workflowHint = validationTitle ? validation?.checkpoint : exitUnverified ? (workflow?.reason || "先核验旧执行退出，再恢复原任务；名额继续保留") : pendingAcceptance ? "发布已登记，仍需真实验收和收尾" : waitingForWorkflow ? (workflow?.waitingFor || (queueStatus?.label?.includes("完整修改任务") ? "前项验收收尾后自动开始" : queueStatus?.label || "排队中，获准后自动开始")) : workflow?.state === "closing" ? "正在核对本轮执行和待处理的补充" : workflow?.state === "blocked" ? (workflow.reason || workflow.phase || "本任务尚未收尾，补充内容会保留") : idleWorkflow ? "等待本任务继续处理" : workflow && workflow.phase !== "执行中" ? workflow.phase : undefined;

  return <div className={`activity-card${compact ? " activity-compact" : ""}`} role="status" aria-live="polite">
    <div className="activity-title">{waitingForWorkflow || idleWorkflow ? <Clock size={17} /> : <LoaderCircle className="spin" size={17} />}<strong>{workflowTitle ?? (queued ? "正在排队" : retrying ? "正在自动重试" : "正在处理")}</strong><span title={workflow?.waitingFor || workflow?.reason || undefined}>{workflowHint ?? (queued ? (queueStatus?.label || (queueStatus?.jobsAhead ? `前面还有 ${queueStatus.jobsAhead} 个任务，完成后自动开始` : "即将自动开始")) : retrying ? latestStatus?.label : starting ? "正在准备执行" : (runningModel?.startsWith("claude:") ? "可引导或排队；引导在当前工具完成后处理" : runningModel?.startsWith("antigravity:") ? "阶段说明和具体操作会在下方实时更新" : runningModel ? "完成前持续保留，可随时引导" : "完成前持续保留，补充消息可加入队列"))}</span></div>
    {workflow?.waitDetails && <details className="workflow-wait-details"><summary>查看等待原因与恢复入口</summary>
      <p>负责继续：{workflow.waitDetails.continuation?.owner_label || workflow.waitDetails.title}（{workflow.waitDetails.external ? "外部原任务" : "原会话任务"}）</p>
      <p>最近进展：{workflow.waitDetails.reason || workflow.waitDetails.phase} · <time>{formatFullDateTime(workflow.waitDetails.updatedAt)}</time></p>
      <p>{workflow.waitDetails.continuation?.detail || (workflow.waitDetails.external ? "由原所有者继续。尚未绑定自动接续，请在原来源会话核验并登记原任务的持久等待；名额继续保留。" : "前序完整验收且执行退出后，本项自动继续。")}</p>
      {workflow.waitDetails.continuation && <><p>接续状态：{({pending:"等待调度器发送接续通知",retry:"通知失败，自动重试中",delivered:"已送达原会话",recovery:"需要核验原等待"} as Record<string,string>)[workflow.waitDetails.continuation.state]} · {formatFullDateTime(workflow.waitDetails.continuation.updated_at)}</p><a href={workflow.waitDetails.continuation.conversation_url} target="_blank" rel="noopener noreferrer">打开原会话核验与恢复</a></>}
    </details>}
    {!idleWorkflow && plan?.items && <div className="process-plan"><div className="process-section-title"><strong>执行计划</strong><span>{completedPlanItems}/{plan.items.length}</span></div><ul>
      {plan.items.map((item, index) => <li className={item.completed ? "completed" : index === completedPlanItems ? "current" : ""} key={`${item.text}-${index}`}><span>{item.completed ? <Check size={12} /> : index === completedPlanItems ? <LoaderCircle className="spin" size={12} /> : index + 1}</span><p>{item.text}</p></li>)}
    </ul></div>}
    {!idleWorkflow && subagents.agents.length > 0 && <SubagentPanel summary={subagents} />}
    {!compact && <><div className="process-section-title"><strong>工作记录</strong><span>{journal.length ? `${journal.length} 条 · 阶段反馈保留上限 5 条` : "实时更新"}</span></div>
    <div className="process-journal">{journal.length ? journal.map((activity, index) => isNarrativeActivity(activity)
      ? <ProcessJournalNote activity={activity} jobId={activeAttempt ? jobId : undefined} messages={messages} key={activity.seq ?? `${activity.kind}-${index}`} />
      : <div className="activity-line" key={activity.seq ?? `${activity.label}-${index}`}>
          {activity.kind === "error" ? <CircleAlert size={14} /> : activity.kind === "retry" ? <Clock size={14} /> : activity.label?.startsWith("正在") ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}
          <div><span>{activity.label}</span>{activity.created_at && <time dateTime={activity.created_at}>{formatActivityTime(activity.created_at)}</time>}
            {activity.kind === "file" && activity.files?.length ? <small>{activity.files.map((file) => file.split(/[\\/]/).at(-1)).join("、")}</small> : null}
            {["search", "tool", "error", "retry"].includes(activity.kind ?? "") && activity.detail ? <small>{activity.detail}</small> : null}
            {activity.kind === "command" && activity.detail ? <details className="technical-detail"><summary>{activity.actionCount && activity.actionCount > 1 ? `查看 ${activity.actionCount} 个技术步骤` : "查看技术细节"}</summary><code>{activity.groupedDetails?.join("\n\n") || activity.detail}</code></details> : null}
          </div>
        </div>) : <p className="process-journal-empty">{idleWorkflow ? "等待本项继续。" : starting ? "正在准备执行…" : "正在建立执行方向…"}</p>}</div></>}
  </div>;
}

function SubagentPanel({ summary }: { summary: SubagentActivitySummary }) {
  const counts = [
    `${summary.agents.length} 个`,
    summary.active.length ? `${summary.active.length} 运行` : "",
    summary.completedCount ? `${summary.completedCount} 完成` : "",
    summary.failedCount ? `${summary.failedCount} 异常` : "",
  ].filter(Boolean).join(" · ");
  return <details className="subagent-panel">
    <summary><span className="subagent-summary-icon"><Bot size={13} /></span><strong>协作 Agent</strong><span>{counts}</span><ChevronDown size={13} /></summary>
    <div className="subagent-groups">
      {summary.active.length > 0 && <SubagentGroup label="Active" agents={summary.active} />}
      {summary.done.length > 0 && <SubagentGroup label="Done" agents={summary.done} />}
    </div>
  </details>;
}

function SubagentGroup({ label, agents }: { label: "Active" | "Done"; agents: SubagentView[] }) {
  return <section className="subagent-group"><header><strong>{label}</strong><span>{agents.length}</span></header><ul>
    {agents.map((agent) => <li className={`subagent-row ${agent.status}`} key={agent.id}>
      <span className="subagent-state-icon">{agent.status === "pending" || agent.status === "running"
        ? <LoaderCircle className="spin" size={13} />
        : agent.status === "completed" ? <Check size={13} /> : <X size={13} />}</span>
      <div><div className="subagent-row-title"><strong title={agent.path || agent.id}>{agent.name}</strong><span>{subagentStatusLabel(agent.status)}</span>{agent.updatedAt && <time dateTime={agent.updatedAt}>{formatActivityTime(agent.updatedAt)}</time>}</div>
        {agent.summary && <p>{agent.summary}</p>}
      </div>
    </li>)}
  </ul></section>;
}

function ProcessJournalNote({ activity, jobId, messages }: { activity: JobEvent; jobId?: string; messages: ConversationDetail["messages"] }) {
  const math = useAsyncMarkdownMath(activity.detail ?? "");
  return <section className="process-journal-note">
    <header><Bot size={14} /><strong>{activity.kind === "reasoning" ? "重要思路" : "阶段反馈"}</strong>{activity.created_at && <time dateTime={activity.created_at}>{formatActivityTime(activity.created_at)}</time>}</header>
    <div className="process-note-content" aria-busy={math.loading || undefined}><ProcessChoices key={`${jobId ?? "inactive"}:${activity.seq}`} activity={activity} jobId={jobId} messages={messages} markdown={content => <ReactMarkdown
      remarkPlugins={math.plugins ? [remarkGfm, math.plugins.remarkMath] : [remarkGfm]}
      rehypePlugins={math.plugins ? [[math.plugins.rehypeKatex, { throwOnError: false, strict: "ignore", trust: false }]] : []}
    >{content === activity.detail ? math.content : content}</ReactMarkdown>} /></div>
  </section>;
}

function formatWakeMenuTime(value: string | null): string {
  if (!value) return "时间读取中";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未知";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(date);
}

function wakePlanTypeTitle(mode: WakePlan["mode"]): string {
  return mode === "event_or_deadline" ? "等待事件或底线时间" : "仅等待时间";
}

function wakePlanTypeDescription(plan: WakePlan): string {
  return plan.mode === "event_or_deadline"
    ? `外部事件先完成时会立即续跑；如果一直没有收到事件，最晚在 ${formatFullDateTime(plan.deadline_at)} 自动唤醒 Codex 检查。`
    : `不等待外部事件；到 ${formatFullDateTime(plan.deadline_at)} 后自动把续跑指令放回本会话队列。`;
}

function wakeMenuDescription(conversation: Conversation): string {
  const deadline = formatWakeMenuTime(conversation.next_wake_at);
  if (conversation.active_wake_mode === "event_or_deadline") return `等待事件，最晚 ${deadline}`;
  if (conversation.active_wake_mode === "time") return `仅等待时间 · ${deadline}`;
  return `等待详情 · ${deadline}`;
}

function formatActivityTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(date);
}

function triggerFileDownload(file: WorkFile) {
  const link = document.createElement("a");
  link.href = fileUrl(file, true);
  link.download = file.original_name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}

function openFetchedFile(file: WorkFile, newTab: Window | null = null) {
  const reader = fileReaderKind(file);
  const target = reader === "html" || reader === "pdf" || reader === "epub"
    ? filePreviewUrl(file)
    : reader === "markdown" || isBrowserPreviewable(file) ? fileUrl(file) : "";
  if (target) {
    if (newTab) newTab.location.replace(target);
    else if(!openCallPreview(target)) window.location.assign(target);
  } else {
    newTab?.close();
    triggerFileDownload(file);
  }
}

async function fetchAndOpenFile(onFetch: () => Promise<WorkFile>, inNewTab: boolean) {
  // Reserve the tab during the click, before the remote transfer can consume
  // the browser's user-activation window. Never leave a blank tab on failure.
  const newTab = inNewTab ? window.open("about:blank", "_blank") : null;
  if (inNewTab && !newTab) throw new Error("新标签页被浏览器拦截，请允许弹出窗口后重试。");
  if (newTab) newTab.opener = null;
  try { openFetchedFile(await onFetch(), newTab); }
  catch (reason) { newTab?.close(); throw reason; }
}

function RemoteFileInlineLink({ sourcePath, onFetch, children }: { sourcePath: string; onFetch: () => Promise<WorkFile>; children: ReactNode }) {
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState("");
  async function fetchFile(inNewTab: boolean) {
    if (loading) return;
    setLoading(true);
    setFailure("");
    try { await fetchAndOpenFile(onFetch, inNewTab); }
    catch (reason) { setFailure(reason instanceof Error ? reason.message : "文件获取失败"); }
    finally { setLoading(false); }
  }
  return <button type="button" className={`remote-inline-file-link ${failure ? "failed" : ""}`} disabled={loading} title={failure || sourcePath} onClick={(event) => void fetchFile(event.altKey)}>{children}</button>;
}

function RemoteFileCard({ sourcePath, onFetch }: { sourcePath: string; onFetch: () => Promise<WorkFile> }) {
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState("");
  const fileName = sourcePath.split(/[\\/]/).at(-1) || "远程文件";
  async function fetchFile(download: boolean, inNewTab = false) {
    if (loading) return;
    setLoading(true);
    setFailure("");
    try {
      if (download) triggerFileDownload(await onFetch());
      else await fetchAndOpenFile(onFetch, inNewTab);
    }
    catch (reason) { setFailure(reason instanceof Error ? reason.message : "文件获取失败"); }
    finally { setLoading(false); }
  }
  const body = <><FileIcon size={20} /><span><strong>{fileName}</strong><small>{failure || (loading ? "正在从远程电脑获取…" : "远程文件 · 点击打开")}</small></span></>;
  return <div className={`file-card remote-file-card ${failure ? "failed" : ""}`} title={sourcePath}>
    <button type="button" className="remote-file-card-main" disabled={loading} onClick={(event) => void fetchFile(false, event.altKey)}>{body}</button>
    <button type="button" className="download-button" disabled={loading} title="下载" aria-label={`下载 ${fileName}`} onClick={() => void fetchFile(true)}>{loading ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}</button>
  </div>;
}

function FileCard({ file }: { file: WorkFile }) {
  const [shareOpen, setShareOpen] = useState(false);
  const image = file.mime_type.startsWith("image/");
  const icon = image ? null : <FileIcon size={20} />;
  const reader = fileReaderKind(file);
  const web = file.presentation_mode === "web";
  const previewable = isBrowserPreviewable(file);
  const previewHref = reader ? filePreviewUrl(file) : previewable ? fileUrl(file) : "";
  const shareable = file.kind === "output" && (reader === "html" || reader === "markdown");
  const body = <>{image && <img className="file-card-image" src={fileThumbnailUrl(file)} alt="" loading="lazy" />}{icon}<span><strong>{file.original_name}</strong><small>{web ? "交互网页" : reader === "html" || reader === "markdown" ? "阅读文档" : file.kind === "output" ? "结果文件" : "上传文件"} · {formatSize(file.size)}</small></span></>;
  const opensReaderByDefault = reader === "html" || reader === "pdf" || reader === "epub";
  return <div className={`file-card ${image ? "image-file-card" : ""}`}>
    {opensReaderByDefault
      ? <a href={filePreviewUrl(file)} target={web ? "_blank" : undefined} rel={web ? "noreferrer" : undefined} onClick={web ? undefined : handleReaderLinkClick}>{body}</a>
      : reader === "markdown" || previewable ? <a href={fileUrl(file)} target="_blank" rel="noreferrer">{body}</a>
      : <RestoreDownloadButton file={file} className="file-card-body" title={`下载 ${file.original_name}`}>{body}</RestoreDownloadButton>}
    <div className="file-card-actions">
      {previewHref && <a className="preview-button" href={previewHref} target={web || !reader ? "_blank" : undefined} rel={web || !reader ? "noreferrer" : undefined} onClick={reader && !web ? handleReaderLinkClick : undefined} title={web ? "打开交互网页" : "预览"} aria-label={`${web ? "打开" : "预览"} ${file.original_name}`}><Eye size={16} /></a>}
      {shareable && <button className="share-button" type="button" title="分享" aria-label={`分享 ${file.original_name}`} onClick={() => setShareOpen(true)}><Share2 size={16} /></button>}
      <RestoreDownloadButton file={file} className="download-button" title={`下载 ${file.original_name}`}/>
      <ParaCollectButton fileId={file.id} />
    </div>
    {shareOpen && <FileShareDialog fileId={file.id} onClose={() => setShareOpen(false)} />}
  </div>;
}

function PendingQueue({ prompts, busy, editLocked, destination, waitingForWake, onReorder, onEdit, onDelete, onSteer, onRetryVoice }: {
  prompts: PendingPrompt[];
  busy: boolean;
  editLocked: boolean;
  destination: PendingDestination | null;
  waitingForWake: boolean;
  onReorder: (ordered: PendingPrompt[]) => void;
  onEdit: (prompt: PendingPrompt) => void;
  onDelete: (prompt: PendingPrompt) => void;
  onSteer: SubmitPendingAction;
  onRetryVoice: RetryVoice;
}) {
  const actionButton = usePendingAction(onSteer);
  const queuedTarget = destination?.selection.status === "queued";
  const runningModel = destination?.selection.agent_model;
  const queueSummary = waitingForWake
    ? "等待计划唤醒后继续"
    : "按顺序补充到本任务";
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragTargetId, setDragTargetId] = useState<string | null>(null);
  const touchDragRef = useRef<{ pointerId: number; sourceId: string; targetId: string | null } | null>(null);
  function dropOn(sourceId: string | null, targetId: string) {
    if (!sourceId || sourceId === targetId) return setDraggingId(null);
    const sourceIndex = prompts.findIndex((prompt) => prompt.id === sourceId);
    const targetIndex = prompts.findIndex((prompt) => prompt.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0) return setDraggingId(null);
    const ordered = [...prompts];
    const [moved] = ordered.splice(sourceIndex, 1);
    ordered.splice(targetIndex, 0, moved);
    setDraggingId(null);
    onReorder(ordered);
  }
  function beginTouchDrag(event: ReactPointerEvent<HTMLButtonElement>, sourceId: string) {
    if (busy || event.pointerType === "mouse") return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    touchDragRef.current = { pointerId: event.pointerId, sourceId, targetId: null };
    setDraggingId(sourceId);
    setDragTargetId(null);
  }
  function moveTouchDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = touchDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>(".pending-queue-item[data-pending-prompt-id]");
    const targetId = target?.dataset.pendingPromptId;
    drag.targetId = targetId && targetId !== drag.sourceId ? targetId : null;
    setDragTargetId(drag.targetId);
  }
  function endTouchDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = touchDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    touchDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDragTargetId(null);
    if (drag.targetId) dropOn(drag.sourceId, drag.targetId);
    else setDraggingId(null);
  }
  function cancelTouchDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = touchDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    touchDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDraggingId(null);
    setDragTargetId(null);
  }
  return <section className={`pending-queue ${draggingId ? "drag-active" : ""}`} aria-label="待发送消息队列">
    <div className="pending-queue-heading"><strong>待发送</strong><span>{prompts.length} 条消息 · {queueSummary}</span></div>
    <div className="pending-queue-list">
      {prompts.map((prompt) => {
        const intent = guideFor(prompt, destination);
        const retryingGuide = prompt.steer_state === "failed" || prompt.voiceSubmission?.steer_state === "failed";
        const guideButton = actionButton(prompt, intent);
        return <article key={prompt.id} data-pending-prompt-id={prompt.id} className={`pending-queue-item ${draggingId === prompt.id ? "dragging" : ""} ${dragTargetId === prompt.id ? "drag-target" : ""}`}
        onDragOver={(event) => { if (draggingId) event.preventDefault(); }} onDrop={() => { setDragTargetId(null); dropOn(draggingId, prompt.id); }}>
        <button type="button" className="pending-drag-handle" draggable={!busy}
          onDragStart={(event) => { setDraggingId(prompt.id); event.dataTransfer.effectAllowed = "move"; }}
          onDragEnd={() => { setDraggingId(null); setDragTargetId(null); }}
          onPointerDown={(event) => beginTouchDrag(event, prompt.id)} onPointerMove={moveTouchDrag}
          onPointerUp={endTouchDrag} onPointerCancel={cancelTouchDrag}
          title="按住并上下拖动调整顺序" aria-label="按住并上下拖动调整顺序" aria-grabbed={draggingId === prompt.id}><GripVertical size={17} /></button>
        <div className="pending-queue-copy" title={prompt.content || prompt.quote_excerpt || prompt.files.map((file) => file.original_name).join("、")}>
          <div className="pending-queue-title">
            <span className="pending-queue-label">{prompt.content || prompt.quote_excerpt || prompt.files.map((file) => file.original_name).join("、") || (prompt.voiceSubmission ? "语音消息" : "附件消息")}</span>
          </div>
          {prompt.quote_excerpt && <small><CornerUpLeft size={11} />含引用</small>}
          {prompt.files.length > 0 && <small><Paperclip size={11} />{prompt.files.length} 个附件</small>}
        </div>
        <div className="pending-queue-actions">
          {guideButton && <button type="button" className="steer-action" disabled={busy} {...guideButton}
            title={retryingGuide ? "核对后重新引导本任务" : queuedTarget ? "本任务开始后引导"
              : runningModel?.startsWith("claude:") ? "当前工具完成后处理引导" : "立即引导当前任务"}>
            <CornerUpLeft size={14} /><span>{retryingGuide ? "重新引导" : "引导"}</span></button>}
          <button type="button" disabled={busy || editLocked || prompt.steer_state === "requested" || prompt.steer_state === "sending" || prompt.voiceDelegation || Boolean(prompt.voiceSubmission && ((!prompt.voiceSubmission.editable && prompt.voiceSubmission.state !== "completed") || prompt.voiceSubmission.steer_state === "requested" || prompt.voiceSubmission.steer_state === "sending"))} onClick={() => onEdit(prompt)} title="编辑"><Pencil size={14} /></button>
          <button type="button" disabled={busy || prompt.steer_state === "sending" || prompt.voiceSubmission?.steer_state === "sending"} onClick={() => onDelete(prompt)} title="删除"><Trash2 size={14} /></button>
        </div>
        {prompt.steer_state && <span role="status" className={`pending-voice-status ${prompt.steer_state === "failed" ? "failed" : ""}`}>
          {prompt.steer_state === "failed" ? prompt.steer_error || "引导未确认，请核对本任务。"
            : prompt.steer_continuation ? "已保留，等待本任务继续" : prompt.steer_state === "sending" ? "正在引导" : "等待引导"}
        </span>}
        {prompt.voiceSubmission && (prompt.voiceSubmission.state !== "completed" || prompt.voiceSubmission.steer_state) &&
          <PendingVoiceStatus prompt={prompt} disabled={busy} onRetry={onRetryVoice} />}
      </article>; })}
    </div>
  </section>;
}

// Keep only active/retryable voice sessions mounted when changing conversations.
// A new visible composer gets its own recorder; background callbacks retain their owner.
function ComposerSessions({ sessionKey, onTransfersChange, ...props }: ComponentProps<typeof Composer> & {
  sessionKey: string;
  onTransfersChange: (transfers: Record<string, boolean>) => void;
}) {
  // Keep the ordinary dictation alive while an unrelated queue row is
  // being edited. Each editor has its own capture, callbacks and recovery.
  const key = props.editingPending ? sessionKey + ":edit:" + props.editingPending.id : sessionKey;
  const retained = useRef(new Map<string, ComponentProps<typeof Composer>>());
  const [sessions, setSessions] = useState<Record<string, { active: boolean; retained: boolean; uploading: boolean; mic: boolean }>>({});
  retained.current.set(key, props);
  for (const id of retained.current.keys()) if (id !== key && !sessions[id]?.retained) retained.current.delete(id);
  useEffect(() => {
    const all = Object.values(sessions);
    props.onVoiceActivityChange(all.some(session => session.active), false, false, all.some(session => session.mic));
    onTransfersChange(Object.fromEntries(Object.entries(sessions).filter(([, session]) => session.uploading).map(([id]) => [retained.current.get(id)?.conversationId ?? id, true])));
  // callbacks address Workspace state and do not depend on the visible conversation.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, onTransfersChange]);
  return <>{[...retained.current].map(([id, saved]) => <div key={id} style={{ display: id === key ? "contents" : "none" }} aria-hidden={id !== key || undefined}>
    <Composer {...saved} active={id === key} onVoiceActivityChange={(active, keep = active, uploading = false, mic = false) => {
      setSessions((current) => {
        const previous = current[id];
        if (previous?.active === active && previous.retained === keep && previous.uploading === uploading && previous.mic === mic) return current;
        return { ...current, [id]: { active, retained: keep, uploading, mic } };
      });
    }} />
  </div>)}</>;
}

function Composer({ active = true, focusOnMount, accountId, conversationId, openingRecording, savedVoiceLinks, input, setInput, askAgentQuote, onClearAskAgentQuote, focusRequest, files, setFiles, draftFiles, draftUploads, draftSaveState, sending, submitting, pendingBusy, selectionSaving, pendingPrompts, editingPending, removedEditingFileIds, agentOptions, selectedModel, reasoningEffort, onModelChange, onReasoningChange, onReorderPending, onEditPending, onDeletePending, onSteerPending, onRetryVoice, destination, waitingForWake, onCancelPendingEdit, onAddFiles, onCancelDraftUpload, onPauseDraftUpload, onResumeDraftUpload, onRemoveDraftFile, onClearDraft, onRemoveEditingFile, onRestoreEditingFile, onVoiceActivityChange, onSend, onVoiceTranscript, onVoiceSendAfterTranscription, onVoiceSendRecording, onCancel }: {
  active?: boolean;
  focusOnMount?: boolean;
  savedVoiceLinks?: string;
  openingRecording?: { requestId: string; projectId: string | null; request?: ReturnType<typeof api.createConversation> };
  accountId: string | null;
  conversationId: string | null;
  input: string;
  setInput: (value: string) => void;
  askAgentQuote: string;
  onClearAskAgentQuote: () => void;
  focusRequest: number;
  files: File[];
  setFiles: Dispatch<SetStateAction<File[]>>;
  draftFiles: WorkFile[];
  draftUploads: DraftUpload[];
  draftSaveState: DraftSaveState;
  sending: boolean;
  submitting: boolean;
  pendingBusy: boolean;
  selectionSaving: boolean;
  pendingPrompts: PendingPrompt[];
  editingPending: PendingPrompt | null;
  removedEditingFileIds: string[];
  agentOptions: AgentOptions | null;
  selectedModel: string;
  reasoningEffort: ReasoningEffort | "";
  onModelChange: (model: string) => void;
  onReasoningChange: (effort: ReasoningEffort) => void;
  onReorderPending: (ordered: PendingPrompt[]) => void;
  onEditPending: (prompt: PendingPrompt) => void;
  onDeletePending: (prompt: PendingPrompt) => void;
  onSteerPending: SubmitPendingAction;
  destination: PendingDestination | null;
  onRetryVoice: RetryVoice;
  waitingForWake: boolean;
  onCancelPendingEdit: () => void;
  onAddFiles: (files: File[]) => void;
  onCancelDraftUpload: (uploadId: string) => void;
  onPauseDraftUpload: (uploadId: string) => void;
  onResumeDraftUpload: (uploadId: string) => void;
  onRemoveDraftFile: (file: WorkFile) => void;
  onClearDraft: () => void;
  onRemoveEditingFile: (fileId: string) => void;
  onRestoreEditingFile: (fileId: string) => void;
  onVoiceActivityChange: (active: boolean, retained?: boolean, uploading?: boolean, mic?: boolean) => void;
  onSend: (message?: string, voiceTranscriptionIds?: string[], onEditAccepted?: () => void) => void;
  onVoiceTranscript: (conversationId: string | null, content: string, quoteExcerpt: string, transcriptionId: string, linkedIds?: string[]) => Promise<void>;
  onVoiceSendRecording: (audio: Blob, fileName: string, context: VoiceInputContext, ids: string[], upload: VoiceUploadOptions) => Promise<void>;
  onVoiceSendAfterTranscription: (conversationId: string | null, content: string, quoteExcerpt: string, transcriptionIds: string[]) => void;
  onCancel?: () => void;
}) {
  const [previewFile, setPreviewFile] = useState<DraftAttachment | null>(null);
  const dotCallActive = useConversationCallActive();
  const fileInput = useRef<HTMLInputElement>(null);
  const pasteTimer = useRef<number | undefined>(undefined);
  const [pasteNotice, setPasteNotice] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [openSettingMenu, setOpenSettingMenu] = useState<"model" | "effort" | null>(null);
  const [settingMenuIntent, setSettingMenuIntent] = useState(false);
  const composerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const handledFocusRequestRef = useRef(focusRequest);
  const conversationIdRef = useRef(conversationId);
  const inputRef = useRef(input);
  const editingPendingRef = useRef(editingPending);
  const removedEditingFileIdsRef = useRef(removedEditingFileIds);
  const onSendRef = useRef(onSend);
  inputRef.current = input;
  editingPendingRef.current = editingPending;
  removedEditingFileIdsRef.current = removedEditingFileIds;
  onSendRef.current = onSend;

  const appliedTranscript = useRef<{id:string;content:string} | null>(null);
  const savedVoiceLinksRef = useRef(savedVoiceLinks);
  savedVoiceLinksRef.current = savedVoiceLinks;
  const voiceAttachmentNames = [
    ...(editingPending?.files ?? []).filter((file) => !removedEditingFileIds.includes(file.id)).map((file) => file.original_name),
    ...draftFiles.map((file) => file.original_name),
    ...draftUploads.map((file) => file.name),
    ...files.map((file) => file.name),
  ].slice(0, 12);
  const voice = useVoiceInput({
    accountId,
    persistDraft: true,
    draftScope: "main-composer",
    progressVisible: active,
    openingRecording,
    conversationId,
    pendingPromptId: editingPending?.id ?? null,
    pendingEditRevision: editingPending?.updated_at,
    pendingEdit: editingPending ? () => ({
      expectedUpdatedAt: editingPending.updated_at, insertAt: textareaRef.current?.selectionStart ?? input.length,
      files,removedFileIds:removedEditingFileIds,transcriptionIds:currentVoiceTranscriptionIds(),
    }) : undefined,
    draftText: input,
    quoteExcerpt: askAgentQuote,
    attachmentNames: voiceAttachmentNames,
    disabled: submitting || selectionSaving,
    maxDurationMs: VOICE_INPUT_LIMIT_MS,
    unsupportedMessage: "当前浏览器不支持录音，请改用最新版 Chrome、Edge 或 Safari。",
    fileNamePrefix: "recording",
    onSendRecording: onVoiceSendRecording,
    onTranscript: (text, transcriptionId, context) => {
      const sourceConversationId = context?.conversationId ?? conversationIdRef.current;
      // A queued edit is a separate draft. Never persist its transcription as
      // the ordinary composer draft, even when recognition finishes later.
      if (context?.pendingPromptId && (sourceConversationId !== conversationIdRef.current
        || context.pendingPromptId !== editingPendingRef.current?.id
        || context.edit?.expectedUpdatedAt !== editingPendingRef.current?.updated_at)) {
        throw new Error("录音对应的待发送消息已退出编辑，请回到原任务的编辑状态后重试识别；录音已保留。");
      }
      const sameComposer = sourceConversationId === conversationIdRef.current
        && (context?.pendingPromptId ?? null) === (editingPendingRef.current?.id ?? null);
      const existing = sameComposer ? inputRef.current : context?.draftText ?? "";
      const retained = sameComposer && !context?.pendingPromptId && savedVoiceLinksRef.current?.includes(JSON.stringify(transcriptionId));
      const previous = appliedTranscript.current;
      const insertAt = context?.edit?.insertAt ?? existing.length;
      const parts = context?.transcriptParts;
      const linkedIds = parts?.map(part => part.transcriptionId);
      const combined = retained ? existing : previous?.id === transcriptionId ? (sameComposer ? existing : previous.content)
        : parts ? mergeVoiceParts(existing, parts)
        : insertAt < existing.length ? existing.slice(0,insertAt)+text+existing.slice(insertAt) : existing ? `${existing}${/\s$/.test(existing) ? "" : "\n"}${text}` : text;
      appliedTranscript.current = {id:transcriptionId,content:combined};
      if (sameComposer) {
        inputRef.current = combined;
        if (!sourceConversationId || context?.pendingPromptId) setInput(combined);
      }
      if (!context?.pendingPromptId) return onVoiceTranscript(sourceConversationId, combined, context?.quoteExcerpt ?? askAgentQuote, transcriptionId, linkedIds);
    },
    onSendAfterTranscription: (text, ids, context) => {
      if (context?.pendingPromptId) {
        // Use the same submission path as the visible Send button, including
        // attachments, failure retention, clearing and ordinary-draft restore.
        onSendRef.current(text, ids, voice.clearTranscriptionIds);
      } else {
        onVoiceSendAfterTranscription(context?.conversationId ?? conversationIdRef.current, text, context?.quoteExcerpt ?? askAgentQuote, ids);
      }
    },
  });

  useEffect(() => {
    const previousConversationId = conversationIdRef.current;
    if (previousConversationId === conversationId) return;
    conversationIdRef.current = conversationId;
  }, [conversationId]);

  useEffect(() => {
    onVoiceActivityChange(voice.state !== "idle" || voice.starting, voice.state !== "idle" || voice.starting || Boolean(voice.pendingDraft) || voice.transcriptionIds.length > 0, voice.uploading, voice.starting || voice.state === "recording");
  }, [onVoiceActivityChange, voice.state, voice.starting, voice.pendingDraft, voice.transcriptionIds.length, voice.uploading]);

  useEffect(() => {
    if (!active && voice.state === "recording") voice.finish(false);
    if (!active && voice.starting) voice.cancel();
  }, [active, voice.state, voice.starting, voice.finish, voice.cancel]);

  useEffect(() => {
    if (!input.trim() && voice.transcriptionConversationId === conversationId) voice.clearTranscriptionIds();
  }, [conversationId, input, voice.clearTranscriptionIds, voice.transcriptionConversationId]);

  useEffect(() => () => {
    window.clearTimeout(pasteTimer.current);
  }, []);

  useEffect(() => {
    if (focusRequest === handledFocusRequestRef.current) return;
    handledFocusRequestRef.current = focusRequest;
    const frame = window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusRequest]);

  function startRecording() { if (!dotCallActive) return voice.start(); }
  function finishRecording(sendAfter: boolean) { voice.finish(sendAfter); }
  function cancelRecording() { voice.cancel(); }
  const attachmentsLocked = submitting || (voice.state === "transcribing" && !voice.canSendPending);
  function addFiles(list: FileList | File[] | null) {
    if (!list || attachmentsLocked) return;
    onAddFiles(Array.from(list));
  }
  function pasted(event: ClipboardEvent<HTMLTextAreaElement>) {
    const clipboardFiles = Array.from(event.clipboardData.files);
    if (clipboardFiles.length === 0) {
      for (const item of Array.from(event.clipboardData.items)) {
        if (item.kind !== "file") continue;
        const file = item.getAsFile();
        if (file) clipboardFiles.push(file);
      }
    }
    if (clipboardFiles.length === 0) return;
    event.preventDefault();
    const timestamp = clipboardTimestamp(new Date());
    const normalized = clipboardFiles.map((file, index) => normalizeClipboardFile(file, timestamp, index));
    addFiles(normalized);
    const available = Math.max(0, 12 - files.length - draftFiles.length - draftUploads.length);
    const added = Math.min(normalized.length, available);
    setPasteNotice(added > 0 ? `已从剪贴板添加 ${added} 个附件` : "单次最多添加 12 个附件");
    window.clearTimeout(pasteTimer.current);
    pasteTimer.current = window.setTimeout(() => setPasteNotice(""), 2600);
  }
  const restoredEditAudio = useRef("");
  useEffect(()=>{
    const draft=voice.pendingDraft;
    if (!draft?.edit || !editingPending || !draft.pendingPromptId || voice.state!=="idle" || draft.conversationId!==conversationId
      || draft.pendingPromptId!==editingPending.id || draft.edit.expectedUpdatedAt!==editingPending.updated_at
      || restoredEditAudio.current===draft.id) return;
    restoredEditAudio.current=draft.id;
    if (!files.length && draft.edit.files.length) setFiles(draft.edit.files);
    if (!removedEditingFileIds.length) draft.edit.removedFileIds.forEach(onRemoveEditingFile);
  },[voice.state,voice.pendingDraft,conversationId,editingPending,files.length,removedEditingFileIds.length,onRemoveEditingFile,setFiles]);
  const serverVoice = editingPending?.voiceSubmission;
  const recognizingEdit = serverVoice && (serverVoice.state === "processing" || serverVoice.state === "queued")
    && (!serverVoice.clipProgress || serverVoice.clipProgress.completed < serverVoice.clipProgress.total);
  const retainedEditAudio=Boolean(editingPending && voice.state==="idle" && voice.pendingDraft?.pendingPromptId===editingPending.id);
  function cancelEditing() {
    if (voice.starting || voice.state==="recording") voice.cancel();
    if (editingPending && voice.pendingDraft?.pendingPromptId===editingPending.id) voice.discardPending();
    voice.clearTranscriptionIds();
    onCancelPendingEdit();
  }
  function currentVoiceTranscriptionIds() {
    return voice.transcriptionConversationId === conversationId && voice.transcriptionPendingPromptId === (editingPending?.id ?? null)
      ? voice.transcriptionIds : [];
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); if (retainedEditAudio || voice.starting || (voice.state==="transcribing" && !voice.canSendPending)) return; voice.state === "recording" ? finishRecording(true) : voice.canSendPending ? voice.sendPending() : onSend(undefined, currentVoiceTranscriptionIds(), voice.clearTranscriptionIds); } }
  const selectedModelOption = agentOptions?.models.find((model) => model.id === selectedModel);
  const effortOptions = modelReasoningOptions(agentOptions, selectedModel);
  const modelOptions = modelMenuOptions(agentOptions);
  const hasRetainedEditingFile = Boolean(editingPending?.files.some((file) => !removedEditingFileIds.includes(file.id)));
  const composerExpanded = inputFocused
    || settingMenuIntent
    || Boolean(openSettingMenu)
    || Boolean(input.trim())
    || Boolean(askAgentQuote)
    || files.length > 0
    || draftFiles.length > 0
    || draftUploads.length > 0
    || hasRetainedEditingFile
    || Boolean(editingPending)
    || voice.state !== "idle"
    || Boolean(voice.pendingDraft)
    || voice.draftRestoring
    || Boolean(voice.draftStorageError)
    || Boolean(pasteNotice)
    || Boolean(voice.notice)
    || Boolean(voice.error);
  const compactWrap = !composerExpanded && pendingPrompts.length === 0;
  const primaryAction = chooseComposerPrimaryAction({
    running: Boolean(sending && onCancel),
    hasText: Boolean(input.trim() || askAgentQuote),
    hasAttachments: files.length > 0 || draftFiles.length > 0 || draftUploads.length > 0 || hasRetainedEditingFile,
    voiceActive: voice.state !== "idle" || Boolean(editingPending?.voice_editor),
  });
  const hasUnsentDraft = !editingPending && Boolean(input || askAgentQuote || draftFiles.length || draftUploads.length);
  const draftStatusLabel = draftUploads.length > 0 ? "正在上传附件…"
    : draftSaveState === "saving" ? "正在保存草稿…"
    : draftSaveState === "unsaved" ? "草稿将在停止输入后自动保存"
    : draftSaveState === "error" ? "草稿尚未同步，联网后会自动重试"
    : draftSaveState === "saved" || draftFiles.length > 0 ? "草稿已保存到服务器"
    : "";
  const runningModel = destination?.selection.agent_model;
  const canGuide = pendingPromptActionMode(destination?.selection, selectedModel, reasoningEffort, destination?.gemini) === "steer";
  const pendingQueueGuidance = waitingForWake
    ? "会话正在等待时间或事件。补充内容会保留，唤醒后继续处理。"
    : !destination ? "追问会继续本任务。要开始独立任务，请新建会话。"
    : !canGuide ? "暂时无法实时引导。补充内容会按所选模型和思考深度在本任务中继续处理。"
    : destination.selection.reasoning_effort && destination.selection.reasoning_effort !== reasoningEffort ? "引导会沿用当前任务的思考深度。正常排队会保留所选深度。"
    : destination.selection.status === "queued" ? "本任务尚未开始。可选择“引导”，开始后按顺序送达。"
    : runningModel?.startsWith("claude:") ? "选择“引导”后，Claude 会在当前工具完成后处理补充。"
    : "新消息会按顺序补充到本任务，也可选择“引导”调整当前执行。";
  return <div className={`composer-wrap ${compactWrap ? "compact" : ""}`}>
    {active && pendingPrompts.length > 0 && <PendingQueue prompts={pendingPrompts} busy={pendingBusy}
      editLocked={Boolean(editingPending) || voice.starting || voice.state === "recording" || voice.uploading} destination={destination} waitingForWake={waitingForWake}
      onReorder={onReorderPending} onEdit={onEditPending} onDelete={onDeletePending} onSteer={onSteerPending} onRetryVoice={onRetryVoice} />}
    {editingPending && <div className="editing-pending-banner"><span><Pencil size={13} />正在编辑待发送消息</span>
      {recognizingEdit && <VoiceTranscriptionStatus retry={serverVoice?.retry} clipProgress={serverVoice?.clipProgress} />}
      <button type="button" onClick={cancelEditing} disabled={submitting || voice.uploading}><X size={14} />取消编辑</button></div>}
    <div ref={composerRef} className={`composer ${composerExpanded ? "expanded" : "compact"}`}
      onBlurCapture={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !composerRef.current?.contains(next)) setInputFocused(false);
      }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); addFiles(e.dataTransfer.files); }}>
    {askAgentQuote && <ConversationComposerReference className="ask-agent-reference" reference={{ excerpt: askAgentQuote, kind: "conversation" }} onRemove={attachmentsLocked ? undefined : onClearAskAgentQuote} />}
    {editingPending && editingPending.files.length > 0 && <div className="editing-pending-files">{editingPending.files.map((file) => {
      const removed = removedEditingFileIds.includes(file.id);
      return <span key={file.id} className={removed ? "removed" : ""}><DraftAttachmentLabel file={file} onPreview={setPreviewFile} /><button type="button" disabled={attachmentsLocked} onClick={() => removed ? onRestoreEditingFile(file.id) : onRemoveEditingFile(file.id)} aria-label={`${removed ? "恢复" : "移除"}附件 ${file.original_name}`} title={removed ? "恢复附件" : "移除附件"}>{removed ? <Plus size={13} /> : <X size={13} />}</button></span>;
    })}</div>}
    {!editingPending && draftFiles.length > 0 && <div className="pending-files">{draftFiles.map((file) => <span key={file.id}><DraftAttachmentLabel file={file} onPreview={setPreviewFile} /><button type="button" aria-label={`移除附件 ${file.original_name}`} title="移除附件" disabled={attachmentsLocked} onClick={() => onRemoveDraftFile(file)}><X size={13} /></button></span>)}</div>}
    {!editingPending && draftUploads.length > 0 && <div className="pending-files">{draftUploads.map((file) => <span key={file.id} className={`uploading ${file.status}`}>
      <DraftAttachmentLabel file={file.file} onPreview={setPreviewFile} icon={file.status === "paused" || file.status === "error" ? <Pause size={14} /> : <LoaderCircle className="spin" size={14} />}>
        <span className="attachment-upload-copy"><span className="attachment-chip-name">{file.name}</span><small>{file.resumable ? `${file.status === "retrying" ? "正在重试 · " : file.status === "paused" ? "已暂停 · " : file.status === "error" ? "等待继续 · " : ""}${Math.round(file.progress * 100)}%` : "正在上传"}</small>{file.resumable && <i style={{ width: `${Math.max(2, file.progress * 100)}%` }} />}</span>
      </DraftAttachmentLabel>
      {file.resumable && (file.status === "paused" || file.status === "error")
        ? <button type="button" aria-label={`继续上传 ${file.name}`} title="继续上传" onClick={() => onResumeDraftUpload(file.id)}><Play size={12} /></button>
        : file.resumable ? <button type="button" aria-label={`暂停上传 ${file.name}`} title="暂停上传" onClick={() => onPauseDraftUpload(file.id)}><Pause size={12} /></button> : null}
      <button type="button" aria-label={`取消上传 ${file.name}`} title="取消并删除上传" onClick={() => onCancelDraftUpload(file.id)}><X size={13} /></button>
    </span>)}</div>}
    {files.length > 0 && <div className="pending-files">{files.map((file, index) => <span key={`${file.name}-${index}`}><DraftAttachmentLabel file={file} onPreview={setPreviewFile} /><button type="button" aria-label={`移除附件 ${file.name}`} title="移除附件" disabled={attachmentsLocked} onClick={() => setFiles(files.filter((_, i) => i !== index))}><X size={13} /></button></span>)}</div>}
    {active && previewFile && <DraftImagePreview file={previewFile} onClose={() => setPreviewFile(null)} />}
    {pasteNotice && <div className="paste-notice" role="status" aria-live="polite"><Check size={14} />{pasteNotice}</div>}
    <textarea ref={textareaRef} autoFocus={focusOnMount} value={input} onFocus={() => setInputFocused(true)} onChange={(e) => setInput(e.target.value)} onKeyDown={keyDown} onPaste={pasted} placeholder={voice.state === "recording" ? "可以继续输入文字；发送后在云端识别…" : editingPending ? "修改这条待发送消息…" : askAgentQuote ? "输入你想询问的问题…" : sending ? "继续输入，补充到本任务…" : "给 Agent 发消息，或粘贴、拖入文件…"} rows={1} disabled={submitting || voice.uploading} />
    {active && <ConversationVoicePanel voice={voice} micDisabled={submitting || selectionSaving} />}
    <div className="composer-actions"><div className="composer-primary-actions"><button type="button" className="attach-button" onClick={() => fileInput.current?.click()} disabled={attachmentsLocked} title="添加文件" aria-label="添加文件"><Paperclip size={17} /><span>添加文件</span></button><input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.currentTarget.value = ""; }} />
      <SettingMenu className="model" label="模型" value={selectedModel} options={modelOptions} placeholder="加载中" unavailableValueLabel={agentOptions ? `${selectedModel}（当前不可用）` : undefined} title={selectedModelOption?.description || "选择任务使用的模型"} disabled={submitting || !agentOptions} open={openSettingMenu === "model"} onOpenIntent={() => setSettingMenuIntent(true)} onOpenIntentCancel={() => setSettingMenuIntent(false)} onOpenChange={(open) => {
        if (open) window.dispatchEvent(new Event("codex-web-models-changed"));
        setOpenSettingMenu((current) => open ? "model" : current === "model" ? null : current);
      }} onChange={onModelChange} />
      <SettingMenu className="effort" label="思考" value={reasoningEffort} options={effortOptions} placeholder="加载中" title="选择模型的思考深度" disabled={submitting || effortOptions.length === 0} open={openSettingMenu === "effort"} onOpenIntent={() => setSettingMenuIntent(true)} onOpenIntentCancel={() => setSettingMenuIntent(false)} onOpenChange={(open) => {
        setOpenSettingMenu((current) => open ? "effort" : current === "effort" ? null : current);
      }} onChange={(value) => onReasoningChange(value as ReasoningEffort)} />
    </div>
      <div className="composer-submit-actions">
        {voice.canStart && <button type="button" className="mic-button" onClick={() => void startRecording()} disabled={submitting || selectionSaving || dotCallActive} title={dotCallActive ? "请先挂断通话再录音" : "录音输入"} aria-label="录音输入"><Mic size={18} /></button>}
        {active && <ConversationCallControl conversationId={conversationId} disabled={submitting || selectionSaving || voice.starting || voice.state === "recording"} />}
        {primaryAction === "stop" && onCancel
          ? <button type="button" className="send-button stop" onClick={onCancel} title="停止当前显示的任务" aria-label="停止当前显示的任务"><Square size={15} fill="currentColor" /></button>
          : <button type="button" className="send-button" onClick={() => voice.state === "recording" ? finishRecording(true) : voice.canSendPending ? voice.sendPending() : onSend(undefined, currentVoiceTranscriptionIds(), voice.clearTranscriptionIds)} disabled={retainedEditAudio || voice.starting || submitting || selectionSaving || draftUploads.length > 0 || (voice.state === "transcribing" && !voice.canSendPending) || (voice.state !== "recording" && !voice.canSendPending && !input.trim() && !askAgentQuote && files.length === 0 && draftFiles.length === 0 && !hasRetainedEditingFile && !editingPending?.voice_editor)} title={editingPending ? "确认编辑" : voice.state === "recording" ? "发送语音" : "发送"} aria-label={editingPending ? "确认编辑" : voice.state === "recording" ? "发送语音" : "发送"}>{submitting || (voice.state === "transcribing" && !voice.canSendPending) ? <LoaderCircle className="spin" size={17} /> : <ArrowUp size={18} />}</button>}
      </div>
    </div>
  </div>
    {openSettingMenu === "model" && hasMultipleEngines(agentOptions) && <p className="composer-note engine-switch-note">可在同一会话切换当前可用的引擎。切换从下一条请求生效，交接最近 20 条消息（最多约 24,000 字符）并共用项目文件；更早历史请先生成交接摘要。</p>}
    {composerExpanded && <p className="composer-note"><span>{draftStatusLabel || pendingQueueGuidance}</span>{hasUnsentDraft && conversationId && <button type="button" onClick={onClearDraft} disabled={attachmentsLocked || voice.state !== "idle" || draftUploads.length > 0}>清空草稿</button>}</p>}</div>;
}

function clipboardTimestamp(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

function normalizeClipboardFile(file: File, timestamp: string, index: number): File {
  const genericName = !file.name || /^(image|blob|clipboard)(\.[a-z0-9]+)?$/i.test(file.name);
  if (!genericName) return file;
  const extensionByType: Record<string, string> = {
    "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
    "application/pdf": "pdf", "text/plain": "txt",
  };
  const extension = extensionByType[file.type] ?? file.name.split(".").pop()?.toLowerCase() ?? "bin";
  const prefix = file.type.startsWith("image/") ? "clipboard-image" : "clipboard-file";
  return new File([file], `${prefix}-${timestamp}-${index + 1}.${extension}`, { type: file.type, lastModified: Date.now() });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function formatVoiceDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
