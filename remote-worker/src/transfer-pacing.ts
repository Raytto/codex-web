import { setTimeout as sleep } from "node:timers/promises";
import { TransferError } from "./transfer-errors.js";

// One gateway and one IP-based budget per Worker process. The gateway allows
// 120/min, burst 24, and 8 connections. Keep space for other clients on the IP.
const INTERVAL = 550;
const BURST = 6;
const MAX_WAIT = 60_000;

// A different transfer got a 429. No request has been made for this slot, so
// defer its offer without consuming one of its automatic attempts.
export class SharedCooldown extends TransferError {
  constructor(remaining: number) { super("HTTP_429", "upload", true, 0, remaining); }
}

type Request = { signal?: AbortSignal; stage: "upload" | "download"; durable?: boolean };

export class TransferPacer {
  private next = -Infinity;
  private blockedUntil = 0;
  private active = 0;

  constructor(private readonly now = Date.now,
    private readonly pause: (ms: number, signal?: AbortSignal) => Promise<void> = (ms, signal) => sleep(ms, undefined, { signal })) {}

  get remaining(): number { return Math.max(0, this.blockedUntil - this.now()); }

  coolFor(ms: number): void {
    if (ms <= 0) return;
    this.blockedUntil = Math.max(this.blockedUntil, this.now() + ms);
    // Start again with a single request, even after a long Retry-After.
    this.next = Math.max(this.next, this.blockedUntil);
  }

  async run<T>({ stage, signal, durable }: Request, send: () => Promise<T>): Promise<T> {
    const deadline = this.now() + MAX_WAIT;
    for (;;) {
      signal?.throwIfAborted();
      const now = this.now();
      // Recheck on every wake. A concurrent response may have moved the
      // deadline while this request was waiting for an ordinary token.
      if (durable && this.blockedUntil > now) throw new SharedCooldown(this.blockedUntil - now);
      const due = Math.max(this.next, now - (BURST - 1) * INTERVAL, this.active < BURST ? -Infinity : now + 250);
      if (due <= now) {
        this.next = due + INTERVAL;
        this.active++;
        break;
      }
      if (due > deadline) throw new TransferError("TRANSFER_BUSY", stage, true, 0, due - now);
      await this.pause(due - now, signal);
    }
    try {
      return await send();
    } catch (error) {
      if (error instanceof TransferError && error.code === "HTTP_429" && error.retryable) {
        this.coolFor(Math.max(2_000, error.retryAfterMs));
      }
      throw error;
    } finally {
      this.active--;
    }
  }
}
