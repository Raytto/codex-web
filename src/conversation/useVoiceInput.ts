import type {DraftReceipt} from "../draft-submit";
import { asClip, clipProgress as countClips, clipsOf, orderedParts, rebaseDictation, recordResult, retryClip, VOICE_CLIP_LIMIT } from "./voice-dictation";
import {moveVoiceCaret, mergeVoiceParts} from '../voice-edit-caret';
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { api, ApiError, type TranscriptionProvider, type VoiceRetryProgress, type VoiceUploadOptions } from "../api";
import { useVoiceProgress } from "./useVoiceProgress";
import type { ConversationVoiceState } from "./conversation-types";
import { createVoiceRecorder, scheduleVoiceLimit, stopVoiceRecorder, VOICE_INPUT_LIMIT_MS } from "./voice-limit";
export { VOICE_INPUT_LIMIT_MS } from "./voice-limit";
import { deleteVoiceDraft, getVoiceDraft, purgeExpiredVoiceDrafts, requestPersistentVoiceStorage, saveVoiceDraft, type PendingVoiceEdit, type VoiceDraftRecord } from "./voice-draft-store";

export type UseVoiceInputOptions = {
  accountId?: string | null;
  persistDraft?: boolean;
  openingRecording?: { requestId: string; projectId: string | null; request?: ReturnType<typeof api.createConversation> };
  draftScope?: string;
  progressVisible?: boolean;
  conversationId?: string | null;
  pendingPromptId?: string | null;
  pendingEditRevision?: string;
  pendingEdit?: () => PendingVoiceEdit;
  draftText: string;
  quoteExcerpt?: string;
  attachmentNames?: string[];
  disabled?: boolean;
  maxDurationMs?: number;
  fileNamePrefix?: string;
  unsupportedMessage?: string;
  onUploadRecording?: (audio: Blob, fileName: string, context: VoiceInputContext, upload: VoiceUploadOptions) => Promise<void>;
  // Transfers ownership of the durable recording to a queue. Resolves at
  // handoff, without waiting for the network; the queue must clean up the draft.
  onQueueRecording?: (draft: VoiceDraftRecord) => Promise<void>;
  onSendRecording?: (audio: Blob, fileName: string, context: VoiceInputContext, transcriptionIds: string[], upload: VoiceUploadOptions) => Promise<void>;
  onTranscript?: (text: string, transcriptionId: string, context?: VoiceInputContext) => void;
  onSendAfterTranscription?: (text: string, transcriptionIds: string[], context?: VoiceInputContext) => void;
};

export type VoiceInputContext = {
  clientRecordingId: string;
  insertAt?: number;
  transcriptParts?: ReturnType<typeof orderedParts>;
  sendReceipt?: DraftReceipt;
  retrying?:boolean;
  retainReceipt?: (receipt:DraftReceipt)=>Promise<void>;
  conversationId: string | null;
  pendingPromptId?: string | null;
  edit?: PendingVoiceEdit;
  draftText: string;
  quoteExcerpt: string;
  attachmentNames: string[];
};

export type VoiceInputController = {
  state: ConversationVoiceState;
  starting: boolean;
  canStart: boolean;
  hasPendingTranscription: boolean;
  clipProgress: {completed:number;total:number} | null;
  uploading: boolean;
  uploadProgress: number | null;
  elapsed: number;
  error: string;
  notice: string;
  pendingDraft: VoiceDraftRecord | null;
  draftRestoring: boolean;
  draftStorageError: string;
  transcriptionIds: string[];
  transcriptionConversationId: string | null;
  transcriptionPendingPromptId: string | null;
  waveformRef: RefObject<HTMLCanvasElement | null>;
  start: () => Promise<void>;
  finish: (sendAfterTranscription?: boolean) => void;
  canSendPending: boolean;
  sendPending: () => void;
  cancel: () => void;
  clearError: () => void;
  clearNotice: () => void;
  clearTranscriptionIds: () => void;
  retry: VoiceRetryProgress | null;
  retryPending: (provider?: TranscriptionProvider) => void;
  discardPending: () => void;
};

function sameVoiceTarget(session: VoiceInputContext, current: UseVoiceInputOptions, openingId?: string) {
  if ((session.pendingPromptId ?? null) !== (current.pendingPromptId ?? null)) return false;
  if (session.pendingPromptId && (!session.edit || session.edit.expectedUpdatedAt !== current.pendingEditRevision)) return false;
  return session.conversationId !== null && session.conversationId === current.conversationId
    || (openingId ? openingId === current.openingRecording?.requestId
      : session.conversationId === null && !current.openingRecording && !current.conversationId);
}

