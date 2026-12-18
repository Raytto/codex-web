import { useEffect } from "react";
import { Check, LoaderCircle, Mic, Square, X } from "lucide-react";
import { useVoiceInput, formatVoiceDuration, type UseVoiceInputOptions } from "./useVoiceInput";
import type { ConversationVoiceState } from "./conversation-types";
import { VoiceRecoveryCard, VoiceTranscriptionStatus } from "./VoiceRecovery";

export type ConversationVoiceInputProps = Omit<UseVoiceInputOptions, "onTranscript" | "onSendAfterTranscription"> & {
  onTranscript: NonNullable<UseVoiceInputOptions["onTranscript"]>;
  onSendAfterTranscription?: UseVoiceInputOptions["onSendAfterTranscription"];
  onStateChange?: (state: ConversationVoiceState) => void;
  className?: string;
  panelClassName?: string;
  controlClassName?: string;
  micClassName?: string;
  compact?: boolean;
};

export function ConversationVoicePanel({ voice, className, panelClassName, controlClassName, micClassName, compact, micDisabled, onStart, onStateChange }: {
  voice: ReturnType<typeof useVoiceInput>;
  className?: string;
  panelClassName?: string;
  controlClassName?: string;
  micClassName?: string;
  compact?: boolean;
  micDisabled?: boolean;
  onStart?: () => void;
  onStateChange?: (state: ConversationVoiceState) => void;
}) {
  const state = voice.state;
  const progress = voice.clipProgress;
  const count = progress && progress.total > 1 && progress.completed < progress.total
    ? <span className="voice-clip-progress" role="status" aria-label={`语音识别进度 ${progress.completed}/${progress.total}`}>{progress.completed}/{progress.total}</span>
    : null;
  const retryShowsError = state === "idle" && voice.pendingDraft?.lastError === voice.error;
  const readerVariant = [className, panelClassName, controlClassName, micClassName].some((value) => value?.includes("reader-ask"));
  useEffect(() => { onStateChange?.(state); }, [onStateChange, state]);
  return <>
    {state !== "idle" && <div className={`voice-panel ${compact ? "conversation-voice-panel" : ""} ${className ?? ""} ${panelClassName ?? ""} ${state}`}>
      {state === "recording" ? <>
        <button type="button" className="voice-cancel" onClick={voice.cancel} aria-label="取消录音" title="取消录音"><X size={15} /></button>
        <canvas ref={voice.waveformRef} aria-label="实时音量波形" />
        {count}<time>{formatVoiceDuration(voice.elapsed)}</time>
        <button type="button" className="voice-stop" onClick={() => voice.finish(false)} aria-label="停止录音并识别" title="停止并转成文字"><Square size={12} fill="currentColor" /></button>
      </> : !voice.uploading && voice.pendingDraft?.scope === "main-composer"
        ? <VoiceTranscriptionStatus retry={voice.retry} clipProgress={progress} />
        : <><LoaderCircle className="spin" size={17} />{count}<span>语音消息（{voice.uploading
        ? voice.uploadProgress === 100 ? "已上传 100%，正在确认…"
          : voice.uploadProgress === null ? "正在上传…" : `正在上传 ${voice.uploadProgress}%`
        : "正在识别…"}）</span></>}
    </div>}
    <div className={`conversation-voice-wrap ${className ?? ""} ${controlClassName ?? ""}`}>
      {voice.draftRestoring && <span className="voice-draft-restoring" role="status" aria-live="polite"><LoaderCircle className="spin" size={13} />正在恢复未发送语音…</span>}
      {voice.pendingDraft && state === "idle" && <VoiceRecoveryCard local key={voice.pendingDraft.id} title="语音未发送"
          error={voice.pendingDraft.scope === "reader-ask"
            ? `${voice.pendingDraft.lastError} 关闭问答后将不再保留录音。`
            : voice.pendingDraft.lastError}
          provider={voice.pendingDraft.lastProvider}
          canSwitch={voice.pendingDraft.canSwitch === true} disabled={micDisabled || voice.draftRestoring}
          onRetry={voice.retryPending} onDiscard={voice.discardPending} />}
      {voice.draftStorageError && <span className="voice-draft-storage-error" role="alert">{voice.draftStorageError}</span>}
      {voice.notice && <span className="voice-notice" role="status" aria-live="polite"><Check size={13} />{voice.notice}</span>}
      {voice.error && !retryShowsError && <span className={`voice-error ${readerVariant ? "reader-ask-error" : ""}`} role="alert"><span>{voice.error}</span><button type="button" onClick={voice.clearError} aria-label="关闭语音错误"><X size={13} /></button></span>}
      {onStart && voice.canStart && <button type="button" className={`mic-button ${micClassName ?? ""} ${className ?? ""}`} onClick={onStart} disabled={micDisabled} aria-label="语音输入" title="语音输入"><Mic size={18} /></button>}
    </div>
  </>;
}

export function ConversationVoiceInput({ onStateChange, className, panelClassName, controlClassName, micClassName, compact, ...options }: ConversationVoiceInputProps) {
  const voice = useVoiceInput({ ...options, onTranscript: options.onTranscript, onSendAfterTranscription: options.onSendAfterTranscription });
  return <ConversationVoicePanel voice={voice} className={className} panelClassName={panelClassName} controlClassName={controlClassName} micClassName={micClassName} compact={compact} micDisabled={options.disabled} onStart={() => void voice.start()} onStateChange={onStateChange} />;
}
