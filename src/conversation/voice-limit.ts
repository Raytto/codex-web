export const VOICE_INPUT_LIMIT_MS = 20 * 60_000;

// A 64 kb/s target leaves ample room for container overhead within the
// existing 30 MiB upload budget. Older recorders may only accept a MIME hint.
export function createVoiceRecorder(stream: MediaStream, mimeType: string): MediaRecorder {
  const mime = mimeType ? { mimeType } : undefined;
  try { return new MediaRecorder(stream, { ...mime, audioBitsPerSecond: 64_000 }); }
  catch { return new MediaRecorder(stream, mime); }
}

export function stopVoiceRecorder(recorder: Pick<MediaRecorder, "state" | "requestData" | "stop">) {
  if (recorder.state !== "recording") return;
  // stop() flushes the final chunk even if the optional requestData fails.
  try { recorder.requestData(); } catch {}
  if (recorder.state === "recording") recorder.stop();
}

export function scheduleVoiceLimit(recorder: Pick<MediaRecorder, "state" | "requestData" | "stop">,
  limitMs: number, beforeStop: (notice: string) => void,
  schedule: (callback: () => void, ms: number) => number = (callback, ms) => window.setTimeout(callback, ms)) {
  return schedule(() => {
    if (recorder.state !== "recording") return;
    beforeStop(limitMs === VOICE_INPUT_LIMIT_MS ? "已达到 20 分钟录音上限，正在识别…" : "已达到录音上限，正在识别…");
    stopVoiceRecorder(recorder);
  }, limitMs);
}
