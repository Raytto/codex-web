// Browser permission/capture state is independent of the websocket's state.
// Silence is valid capture; only a missing frame or an OS signal opens a gap.
export class VoiceCaptureHealth {
  lastFrame = 0;
  gapSince: number | null = null;
  constructor(private readonly gap: (since: number, reason: string) => void,
    private readonly restored: (since: number, until: number) => void) {}
  reset(now: number, pendingGap: number | null = null) { this.lastFrame = now; this.gapSince = pendingGap; }
  interrupt(now: number, reason: string) {
    if (this.gapSince !== null) return;
    this.gapSince = Math.min(this.lastFrame, now);
    this.gap(this.gapSince, reason);
  }
  check(now: number) { if (now - this.lastFrame > 2000) this.interrupt(now, 'capture_missing'); }
  frame(now: number, healthy: boolean) {
    this.check(now);
    this.lastFrame = now;
    if (healthy && this.gapSince !== null) {
      const since = this.gapSince; this.gapSince = null; this.restored(since, now);
    }
  }
}

type AudioSession = EventTarget & { type: string; state?: string };
export function useCallAudioSession(nav: {audioSession?: AudioSession}, interrupted: () => void): () => void {
  const session = nav.audioSession;
  if (!session) return () => {};
  const previous = session.type;
  const change = () => { if (session.state === 'interrupted') interrupted(); };
  try { session.type = 'play-and-record'; session.addEventListener('statechange', change); }
  catch { return () => {}; }
  return () => {
    session.removeEventListener('statechange', change);
    // Do not overwrite a later owner's change to the audio session.
    try { if (session.type === 'play-and-record') session.type = previous; } catch { /* optional API */ }
  };
}
