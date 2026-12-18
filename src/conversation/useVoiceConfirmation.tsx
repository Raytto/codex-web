import { useEffect, useRef, useState } from "react";
import type { VoiceInputController } from "./useVoiceInput";

// A confirmation is valid for this editor and this batch only. Typed changes
// call cancel() from the form's change capture. Ordered ASR appends don't fire
// DOM change events and are included in the eventual submit.
export function useVoiceConfirmation(voice: VoiceInputController, scope: string, disabled: boolean, valid: boolean, submit: () => void) {
  const intent = useRef<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const pending = voice.hasPendingTranscription || voice.state === "transcribing";
  const blocked = disabled || voice.starting || voice.draftRestoring || voice.state === "recording"
    || (!pending && Boolean(voice.pendingDraft));
  const canConfirm = !waiting && !blocked && (pending ? !voice.error : valid);
  function cancel() {
    intent.current = null;
    setWaiting(false);
  }
  function confirm() {
    if (!canConfirm || intent.current !== null) return;
    if (!pending) { submit(); return; }
    intent.current = scope;
    setWaiting(true);
  }
  useEffect(() => {
    if (intent.current === null) return;
    if (intent.current !== scope || blocked || voice.error) { cancel(); return; }
    if (pending || voice.uploading) return;
    cancel();
    if (valid) submit();
  });
  return { waiting, canConfirm, confirm, cancel };
}

export function VoiceConfirmationNotice({ action, cancel }: { action: "发送" | "保存"; cancel: () => void }) {
  return <div className="voice-confirmation-notice" role="status">
    <span>语音补齐后自动{action}，继续编辑会取消本次确认。</span>
    <button type="button" onClick={cancel}>取消{action}</button>
  </div>;
}
