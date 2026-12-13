import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { api, type VoiceUploadOptions } from "../api";
import type { ConversationVoiceState } from "./conversation-types";
import { deleteVoiceDraft, getVoiceDraft, purgeExpiredVoiceDrafts, requestPersistentVoiceStorage, saveVoiceDraft, type VoiceDraftRecord } from "./voice-draft-store";

export type UseVoiceInputOptions = {
  accountId?: string | null;
  persistDraft?: boolean;
  openingRecording?: { requestId: string; projectId: string | null; request?: ReturnType<typeof api.createConversation> };
  draftScope?: string;
  conversationId?: string | null;
  pendingPromptId?: string | null;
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
  conversationId: string | null;
  pendingPromptId?: string | null;
  draftText: string;
  quoteExcerpt: string;
  attachmentNames: string[];
};

export type VoiceInputController = {
  state: ConversationVoiceState;
  starting: boolean;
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
  retryPending: () => void;
  discardPending: () => void;
};

type AudioContextWindow = Window & { webkitAudioContext?: typeof AudioContext };

function appendTranscript(existing: string, transcript: string): string {
  return existing ? `${existing}${/\s$/.test(existing) ? "" : "\n"}${transcript}` : transcript;
}

function fileExtension(mimeType: string): string {
  return mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp4") ? "mp4" : "webm";
}

