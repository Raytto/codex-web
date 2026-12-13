import { useEffect, useRef, useState } from "react";
import { ArrowLeft, AudioLines, Check } from "lucide-react";
import type { TranscriptionProvider } from "../server/transcription-config";
import { api } from "./api";

export function TranscriptionProviderDialog({ onBack }: { onBack: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [provider, setProvider] = useState<TranscriptionProvider>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const controller = new AbortController();
    api.transcriptionProvider(controller.signal)
      .then(result => setProvider(result.provider))
      .catch(() => { if (!controller.signal.aborted) setError("读取失败，请返回后重新打开语音识别。"); });
    return () => { controller.abort(); element.close(); };
  }, []);

  async function choose(next: TranscriptionProvider) {
    if (saving || provider === next) return;
    setSaving(true);
    setError("");
    try { setProvider((await api.updateTranscriptionProvider(next)).provider); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "语音识别设置保存失败。"); }
    finally { setSaving(false); }
  }

  return <dialog ref={dialog} className="project-dialog-backdrop display-settings-backdrop transcription-backdrop"
    aria-labelledby="transcription-title" onCancel={event => { event.preventDefault(); if (!saving) onBack(); }}
    onClick={event => { if (event.target === event.currentTarget && !saving) onBack(); }}>
    <div className="project-dialog display-settings-dialog ui-dialog transcription-dialog">
      <header>
        <div><AudioLines size={20} /><h2 id="transcription-title">语音识别</h2></div>
        <button autoFocus type="button" disabled={saving} onClick={onBack} aria-label="返回个人设置"><ArrowLeft size={18} /></button>
      </header>
      <div className="display-settings-body">
        <div className="display-settings-theme-options transcription-options" role="group" aria-label="识别服务" aria-busy={saving}>
          {(["openai", "dashscope"] as const).map(value => <button key={value} type="button"
            aria-pressed={provider === value} disabled={!provider || saving} onClick={() => void choose(value)}>
            {provider === value && <Check size={16} aria-hidden="true" />}
            {value === "openai" ? "OpenAI" : "阿里云"}
          </button>)}
        </div>
        {error ? <div role="alert">{error}</div> :
          (saving || !provider) && <div role="status">{saving ? "正在保存…" : "正在读取…"}</div>}
      </div>
    </div>
  </dialog>;
}
