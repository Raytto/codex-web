/** Successful end-to-end samples are conservative, not pure inference speed.
 * Keep a fallback floor because failed/censored requests are absent from history. */
export type TranscriptionSpeedSample = { audioSeconds: number; elapsedMs: number };
export type TranscriptionBudget = { attemptMs: number; totalMs: number; audioSeconds: number; samples: number; rate: number; redundancy: number };
export function transcriptionBudget(audioSeconds: number, samples: readonly TranscriptionSpeedSample[], minimumMs: number, retryDelays: readonly number[]): TranscriptionBudget {
  const bucket = (seconds: number) => seconds < 30 ? 0 : seconds < 120 ? 1 : 2;
  const rates = samples.filter(s => Number.isFinite(s.audioSeconds) && s.audioSeconds > 0 && Number.isFinite(s.elapsedMs) && s.elapsedMs > 0 && bucket(s.audioSeconds) === bucket(audioSeconds))
    .map(s => s.elapsedMs / 1000 / s.audioSeconds).sort((a,b) => a-b);
  const rate = Math.max(1.6, rates.length >= 8 ? rates[Math.ceil(rates.length * .95)-1]! : 1.6);
  const redundancy = 1.75;
  const attemptMs = Math.ceil(Math.min(30 * 60_000, Math.max(minimumMs, (15 + Math.max(0, audioSeconds) * rate) * 1000 * redundancy)));
  return { attemptMs, totalMs: attemptMs * (retryDelays.length + 1) + retryDelays.reduce((a,b)=>a+b,0), audioSeconds, samples: rates.length, rate, redundancy };
}
