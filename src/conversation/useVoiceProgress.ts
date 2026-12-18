import { useEffect, useState } from "react";
import { api, type VoiceRetryProgress } from "../api";

// Only direct dictation owns a long-running upload response. A queued message
// receives its progress from the existing conversation events and refresh.
export function useVoiceProgress(recordingId: string | null) {
  const [progress, setProgress] = useState<{ id: string; retry: VoiceRetryProgress } | null>(null);
  useEffect(() => {
    setProgress(null);
    if (!recordingId) return;
    let timer: number | undefined;
    let pending = false;
    const controller = new AbortController();
    const poll = async () => {
      if (controller.signal.aborted || pending || document.hidden || !navigator.onLine) return;
      window.clearTimeout(timer);
      pending = true;
      try {
        const result = await api.transcriptionProgress(recordingId, controller.signal);
        if (controller.signal.aborted) return;
        setProgress(result.state === "processing" && result.retry ? { id: recordingId, retry: result.retry } : null);
        if (result.state === "succeeded" || result.state === "failed") {
          controller.abort();
          return;
        }
      } catch { /* The upload response owns success and failure. Never replay audio here. */ }
      finally { pending = false; }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 2500);
    };
    timer = window.setTimeout(poll, 2000);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("online", poll);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("online", poll);
    };
  }, [recordingId]);
  return progress?.id === recordingId ? progress.retry : null;
}