export function formatVoiceDuration(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function useVoiceInput(options: UseVoiceInputOptions): VoiceInputController {
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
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
      .then(() => getVoiceDraft(accountId, scope, conversationId, options.openingRecording?.requestId))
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
  }, [options.accountId, options.conversationId, options.draftScope, options.persistDraft, options.openingRecording?.requestId]);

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
    if (!optionsRef.current.persistDraft || !optionsRef.current.accountId) return draft;
    try {
      await saveVoiceDraft(draft);
      void requestPersistentVoiceStorage();
      setDraftStorageError("");
    } catch (reason) {
      setDraftStorageError(reason instanceof Error ? reason.message : "本机无法持久保存语音草稿；请不要关闭页面。");
    }
    if (optionsRef.current.persistDraft) {
      pendingDraftRef.current = draft;
      setPendingDraft(draft);
    }
    return draft;
  }, []);

  const submitDraft = useCallback(async (draft: VoiceDraftRecord, session: VoiceInputContext) => {
    const current = optionsRef.current;
    const generation = ++submissionGenerationRef.current;
    const ownsSubmission = () => generation === submissionGenerationRef.current;
    const callbacks = sessionCallbacksRef.current ?? current;
    setUploadProgress(null);
    const upload: VoiceUploadOptions = { onUploadProgress: value => { if (ownsSubmission()) setUploadProgress(value); } };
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
      if (callbacks.onQueueRecording) {
        await callbacks.onQueueRecording(draft);
      } else if (callbacks.onUploadRecording) {
        setUploading(true);
        await callbacks.onUploadRecording(draft.blob, draft.fileName, session, upload);
      } else if (draft.sendAfterTranscription && callbacks.onSendRecording && !session.pendingPromptId) {
        setUploading(true);
        const sameTarget = transcriptionConversationIdRef.current === session.conversationId && !transcriptionPendingPromptIdRef.current;
        await callbacks.onSendRecording(draft.blob, draft.fileName, session, sameTarget ? transcriptionIdsRef.current : [], upload);
        transcriptionIdsRef.current = []; setTranscriptionIds([]);
      } else {
        setUploading(true);
        const result = await api.transcribeAudio(draft.blob, draft.fileName, {
          conversationId: session.conversationId ?? undefined,
          draftText: session.draftText,
          attachmentNames: session.attachmentNames,
          clientRecordingId: draft.id,
          ...upload,
          onUploadComplete: () => { if (ownsSubmission()) setUploading(false); },
        });
        if (!ownsSubmission()) return;
        // Recognition now belongs to the text editor. Do not offer handoff
        // during the asynchronous IndexedDB cleanup below.
        activeDraftRef.current = null;
        const sameTarget = transcriptionConversationIdRef.current === session.conversationId
          && transcriptionPendingPromptIdRef.current === (session.pendingPromptId ?? null);
        const nextIds = [...new Set([...(sameTarget ? transcriptionIdsRef.current : []), result.transcriptionId])].slice(-20);
        transcriptionIdsRef.current = nextIds;
        setTranscriptionIds(nextIds);
        transcriptionConversationIdRef.current = session.conversationId;
        setTranscriptionConversationId(session.conversationId);
        transcriptionPendingPromptIdRef.current = session.pendingPromptId ?? null;
        setTranscriptionPendingPromptId(session.pendingPromptId ?? null);
        const text = appendTranscript(session.draftText, result.text);
        await callbacks.onTranscript?.(result.text, result.transcriptionId, session);
        if (!ownsSubmission()) return;
        if (draft.sendAfterTranscription) {
          if (sessionCallbacksRef.current?.onSendAfterTranscription) sessionCallbacksRef.current.onSendAfterTranscription(text, nextIds, session);
          else callbacks.onSendAfterTranscription?.(text, nextIds, session);
        }
      }
      if (!ownsSubmission()) return;
      handingOffRef.current = false;
      if (draft.accountId && !callbacks.onQueueRecording) {
        try { await deleteVoiceDraft(draft.id); } catch (reason) { setDraftStorageError(reason instanceof Error ? reason.message : "语音草稿清理失败。"); }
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
      if (!ownsSubmission()) return;
      handingOffRef.current = false;
      setUploading(false);
      setUploadProgress(null);
      if (openingRecordingRef.current) openingRecordingRef.current.request = undefined;
      interruptedRef.current = false;
      const message = reason instanceof Error ? reason.message : "语音识别失败，请重试。";
      const failed = { ...draft, conversationId: session.conversationId, status: "retryable" as const, retryCount: draft.retryCount + 1, lastError: message, updatedAt: new Date().toISOString() };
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
  }, [changeState, saveDraftRecord]);

  const canSendPending = state === "transcribing" && !uploading && !handingOffRef.current
    && Boolean(activeDraftRef.current && sessionRef.current && !sessionRef.current.pendingPromptId && sessionCallbacksRef.current?.onSendRecording);
  const sendPending = useCallback(() => {
    const draft = activeDraftRef.current;
    const session = sessionRef.current;
    if (!canSendPending || !draft || !session || handingOffRef.current) return;
    handingOffRef.current = true;
    setUploading(true);
    // The new generation owns the composer immediately. A late draft response
    // must not write into the next message or remove the queue-owned recording.
    void submitDraft({ ...draft, sendAfterTranscription: true, updatedAt: new Date().toISOString() }, session);
  }, [canSendPending, submitDraft]);

  const process = useCallback(async (mimeType: string) => {
    release();
    recorderRef.current = null;
    if (discardRef.current) { chunksRef.current = []; sessionRef.current = null; sessionCallbacksRef.current = null; return; }
    const blob = new Blob(chunksRef.current, { type: mimeType });
    chunksRef.current = [];
    if (blob.size === 0) {
      setNotice("");
      setError(interruptedRef.current ? "录音已中断，尚未采集到可恢复的声音。请检查麦克风后重试。" : "没有录到声音，请重试。");
      setUploading(false);
      changeState("idle");
      setElapsed(0);
      sessionRef.current = null;
      sessionCallbacksRef.current = null;
      return;
    }
    const current = optionsRef.current;
    const session = sessionRef.current ?? {
      clientRecordingId: crypto.randomUUID(),
      conversationId: current.conversationId ?? null,
      pendingPromptId: current.pendingPromptId ?? null,
      draftText: draftTextRef.current,
      quoteExcerpt: quoteExcerptRef.current,
      attachmentNames: attachmentNamesRef.current.slice(0, 12),
    };
    const draft: VoiceDraftRecord = {
      id: session.clientRecordingId,
      accountId: current.accountId ?? "",
      scope: current.draftScope ?? "main-composer",
      conversationId: session.conversationId,
      pendingPromptId: session.pendingPromptId ?? null,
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
    await submitDraft(draft, session);
  }, [elapsed, release, submitDraft]);

  const start = useCallback(async () => {
    const current = optionsRef.current;
    if (current.disabled || recorderRef.current || state !== "idle" || pendingDraftRef.current || acquiringRef.current) return;
    setError("");
    setNotice("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError(current.unsupportedMessage ?? "当前浏览器不支持录音。");
      return;
    }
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
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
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
        conversationId: current.conversationId ?? null,
        pendingPromptId: current.pendingPromptId ?? null,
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
      if (current.maxDurationMs && current.maxDurationMs > 0) {
        limitTimerRef.current = window.setTimeout(() => {
          if (recorder.state !== "recording") return;
          plannedStopRef.current = true;
          sendAfterRef.current = false;
          setNotice(current.maxDurationMs === 10 * 60 * 1000 ? "已达到 10 分钟录音上限，正在识别…" : "已达到录音上限，正在识别…");
          if (recorder.state === "recording") recorder.requestData();
          recorder.stop();
          changeState("transcribing");
        }, current.maxDurationMs);
      }
    } catch (reason) {
      if (acquisition !== acquisitionRef.current) return;
      release();
      changeState("idle");
      const denied = reason instanceof DOMException && ["NotAllowedError", "PermissionDeniedError"].includes(reason.name);
      setError(denied ? "请允许浏览器使用麦克风，然后再试一次。" : "无法开始录音，请检查麦克风。");
    } finally {
      if (acquisition === acquisitionRef.current) {
        acquiringRef.current = false;
        setStarting(false);
      }
    }
  }, [changeState, drawWaveform, process, release, state]);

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
    // Freeze text/quote/attachments as they are at Send, not when recording began.
    const current = optionsRef.current;
    if (sessionRef.current && (sessionRef.current.conversationId === (current.conversationId ?? null) || (openingRecordingRef.current && !sessionRef.current.conversationId))
      && (sessionRef.current.pendingPromptId ?? null) === (current.pendingPromptId ?? null)) {
      sessionRef.current = { ...sessionRef.current, draftText: current.draftText, quoteExcerpt: current.quoteExcerpt ?? "", attachmentNames: (current.attachmentNames ?? []).slice(0, 12) };
      sessionCallbacksRef.current = { onUploadRecording: current.onUploadRecording, onQueueRecording: current.onQueueRecording, onTranscript: current.onTranscript, onSendAfterTranscription: current.onSendAfterTranscription, onSendRecording: current.onSendRecording };
    }
    plannedStopRef.current = true;
    sendAfterRef.current = sendAfterTranscription;
    setUploading(true);
    recorderRef.current.requestData();
    recorderRef.current.stop();
    changeState("transcribing");
  }, [changeState, state]);

  const cancel = useCallback(() => {
    if (acquiringRef.current) { acquisitionRef.current += 1; acquiringRef.current = false; setStarting(false); }
    if (state !== "recording") return;
    discardRef.current = true;
    sendAfterRef.current = false;
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    release();
    sessionRef.current = null;
    sessionCallbacksRef.current = null;
    changeState("idle");
    setElapsed(0);
    setNotice("");
  }, [changeState, release, state]);

  const clearTranscriptionIds = useCallback(() => {
    transcriptionIdsRef.current = [];
    setTranscriptionIds([]);
    transcriptionConversationIdRef.current = null;
    setTranscriptionConversationId(null);
    transcriptionPendingPromptIdRef.current = null;
    setTranscriptionPendingPromptId(null);
  }, []);

  const retryPending = useCallback(() => {
    const draft = pendingDraftRef.current;
    if (!draft || state !== "idle") return;
    const retrying = { ...draft, status: "ready" as const, lastError: "", updatedAt: new Date().toISOString() };
    pendingDraftRef.current = retrying;
    activeDraftRef.current = retrying;
    setPendingDraft(retrying);
    setError("");
    setNotice("");
    changeState("transcribing");
    const session: VoiceInputContext = {
      clientRecordingId: retrying.id,
      conversationId: retrying.conversationId,
      pendingPromptId: retrying.pendingPromptId ?? null,
      draftText: retrying.draftText,
      quoteExcerpt: retrying.quoteExcerpt,
      attachmentNames: retrying.attachmentNames,
    };
    if (retrying.accountId) void saveVoiceDraft(retrying).catch((reason) => setDraftStorageError(reason instanceof Error ? reason.message : "本机无法更新语音草稿。"));
    void submitDraft(retrying, session);
  }, [changeState, state, submitDraft]);

  const discardPending = useCallback(() => {
    const draft = pendingDraftRef.current;
    if (!draft) return;
    pendingDraftRef.current = null;
    activeDraftRef.current = null;
    setPendingDraft(null);
    setError("");
    setNotice("");
    if (draft.accountId) void deleteVoiceDraft(draft.id).catch(() => undefined);
  }, []);

  useEffect(() => () => {
    acquisitionRef.current += 1;
    acquiringRef.current = false;
    sendAfterRef.current = false;
    const recorder = recorderRef.current;
    if (recorder?.state === "recording") {
      if (optionsRef.current.persistDraft && !discardRef.current) {
        interruptedRef.current = true;
        plannedStopRef.current = true;
      } else discardRef.current = true;
      recorder.stop();
    }
    release();
  }, [release]);

  return {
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
    retryPending,
    discardPending,
  };
}
