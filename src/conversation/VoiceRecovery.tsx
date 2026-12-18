import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, CircleAlert, LoaderCircle, RefreshCw, Trash2, X } from "lucide-react";
import { api, type PendingPrompt, type TranscriptionProvider, type VoiceRetryProgress } from "../api";

const cloudNames = { openai: "OpenAI", dashscope: "阿里云" };
export type RetryVoice = (prompt: PendingPrompt, provider?: TranscriptionProvider) => Promise<void>;

export function retryLabel(retry: VoiceRetryProgress, now: number): string {
  const seconds = Math.max(0, Math.ceil((retry.retryAt - now) / 1000));
  const phase = retry.phase === "retrying" ? "正在重试" : seconds > 0 ? `${seconds} 秒后重试` : "即将重试";
  return `正在转录（上次失败，${phase} ${retry.attempt}/${retry.maxAttempts}）`;
}

export function VoiceTranscriptionStatus({ retry, clipProgress, label = "正在转录…", className = "voice-transcribing" }: {
  clipProgress?: {completed:number;total:number} | null; retry?: VoiceRetryProgress | null; label?: string; className?: string;
}) {
  const [, setNow] = useState(Date.now);
  const until = retry?.phase === "waiting" ? retry.retryAt : 0;
  useEffect(() => {
    if (!until) return;
    let timer: number | undefined;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      if (current < until) timer = window.setTimeout(tick, Math.min(1000, until - current));
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [until]);
  return <span className={`${className}${retry ? " voice-auto-retry" : ""}`} role="status" aria-atomic="true">
    <LoaderCircle className="spin" size="1em" aria-hidden="true" />
    {retry ? retryLabel(retry, Date.now()) : label}{clipProgress && clipProgress.total > 1 && clipProgress.completed < clipProgress.total && '（已完成 ' + clipProgress.completed + '/' + clipProgress.total + '）'}
  </span>;
}

// Loading the choices is read-only. Neither opening nor closing this dialog
// sends the recording, and no change is written to the account settings.
function VoiceModelDialog({ target, onConfirm, onClose, disabled }: {
  target: TranscriptionProvider; onConfirm: () => void; onClose: () => void; disabled: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  const [availability, setAvailability] = useState<"loading" | "available" | "unavailable" | "error">("loading");
  useEffect(() => {
    const element = dialog.current!;
    const controller = new AbortController();
    element.showModal();
    api.transcriptionProvider(controller.signal).then(({ available }) => {
      if (!controller.signal.aborted) setAvailability(available?.includes(target) ? "available" : "unavailable");
    }).catch(() => { if (!controller.signal.aborted) setAvailability("error"); });
    return () => { controller.abort(); element.close(); };
  }, [target]);
  const name = cloudNames[target];
  return createPortal(<dialog ref={dialog} className="voice-model-dialog ui-dialog"
    aria-labelledby={title} aria-describedby={description} onCancel={onClose}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div>
      <header>
        <h2 id={title} className="dialog-title">切换转录模型</h2>
        <button type="button" className="voice-dismiss" onClick={onClose} aria-label="关闭切换模型"><X size={18} /></button>
      </header>
      <p id={description}>这次只将这段录音发给<strong>{name}</strong>转录。不会发送附件或其他会话内容，也不会更改默认设置。</p>
      {availability !== "available" && <p className="dialog-description" role="status">
        {availability === "loading" ? "正在核对可用模型…" : availability === "error"
          ? "暂时无法核对可用模型，请稍后重试。" : `${name}当前不可用，录音已保留。`}
      </p>}
      <footer>
        <button type="button" onClick={onClose}>取消</button>
        <button type="button" className="voice-primary" disabled={disabled || availability !== "available"} onClick={onConfirm}>
          用{name}重试
        </button>
      </footer>
    </div>
  </dialog>, document.body);
}

export function VoiceRecoveryCard({ error, provider, canSwitch, disabled = false, onRetry, onDiscard, title, local }: {
  error?: string | null; provider?: TranscriptionProvider | null; canSwitch?: boolean | number; disabled?: boolean;
  onRetry: (provider?: TranscriptionProvider) => Promise<void> | void; onDiscard?: () => void; title: string; local?: boolean;
}) {
  const [choosing, setChoosing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState("");
  const submittingRef = useRef(false);
  const busy = disabled || submitting;
  const alternative = provider === "openai" ? "dashscope" : provider === "dashscope" ? "openai" : null;
  const switchable = alternative && canSwitch !== false && canSwitch !== 0;
  const submit = async (selected?: TranscriptionProvider) => {
    if (disabled || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setFailure("");
    setChoosing(false);
    try { await onRetry(selected); }
    catch (reason) { setFailure(reason instanceof Error ? reason.message : "重试未能提交，请稍后再试。"); }
    finally { submittingRef.current = false; setSubmitting(false); }
  };
  return <span className="voice-recovery">
    <span className="voice-recovery-info" role="status">
      <strong><CircleAlert size={16} aria-hidden="true" />{title}{!/(?:音频|录音)已保留/.test(failure || error || "") && "，录音已保留"}</strong>
      {(failure || error) && <span>{failure || error}</span>}
    </span>
    <span className="voice-recovery-actions">
      <button type="button" className="voice-primary" aria-label={local ? "重试识别语音" : "重试识别"} disabled={busy} onClick={() => void submit()}>
        {submitting ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}重试
      </button>
      {switchable && <button type="button" disabled={busy} aria-haspopup="dialog" onClick={() => setChoosing(true)}>
        <ArrowLeftRight size={16} />切换模型
      </button>}
      {onDiscard && <button type="button" className="voice-discard" aria-label="删除保留的语音" title="删除保留的语音"
        disabled={busy} onClick={onDiscard}><Trash2 size={16} /></button>}
    </span>
    {switchable && choosing && <VoiceModelDialog key={alternative} target={alternative} disabled={busy}
      onClose={() => setChoosing(false)} onConfirm={() => void submit(alternative)} />}
  </span>;
}

export function PendingVoiceStatus({ prompt, disabled, onRetry, waiting = false, onDiscard }: {
  prompt: PendingPrompt; disabled: boolean; onRetry: RetryVoice; waiting?: boolean; onDiscard?: () => void;
}) {
  const voice = prompt.voiceSubmission!;
  const action = voice.steer_state ? "引导" : "发送";
  if (voice.state === "failed") return <VoiceRecoveryCard key={`${voice.id}:${voice.retryVersion}`}
    title="转录失败" error={voice.error} provider={voice.provider}
    canSwitch={voice.retryVersion !== undefined && voice.canSwitch !== false && voice.canSwitch !== 0}
    disabled={disabled} onDiscard={onDiscard} onRetry={provider => onRetry(prompt, provider)} />;
  if (voice.steer_state === "failed") return <span className="pending-voice-status failed" role="status">
    <span className="pending-voice-caption"><CircleAlert size={12} />{action}未确认</span>
    <span className="pending-voice-error">{voice.steer_action === "insert"
      ? "旧版请求已保留，请核对本会话后再决定是否重新引导。"
      : voice.steer_error || "内容已保留，请先核对本会话。"}</span>
  </span>;
  const label = prompt.steer_continuation ? "已保留，等待本任务继续"
    : voice.steer_state === "requested" ? (voice.state === "completed" ? (waiting ? "已转录，等待前序" : "等待引导") : "等待引导 · 正在转录")
    : voice.steer_state === "sending" ? `正在${action}`
    : voice.state === "completed" ? (waiting ? "已转录，等待前序" : `已转录，等待${action}`) : "正在转录";
  return <VoiceTranscriptionStatus className="pending-voice-status" clipProgress={voice.state === "processing" || voice.state === "queued" ? voice.clipProgress : null}
    retry={voice.state === "queued" || voice.state === "processing" ? voice.retry : null} label={label} />;
}