function currentVoiceEdit(previous: PendingVoiceEdit, before: string, current: UseVoiceInputOptions) {
  const edit = current.pendingEdit?.();
  if (!edit || edit.expectedUpdatedAt !== previous.expectedUpdatedAt) return undefined;
  return {
    ...edit,
    insertAt: moveVoiceCaret(before, current.draftText, previous.insertAt),
    transcriptionIds: [...new Set([...previous.transcriptionIds, ...edit.transcriptionIds])].slice(-20),
  };
}

type AudioContextWindow = Window & { webkitAudioContext?: typeof AudioContext };

function fileExtension(mimeType: string): string {
  const type = mimeType.split(";")[0].trim().toLowerCase();
  const extensions: Record<string,string> = {
    "audio/mp4":"mp4", "audio/ogg":"ogg", "audio/mpeg":"mp3", "audio/wav":"wav",
    "audio/x-wav":"wav", "audio/aac":"aac", "audio/flac":"flac",
  };
  return extensions[type] ?? "webm";
}

export function formatVoiceDuration(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function useVoiceInput(options: UseVoiceInputOptions): VoiceInputController {
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [progressId, setProgressId] = useState<string | null>(null);
  const retry = useVoiceProgress(options.progressVisible === false ? null : progressId);
  const [state, setState] = useState<ConversationVoiceState>("idle");
  const [starting, setStarting] = useState(false);
  const acquiringRef = useRef(false);
  const acquisitionRef = useRef(0);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pendingDraft, setPendingDraft] = useState<VoiceDraftRecord | null>(null);
  const [draftRestoring, setDraftRestoring] = useState(false);
  const [draftStorageError, setDraftStorageError] = useState("");
  const [transcriptionIds, setTranscriptionIds] = useState<string[]>([]);
  const [transcriptionConversationId, setTranscriptionConversationId] = useState<string | null>(null);
  const [transcriptionPendingPromptId, setTranscriptionPendingPromptId] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const limitTimerRef = useRef<number | null>(null);
  const discardRef = useRef(false);
  const plannedStopRef = useRef(false);
  const interruptedRef = useRef(false);
  const openingRecordingRef = useRef(options.openingRecording);
  const sendAfterRef = useRef(false);
  const waveformRef = useRef<HTMLCanvasElement>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const animationRef = useRef<number | null>(null);
  const draftTextRef = useRef(options.draftText);
  const quoteExcerptRef = useRef(options.quoteExcerpt ?? "");
  const attachmentNamesRef = useRef(options.attachmentNames ?? []);
  const optionsRef = useRef(options);
  const sessionRef = useRef<VoiceInputContext | null>(null);
  const sessionCallbacksRef = useRef<Pick<UseVoiceInputOptions, "onTranscript" | "onSendAfterTranscription" | "onSendRecording" | "onUploadRecording" | "onQueueRecording"> | null>(null);
  const pendingDraftRef = useRef<VoiceDraftRecord | null>(null);
  const activeDraftRef = useRef<VoiceDraftRecord | null>(null);
  // Only the microphone uses sessionRef. The dictation owns a separate
  // editor snapshot and may outlive one or more subsequent recordings.
  const directRef = useRef<{draft:VoiceDraftRecord; session:VoiceInputContext} | null>(null);
  const [clipProgress, setClipProgress] = useState<{completed:number;total:number} | null>(null);
  const captureRef = useRef<{done:Promise<void>; resolve:()=>void} | null>(null);
  const closeCapture = useCallback(() => {
    captureRef.current?.resolve();
    captureRef.current = null;
  }, []);
  const writes = useRef(Promise.resolve());
  const submissionGenerationRef = useRef(0);
  const handingOffRef = useRef(false);
  const recordingStartedAtRef = useRef<number | null>(null);
  const transcriptionIdsRef = useRef<string[]>([]);
  const transcriptionConversationIdRef = useRef<string | null>(null);
  const transcriptionPendingPromptIdRef = useRef<string | null>(null);
  draftTextRef.current = options.draftText;
  quoteExcerptRef.current = options.quoteExcerpt ?? "";
  attachmentNamesRef.current = options.attachmentNames ?? [];
  optionsRef.current = options;
  pendingDraftRef.current = pendingDraft;

  useEffect(() => {
    let cancelled = false;
    const accountId = options.accountId ?? "";
    const scope = options.draftScope ?? "main-composer";
    const conversationId = options.conversationId ?? null;
    if (!options.persistDraft || !accountId) {
      pendingDraftRef.current = null;
      setPendingDraft(null);
      setDraftRestoring(false);
      return;
    }
    setDraftRestoring(true);
    setDraftStorageError("");
    void purgeExpiredVoiceDrafts()
      .catch(() => undefined)
      .then(() => getVoiceDraft(accountId, scope, conversationId, options.openingRecording?.requestId, options.pendingPromptId ?? null))
      .then((draft) => {
        if (cancelled || activeDraftRef.current || recorderRef.current) return;
        pendingDraftRef.current = draft;
        setPendingDraft(draft);
      })
      .catch((reason) => {
        if (!cancelled) setDraftStorageError(reason instanceof Error ? reason.message : "无法读取本地语音草稿。");
      })
      .finally(() => { if (!cancelled) setDraftRestoring(false); });
    return () => { cancelled = true; };
  }, [options.accountId, options.conversationId, options.draftScope, options.persistDraft, options.openingRecording?.requestId, options.pendingPromptId]);

  const release = useCallback(() => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    if (limitTimerRef.current !== null) window.clearTimeout(limitTimerRef.current);
    if (animationRef.current !== null) window.cancelAnimationFrame(animationRef.current);
    timerRef.current = null;
    limitTimerRef.current = null;
    animationRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    const context = audioContextRef.current;
    audioContextRef.current = null;
    analyserRef.current = null;
    if (context) void context.close().catch(() => undefined);
  }, []);

  const changeState = useCallback((next: ConversationVoiceState) => setState(next), []);

  const drawWaveform = useCallback((analyser: AnalyserNode) => {
    const canvas = waveformRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const values = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(values);
    context.clearRect(0, 0, width, height);
    context.fillStyle = "#4b5794";
    const bars = 36;
    const gap = 2 * dpr;
    const barWidth = Math.max(2 * dpr, (width - gap * (bars - 1)) / bars);
    for (let index = 0; index < bars; index += 1) {
      const value = values[Math.min(values.length - 1, Math.floor(index * values.length / bars))] ?? 0;
      const barHeight = Math.max(3 * dpr, (value / 255) * height * .86);
      const x = index * (barWidth + gap);
      const y = (height - barHeight) / 2;
      context.beginPath();
      context.roundRect(x, y, barWidth, barHeight, barWidth / 2);
      context.fill();
    }
    animationRef.current = window.requestAnimationFrame(() => drawWaveform(analyser));
  }, []);

  const saveDraftRecord = useCallback(async (draft: VoiceDraftRecord): Promise<VoiceDraftRecord> => {
    activeDraftRef.current = draft;
    const generation = submissionGenerationRef.current;
    if (!optionsRef.current.persistDraft || !optionsRef.current.accountId) return draft;
    try {
      const save = writes.current.then(() => saveVoiceDraft(draft));
      writes.current = save.catch(() => undefined);
      await save;
      if (generation !== submissionGenerationRef.current) return draft;
      void requestPersistentVoiceStorage();
      setDraftStorageError("");
    } catch (reason) {
      setDraftStorageError(reason instanceof Error ? reason.message : "本机无法持久保存语音草稿；请不要关闭页面。");
    }
    if (optionsRef.current.persistDraft && generation === submissionGenerationRef.current) {
      pendingDraftRef.current = draft;
      setPendingDraft(draft);
    }
    return draft;
  }, []);

  // A stop and a later handoff are two distinct snapshots. Files and quotes
  // may change between them. Only the original editor may update either one.
  const snapshot = useCallback(() => {
    const session = sessionRef.current;
    const current = optionsRef.current;
    if (!session || !sameVoiceTarget(session, current, openingRecordingRef.current?.requestId)) return null;
    const edit = session.edit && currentVoiceEdit(session.edit, session.draftText, current);
    if (session.edit && !edit) return null;
    const insertAt = edit?.insertAt ?? moveVoiceCaret(session.draftText, current.draftText, session.insertAt ?? session.draftText.length);
    const fresh = { ...session, edit, insertAt, draftText: current.draftText, quoteExcerpt: current.quoteExcerpt ?? "",
      attachmentNames: (current.attachmentNames ?? []).slice(0, 12) };
    sessionRef.current = fresh;
    sessionCallbacksRef.current = {
      onUploadRecording: current.onUploadRecording, onQueueRecording: current.onQueueRecording,
      onTranscript: current.onTranscript, onSendAfterTranscription: current.onSendAfterTranscription,
      onSendRecording: current.onSendRecording,
    };
    return fresh;
  }, []);

  useEffect(() => {
    const active = directRef.current;
    if (active && sameVoiceTarget(active.session, options, openingRecordingRef.current?.requestId))
      rebaseDictation(active.draft, options.draftText);
  }, [options.draftText, options.pendingPromptId, options.pendingEditRevision, options.conversationId]);

  const refreshDraft = useCallback((draft: VoiceDraftRecord, session: VoiceInputContext) => {
    const current = optionsRef.current;
    if (!sameVoiceTarget(session, current, openingRecordingRef.current?.requestId)) return false;
    rebaseDictation(draft, current.draftText);
    if (draft.edit) {
      const edit = currentVoiceEdit(draft.edit, draft.draftText, current);
      if (!edit) return false;
      draft.edit = session.edit = edit;
    }
    session.draftText = draft.draftText;
    session.quoteExcerpt = draft.quoteExcerpt = current.quoteExcerpt ?? "";
    session.attachmentNames = draft.attachmentNames = (current.attachmentNames ?? []).slice(0,12);
    return true;
  }, []);

  const submitDraft = useCallback(async (draft: VoiceDraftRecord, session: VoiceInputContext) => {
    const current = optionsRef.current;
    const generation = ++submissionGenerationRef.current;
    const ownsSubmission = () => generation === submissionGenerationRef.current;
    const callbacks = sessionCallbacksRef.current ?? current;
    const direct = !callbacks.onQueueRecording && !callbacks.onUploadRecording &&
      !(draft.sendAfterTranscription && callbacks.onSendRecording && (!session.pendingPromptId || session.edit));
    directRef.current = direct ? {draft, session} : null;
    setClipProgress(direct ? countClips(draft) : null);
    let clipIndex = 0;
    setProgressId(null);
    setUploadProgress(null);
    const upload: VoiceUploadOptions = {
      provider: draft.providerOverride,
      onUploadProgress: value => { if (ownsSubmission()) setUploadProgress(value); },
    };
    try {
      await saveDraftRecord(draft);
      if (!ownsSubmission()) return;
      if (draft.openingRequestId && !draft.conversationId) {
        const original = openingRecordingRef.current;
        const created = await ((original?.requestId === draft.openingRequestId && original.request)
          || api.createConversation(draft.projectId ?? undefined, true, draft.openingRequestId));
        if (!ownsSubmission()) return;
        session.conversationId = created.conversation.id;
        draft = { ...draft, conversationId: session.conversationId };
        await saveDraftRecord(draft);
        if (!ownsSubmission()) return;
      }
      if (interruptedRef.current && current.persistDraft) {
        interruptedRef.current = false;
        throw new Error("录音已中断。已保留采集到的语音，可重试识别。");
      }
      if (directRef.current?.session === session) directRef.current.draft = draft;
      if (callbacks.onQueueRecording) {
        await callbacks.onQueueRecording(draft);
      } else if (callbacks.onUploadRecording) {
        setUploading(true);
        await callbacks.onUploadRecording(draft.blob, draft.fileName, session, upload);
      } else if (draft.sendAfterTranscription && callbacks.onSendRecording && (!session.pendingPromptId || session.edit)) {
        setUploading(true);
        const sameTarget = transcriptionConversationIdRef.current === session.conversationId && transcriptionPendingPromptIdRef.current === (session.pendingPromptId ?? null);
        if (!session.pendingPromptId) {
          session.sendReceipt=draft.sendReceipt;
          session.retainReceipt=async receipt=>{
            draft={...draft,conversationId:session.conversationId,sendReceipt:receipt};
            await saveDraftRecord(draft);
          };
        }
        const clips = clipsOf(draft);
        if (clips.length > 1 || (!session.pendingPromptId && (clips[0].insertAt !== draft.draftText.length || draft.draftText.includes("\n")))) upload.clips = clips;
        await callbacks.onSendRecording(draft.blob, draft.fileName, session, session.edit?.transcriptionIds ?? (sameTarget ? transcriptionIdsRef.current : []), upload);
        transcriptionIdsRef.current = []; setTranscriptionIds([]);
      } else {
        // No second recorder can replace the request owner. A just-stopped
        // clip joins the same IndexedDB row before this loop can finish.
        for (; clipIndex < 1 + (draft.following?.length ?? 0); clipIndex++) {
          const clip = clipsOf(draft)[clipIndex];
          if (clip.recognized) continue;
          setUploading(true);
          setUploadProgress(null);
          const result = await api.transcribeAudio(clip.blob, clip.fileName, {
            conversationId: session.conversationId ?? undefined,
            draftText: draft.draftText,
            attachmentNames: draft.attachmentNames,
            clientRecordingId: clip.id,
            recordingDurationMs: clip.durationMs,
            ...upload,
            provider: clip.providerOverride,
            onUploadComplete: () => {
              if (!ownsSubmission()) return;
              setUploading(false);
              if (draft.scope === "main-composer" && callbacks.onSendRecording) setProgressId(clip.id);
            },
          });
          if (!ownsSubmission()) return;
          setProgressId(null);
          recordResult(draft, clipIndex, result);
          setClipProgress(countClips(draft));
          // If the user is already recording more, keep the editor and
          // microphone untouched until the new recording joins or is cancelled.
          while (captureRef.current && ownsSubmission()) await captureRef.current.done;
          if (!ownsSubmission()) return;
          if (interruptedRef.current && current.persistDraft)
            throw new Error("录音已中断。已保留采集到的语音，可重试识别。");
        }
        directRef.current = null;
        setClipProgress(null);
        activeDraftRef.current = null;
        const sameTarget = transcriptionConversationIdRef.current === session.conversationId
          && transcriptionPendingPromptIdRef.current === (session.pendingPromptId ?? null);
        const fresh = refreshDraft(draft, session);
        const parts = orderedParts(draft);
        const nextIds = [...new Set([...(sameTarget ? transcriptionIdsRef.current : []), ...parts.map(part => part.transcriptionId)])].slice(-20);
        transcriptionIdsRef.current = nextIds;
        setTranscriptionIds(nextIds);
        transcriptionConversationIdRef.current = session.conversationId;
        setTranscriptionConversationId(session.conversationId);
        transcriptionPendingPromptIdRef.current = session.pendingPromptId ?? null;
        setTranscriptionPendingPromptId(session.pendingPromptId ?? null);
        const target = {...session, transcriptParts:parts};
        const text = mergeVoiceParts(target.draftText, parts);
        const recipient = fresh ? optionsRef.current : callbacks;
        await recipient.onTranscript?.(parts.map(part => part.text).join("\n"), parts[0].transcriptionId, target);
        if (!ownsSubmission()) return;
        if (draft.sendAfterTranscription) {
          if (sessionCallbacksRef.current?.onSendAfterTranscription) sessionCallbacksRef.current.onSendAfterTranscription(text, nextIds, target);
          else callbacks.onSendAfterTranscription?.(text, nextIds, target);
        }
      }
      if (!ownsSubmission()) return;
      handingOffRef.current = false;
      if (draft.accountId && !callbacks.onQueueRecording) {
        try { await writes.current; await deleteVoiceDraft(draft.id); } catch (reason) { setDraftStorageError(reason instanceof Error ? reason.message : "语音草稿清理失败。"); }
      }
      activeDraftRef.current = null;
      pendingDraftRef.current = null;
      setPendingDraft(null);
      setNotice("");
      setError("");
      setUploading(false);
      setUploadProgress(null);
      changeState("idle");
      setElapsed(0);
      sessionRef.current = null;
      sessionCallbacksRef.current = null;
    } catch (reason) {
      while (captureRef.current && ownsSubmission()) await captureRef.current.done;
      if (!ownsSubmission()) return;
      directRef.current = null;
      setClipProgress(null);
      setProgressId(null);
      handingOffRef.current = false;
      setUploading(false);
      setUploadProgress(null);
      if (openingRecordingRef.current) openingRecordingRef.current.request = undefined;
      interruptedRef.current = false;
      const message = reason instanceof Error ? reason.message : "语音识别失败，请重试。";
      // A definitive version refusal happened before acceptance. The retry
      // may use the now visible attachments after the user has reviewed them.
      if (reason instanceof ApiError && reason.changedDraft!==undefined) draft={...draft,sendReceipt:undefined};
      const transcription = reason instanceof ApiError ? reason.transcription : undefined;
      const failed: VoiceDraftRecord = {
        ...draft, failedClip: clipIndex, conversationId: session.conversationId, status: "retryable", retryCount: draft.retryCount + 1,
        lastProvider: transcription?.provider ?? clipsOf(draft)[clipIndex]?.providerOverride ?? draft.lastProvider,
        canSwitch: Boolean(transcription && transcription.canSwitch !== false && !draft.sendAfterTranscription),
        lastError: message, updatedAt: new Date().toISOString(),
      };
      activeDraftRef.current = failed;
      sessionRef.current = null;
      sessionCallbacksRef.current = null;
      if (current.persistDraft) {
        pendingDraftRef.current = failed;
        setPendingDraft(failed);
      } else {
        pendingDraftRef.current = null;
        setPendingDraft(null);
      }
      if (draft.accountId) {
        try { await saveVoiceDraft(failed); } catch (storageReason) { setDraftStorageError(storageReason instanceof Error ? storageReason.message : "本机无法更新语音草稿。"); }
      }
      setNotice("");
      setError(message);
      changeState("idle");
      sessionRef.current = null;
      sessionCallbacksRef.current = null;
    }
  }, [changeState, saveDraftRecord, refreshDraft]);

  const direct = directRef.current;
  const canContinue = Boolean(direct && sameVoiceTarget(direct.session, options, openingRecordingRef.current?.requestId));
  const canStart = !starting && !uploading && !handingOffRef.current && !draftRestoring
    && ((state === "idle" && !pendingDraft) || (state === "transcribing" && canContinue && (clipProgress?.total ?? 0) < VOICE_CLIP_LIMIT));
  const canSendPending = state === "transcribing" && !starting && !uploading && !handingOffRef.current
    && canContinue && Boolean(options.onSendRecording);

  const promote = useCallback(() => {
    const active = directRef.current;
    if (!active || handingOffRef.current || !optionsRef.current.onSendRecording) return false;
    const {draft, session} = active;
    if (!refreshDraft(draft, session)) return false;
    handingOffRef.current = true;
    setUploading(true);
    sessionCallbacksRef.current = optionsRef.current;
    // Transfer all clips in one idempotent request, including already uploaded
    // clips by their original IDs. Late direct responses cannot mutate a draft.
    void submitDraft({ ...draft, sendAfterTranscription: true, updatedAt: new Date().toISOString() }, session);
    return true;
  }, [refreshDraft, submitDraft]);

  const sendPending = useCallback(() => {
    if (canSendPending && !captureRef.current) promote();
  }, [canSendPending, promote]);

  const process = useCallback(async (mimeType: string) => {
    release();
    recorderRef.current = null;
    if (discardRef.current) {
      chunksRef.current = [];
      sessionRef.current = null;
      if (!directRef.current) sessionCallbacksRef.current = null;
      closeCapture();
      return;
    }
    const blob = new Blob(chunksRef.current, { type: mimeType });
    chunksRef.current = [];
    if (blob.size === 0) {
      setNotice("");
      setError(interruptedRef.current ? "录音已中断，尚未采集到可恢复的声音。请检查麦克风后重试。" : "没有录到声音，请重试。");
      setUploading(false);
      changeState(directRef.current ? "transcribing" : "idle");
      setElapsed(0);
      sessionRef.current = null;
      if (!directRef.current) sessionCallbacksRef.current = null;
      closeCapture();
      return;
    }
    const current = optionsRef.current;
    const session = sessionRef.current ?? {
      clientRecordingId: crypto.randomUUID(),
      conversationId: current.conversationId ?? null,
      pendingPromptId: current.pendingPromptId ?? null,
      edit: current.pendingEdit?.(),
      draftText: draftTextRef.current,
      quoteExcerpt: quoteExcerptRef.current,
      attachmentNames: attachmentNamesRef.current.slice(0, 12),
    };
    const draft: VoiceDraftRecord = {
      id: session.clientRecordingId,
      insertAt: session.edit?.insertAt ?? session.insertAt ?? session.draftText.length,
      accountId: current.accountId ?? "",
      scope: current.draftScope ?? "main-composer",
      conversationId: session.conversationId,
      pendingPromptId: session.pendingPromptId ?? null,
      edit: session.edit,
      projectId: openingRecordingRef.current?.projectId ?? null,
      openingRequestId: openingRecordingRef.current?.requestId,
      draftText: session.draftText,
      quoteExcerpt: session.quoteExcerpt,
      attachmentNames: session.attachmentNames,
      fileName: `${current.fileNamePrefix ?? "recording"}.${fileExtension(mimeType)}`,
      mimeType,
      durationMs: Math.max(0, recordingStartedAtRef.current ? Date.now() - recordingStartedAtRef.current : elapsed * 1000),
      blob,
      sendAfterTranscription: sendAfterRef.current,
      status: "ready",
      retryCount: 0,
      lastError: "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    sendAfterRef.current = false;
    recordingStartedAtRef.current = null;
    sessionRef.current = null;
    const active = directRef.current;
    if (active) {
      // Store in stop order. A direct request may already have returned,
      // but cannot commit or advance while this capture owns its barrier.
      const batch = active.draft;
      refreshDraft(batch, active.session);
      (batch.following ??= []).push(asClip(draft));
      batch.updatedAt = draft.updatedAt;
      setClipProgress(countClips(batch));
      if (!draft.sendAfterTranscription || !promote()) {
        await saveDraftRecord(batch);
        if (directRef.current === active) setUploading(false);
      }
      closeCapture();
      return;
    }
    closeCapture();
    await submitDraft(draft, session);
  }, [elapsed, release, submitDraft, promote, saveDraftRecord, closeCapture, refreshDraft]);

  const start = useCallback(async () => {
    const current = optionsRef.current;
    if (current.disabled || recorderRef.current || !canStart || captureRef.current || acquiringRef.current) return;
    setError("");
    setNotice("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError(current.unsupportedMessage ?? "当前浏览器不支持录音。");
      return;
    }
    let resolve!: () => void;
    const done = new Promise<void>(finish => { resolve = finish; });
    captureRef.current = { done, resolve };
    const acquisition = ++acquisitionRef.current;
    acquiringRef.current = true;
    setStarting(true);
    try {
      const targetConversationId = current.conversationId ?? null;
      if (transcriptionConversationIdRef.current !== targetConversationId
        || transcriptionPendingPromptIdRef.current !== (current.pendingPromptId ?? null)) {
        transcriptionIdsRef.current = [];
        setTranscriptionIds([]);
        transcriptionConversationIdRef.current = targetConversationId;
        setTranscriptionConversationId(targetConversationId);
        transcriptionPendingPromptIdRef.current = current.pendingPromptId ?? null;
        setTranscriptionPendingPromptId(current.pendingPromptId ?? null);
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      // A permission prompt may finish after its dialog has closed. Never
      // start a recorder or leave microphone tracks alive in that case.
      if (acquisition !== acquisitionRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
      const mimeType = candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? "";
      const recorder = createVoiceRecorder(stream, mimeType);
      streamRef.current = stream;
      recorderRef.current = recorder;
      chunksRef.current = [];
      discardRef.current = false;
      plannedStopRef.current = false;
      interruptedRef.current = false;
      openingRecordingRef.current = current.openingRecording ? { ...current.openingRecording } : undefined;
      sendAfterRef.current = false;
      sessionRef.current = {
        clientRecordingId: crypto.randomUUID(),
        insertAt: current.draftText.length,
        conversationId: current.conversationId ?? null,
        pendingPromptId: current.pendingPromptId ?? null,
        edit: current.pendingEdit?.(),
        draftText: current.draftText,
        quoteExcerpt: current.quoteExcerpt ?? "",
        attachmentNames: (current.attachmentNames ?? []).slice(0, 12),
      };
      sessionCallbacksRef.current = {
        onUploadRecording: current.onUploadRecording,
        onQueueRecording: current.onQueueRecording,
        onSendRecording: current.onSendRecording,
        onTranscript: current.onTranscript,
        onSendAfterTranscription: current.onSendAfterTranscription,
      };
      recorder.ondataavailable = (event) => { if (event.data.size > 0) chunksRef.current.push(event.data); };
      const interrupt = () => {
        if (discardRef.current || plannedStopRef.current || interruptedRef.current || recorderRef.current !== recorder) return;
        snapshot();
        setUploading(true);
        interruptedRef.current = true;
        sendAfterRef.current = false;
        setError("录音已中断，请停止讲话。正在保存已采集的语音。");
        changeState("transcribing");
        if (recorder.state !== "inactive") recorder.stop();
      };
      recorder.onerror = interrupt;
      for (const track of (stream.getAudioTracks?.() ?? stream.getTracks())) track.addEventListener?.("ended", interrupt, { once: true });
      // Safari may deliver the final encoded chunk just after the stop event.
      recorder.onstop = () => {
        interrupt();
        window.setTimeout(() => {
          if (recorderRef.current === recorder) void process(recorder.mimeType || mimeType || "audio/webm");
        }, 0);
      };
      recorder.start(250);
      recordingStartedAtRef.current = Date.now();
      setElapsed(0);
      changeState("recording");
      const AudioContextCtor = window.AudioContext || (window as AudioContextWindow).webkitAudioContext;
      if (AudioContextCtor) {
        try {
          const context = new AudioContextCtor();
          const analyser = context.createAnalyser();
          analyser.fftSize = 128;
          analyser.smoothingTimeConstant = .76;
          context.createMediaStreamSource(stream).connect(analyser);
          audioContextRef.current = context;
          analyserRef.current = analyser;
        } catch { /* Waveform is decorative; recording continues without it. */ }
      }
      const startedAt = Date.now();
      timerRef.current = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 250);
      // The reader's shared composer has no explicit duration override.
      const limit = current.maxDurationMs ?? VOICE_INPUT_LIMIT_MS;
      if (limit > 0) {
        limitTimerRef.current = scheduleVoiceLimit(recorder, limit, (notice) => {
          snapshot();
          setUploading(true);
          plannedStopRef.current = true;
          sendAfterRef.current = false;
          setNotice(notice);
          changeState("transcribing");
        });
      }
    } catch (reason) {
      if (acquisition !== acquisitionRef.current) return;
      release();
      closeCapture();
      changeState(directRef.current ? "transcribing" : "idle");
      const denied = reason instanceof DOMException && ["NotAllowedError", "PermissionDeniedError"].includes(reason.name);
      setError(denied ? "请允许浏览器使用麦克风，然后再试一次。" : "无法开始录音，请检查麦克风。");
    } finally {
      if (acquisition === acquisitionRef.current) {
        acquiringRef.current = false;
        setStarting(false);
      }
    }
  }, [changeState, canStart, closeCapture, drawWaveform, process, release, snapshot]);

  // The recording state controls whether the canvas exists. Start drawing only
  // after React has committed that state so the shared panel can actually bind
  // the canvas; calling drawWaveform immediately after setState races the mount
  // and silently leaves both composers with an empty waveform.
  useEffect(() => {
    if (state !== "recording" || !analyserRef.current) return;
    drawWaveform(analyserRef.current);
    return () => {
      if (animationRef.current !== null) window.cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
    };
  }, [drawWaveform, state]);

  const finish = useCallback((sendAfterTranscription = false) => {
    if (state !== "recording" || recorderRef.current?.state !== "recording") return;
    const fresh = snapshot();
    if (!fresh && sendAfterTranscription) {
      setError("编辑内容已变化，录音会保留在原草稿中，请核对后再发送。");
      sendAfterTranscription = false;
    }
    plannedStopRef.current = true;
    sendAfterRef.current = sendAfterTranscription;
    setUploading(true);
    stopVoiceRecorder(recorderRef.current);
    changeState("transcribing");
  }, [changeState, snapshot, state]);

  const cancel = useCallback(() => {
    if (acquiringRef.current) { acquisitionRef.current += 1; acquiringRef.current = false; setStarting(false); closeCapture(); }
    if (state !== "recording") return;
    discardRef.current = true;
    sendAfterRef.current = false;
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    release();
    sessionRef.current = null;
    if (!directRef.current) sessionCallbacksRef.current = null;
    changeState(directRef.current ? "transcribing" : "idle");
    setElapsed(0);
    setNotice("");
  }, [changeState, closeCapture, release, state]);

  const clearTranscriptionIds = useCallback(() => {
    transcriptionIdsRef.current = [];
    setTranscriptionIds([]);
    transcriptionConversationIdRef.current = null;
    setTranscriptionConversationId(null);
    transcriptionPendingPromptIdRef.current = null;
    setTranscriptionPendingPromptId(null);
  }, []);

  const retryPending = useCallback((provider?: TranscriptionProvider) => {
    const draft = pendingDraftRef.current;
    if (!draft || state !== "idle" || sessionRef.current || optionsRef.current.disabled) return;
    if (provider && (!draft.canSwitch || !draft.lastProvider || provider === draft.lastProvider)) return;
    const retrying = { ...retryClip(draft,provider), status: "ready" as const,
      canSwitch: false, lastError: "", updatedAt: new Date().toISOString() };
    // A failed upload is still editable. Retry with the current text only
    // while the same immutable server revision remains open.
    const current=optionsRef.current;
    if (draft.edit && draft.pendingPromptId && draft.pendingPromptId===current.pendingPromptId
        && draft.conversationId===current.conversationId) {
      const edit = currentVoiceEdit(draft.edit, draft.draftText, current);
      if (edit) {
        rebaseDictation(retrying, current.draftText);
        retrying.edit = edit;
        retrying.attachmentNames = (current.attachmentNames ?? []).slice(0, 12);
        retrying.draftText=current.draftText;
        retrying.quoteExcerpt=current.quoteExcerpt??"";
      }
    }
    pendingDraftRef.current = retrying;
    activeDraftRef.current = retrying;
    setPendingDraft(retrying);
    setError("");
    setNotice("");
    setUploading(true);
    changeState("transcribing");
    const session: VoiceInputContext = {
      clientRecordingId: retrying.id,
      retrying:true,
      conversationId: retrying.conversationId,
      pendingPromptId: retrying.pendingPromptId ?? null,
      edit: retrying.edit,
      draftText: retrying.draftText,
      quoteExcerpt: retrying.quoteExcerpt,
      attachmentNames: retrying.attachmentNames,
    };
    // A manual retry may itself be sent or confirmed before recognition ends.
    // Capture the same editor and receipt, just as for the first attempt.
    sessionRef.current = session;
    sessionCallbacksRef.current = current;
    void submitDraft(retrying, session);
  }, [changeState, state, submitDraft]);

  const discardPending = useCallback(() => {
    const draft = pendingDraftRef.current;
    if (handingOffRef.current) return;
    if (state==="transcribing" || directRef.current) {
      submissionGenerationRef.current++;
      directRef.current = null;
      setClipProgress(null);
      setProgressId(null);
      sessionRef.current=null;sessionCallbacksRef.current=null;
      setUploading(false);setUploadProgress(null);changeState("idle");
    }
    pendingDraftRef.current = null;
    activeDraftRef.current = null;
    setPendingDraft(null);
    setError("");
    setNotice("");
    if (draft?.accountId) void writes.current.then(() => deleteVoiceDraft(draft.id)).catch(() => undefined);
  }, [changeState,state]);

  useEffect(() => () => {
    acquisitionRef.current += 1;
    acquiringRef.current = false;
    sendAfterRef.current = false;
    const recorder = recorderRef.current;
    if (!recorder) closeCapture();
    if (!optionsRef.current.persistDraft) submissionGenerationRef.current++;
    if (recorder?.state === "recording") {
      if (optionsRef.current.persistDraft && !discardRef.current) {
        interruptedRef.current = true;
        plannedStopRef.current = true;
      } else discardRef.current = true;
      recorder.stop();
    }
    release();
  }, [closeCapture, release]);

  return {
    canStart,
    hasPendingTranscription: Boolean(direct) || state === "transcribing",
    clipProgress,
    state,
    uploading,
    uploadProgress,
    starting,
    elapsed,
    error,
    notice,
    pendingDraft,
    draftRestoring,
    draftStorageError,
    transcriptionIds,
    transcriptionConversationId,
    transcriptionPendingPromptId,
    waveformRef,
    start,
    finish,
    canSendPending,
    sendPending,
    cancel,
    clearError: () => setError(""),
    clearNotice: () => setNotice(""),
    clearTranscriptionIds,
    retry,
    retryPending,
    discardPending,
  };
}
