import { setTimeout as wait } from "node:timers/promises";
import { TranscriptionError } from "./transcription-error.js";

// The first request is not a retry. Both dictation providers use the same
// schedule; a delay supplied by the provider is a lower bound.
export const VOICE_RETRY_DELAYS_MS = [10_000, 10_000, 10_000, 10_000, 10_000] as const;
export type VoiceRetryProgress = {
  attempt: number;
  maxAttempts: number;
  phase: "waiting" | "retrying";
  retryAt: number;
};
export type VoiceRetryOptions = {
  signal?: AbortSignal;
  onRetry?: (progress: VoiceRetryProgress) => void;
  retryFrom?: VoiceRetryProgress;
  /** A manual provider change is scoped to one recording. */
  isolatedSwitch?: boolean;
};

function retryAfterMs(headers: Headers | undefined, now: number) {
  const value = headers?.get("retry-after")?.trim();
  if (!value) return 0;
  const ms = /^\d+(\.\d+)?$/.test(value) ? Math.ceil(Number(value) * 1000) : Date.parse(value) - now;
  return Number.isNaN(ms) ? 0 : Math.max(0, ms);
}

export function isContentRejection(code: unknown, type?: unknown) {
  return [code, type].some(value => typeof value === "string" &&
    /content[_-]?(filter|policy|inspection)|policy[_-]?violation|safety|data[_-]?inspection|inappropriate|moderation|refusal/i.test(value));
}

export function contentRejection() {
  return new TranscriptionError("语音服务未接受这段内容，请检查录音后再试。", 422, false);
}

export class VoiceRetrySchedule {
  constructor(private readonly delays: readonly number[], private readonly deadline: number,
    private readonly options: VoiceRetryOptions) {}

  // An interrupted in-flight retry may have reached the provider. Charge it
  // to this round. A pending countdown only waits the time still outstanding.
  async start(): Promise<number> {
    const saved = this.options.retryFrom;
    this.options.signal?.throwIfAborted();
    if (!saved) return 0;
    const attempt = saved.attempt + (saved.phase === "retrying" ? 1 : 0);
    if (Number.isSafeInteger(attempt) && attempt >= 1 && attempt <= saved.maxAttempts &&
        attempt <= this.delays.length && Number.isSafeInteger(saved.retryAt)) {
      const at = saved.phase === "waiting" ? saved.retryAt : Date.now() + this.delays[attempt - 1]!;
      if (at < this.deadline) {
        await this.perform(attempt, at, saved.phase === "waiting");
        return attempt;
      }
    }
    throw new TranscriptionError("上次转录中断，自动重试已结束。录音已保留，请手动重试。", 503);
  }

  async next(attempt: number, headers?: Headers, onWait?: (delayMs: number) => void): Promise<boolean> {
    this.options.signal?.throwIfAborted();
    const delay = this.delays[attempt];
    if (delay === undefined || headers?.get("x-should-retry")?.trim().toLowerCase() === "false") return false;
    const now = Date.now();
    const delayMs = Math.max(delay, retryAfterMs(headers, now));
    if (now + delayMs >= this.deadline) return false;
    onWait?.(delayMs);
    await this.perform(attempt + 1, now + delayMs, false);
    return true;
  }

  exhausted(attempt: number, failure: TranscriptionError): TranscriptionError {
    if (this.delays.length !== VOICE_RETRY_DELAYS_MS.length || attempt < this.delays.length) return failure;
    return new TranscriptionError(`已自动重试 ${attempt} 次，仍未转录成功。` + failure.message, failure.status, failure.canSwitch);
  }

  private async perform(attempt: number, retryAt: number, resumingWait: boolean): Promise<void> {
    const { signal, onRetry } = this.options;
    signal?.throwIfAborted();
    const progress = { attempt, maxAttempts: this.delays.length, retryAt };
    if (!resumingWait) onRetry?.({ ...progress, phase: "waiting" });
    const remaining = retryAt - Date.now();
    if (remaining > 0) await wait(remaining, undefined, { signal });
    signal?.throwIfAborted();
    if (Date.now() >= this.deadline) throw new TranscriptionError("语音重试超时，录音已保留，请手动重试。", 503);
    onRetry?.({ ...progress, phase: "retrying" });
    signal?.throwIfAborted();
  }
}
