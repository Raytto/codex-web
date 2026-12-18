import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { SharedCooldown, TransferPacer } from "./transfer-pacing.js";
import { mimeType, uploadFile } from "./file-upload.js";
import { isPersistableWorkerMessage } from "./protocol-validation.js";
import { RESULT_LIFETIME_MS, type ResultControl, type ResultManifest, type ResultOffer, type ResultProgress } from "./result-wire.js";
import { classifyTransferError, responseError, RETRY_DELAYS_MS, retryDelayMs, TransferError } from "./transfer-errors.js";
import { REMOTE_TRANSFER_MAX_FILES_PER_JOB, REMOTE_TRANSFER_MAX_FILE_BYTES, REMOTE_TRANSFER_MAX_TOTAL_BYTES_PER_JOB } from "./transfer-policy.js";

type SavedResult = {
  workerId: string; origin: string; jobId: string; deliveryId: string;
  createdAt: number; sealed: boolean; manifest: ResultManifest;
};
type Pending = {
  saved: SavedResult; progress: ResultProgress; offered?: boolean;
  active?: AbortController; timer?: ReturnType<typeof setTimeout>;
};
type Options = {
  stateRoot: string; serverHttpUrl: string; workerId: string;
  send: (offer: ResultOffer) => void; retain?: (offer: ResultOffer) => void; log: (message: string) => void;
  upload?: typeof uploadFile; now?: () => number; pacer?: TransferPacer;
};
const INITIAL: ResultProgress = { state: "ready", attempt: 0, generation: 0, retryAt: 0 };
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const MAX_OUTSTANDING_BYTES = 16 * 1024 ** 3;

function save(file: string, value: unknown): void {
  const temporary = file + "." + crypto.randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { encoding: "utf8", flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

function read(file: string): unknown {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 9 * 1024 ** 2) throw new Error("invalid result record");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function sameFile(a: fs.Stats, b: fs.Stats): boolean {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino
    && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

// The execution directory can be cleared as soon as capture returns. Only the
// authenticated Worker connection can obtain a new transient HTTP grant.
export class ResultDelivery {
  private readonly root: string;
  private readonly pending = new Map<string, Pending>();
  private readonly now: () => number;
  private online = false;
  private epoch = 0;
  private reserved = 0;
  private readonly snapshots = new Set<string>();
  private readonly pacer: TransferPacer;
  private readonly queued = new Set<string>();

  constructor(private readonly options: Options) {
    this.root = path.join(options.stateRoot, "result-delivery-v1");
    this.now = options.now ?? Date.now;
    this.pacer = options.pacer ?? new TransferPacer();
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(this.root).isSymbolicLink()) throw new Error("结果目录必须是普通文件夹");
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
      const dir = this.dir(entry.name);
      try {
        const saved = read(path.join(dir, "manifest.json")) as SavedResult;
        if (saved.jobId !== entry.name || saved.workerId !== options.workerId || saved.origin !== this.origin()
          || !Number.isSafeInteger(saved.createdAt)) continue;
        if (saved.createdAt + RESULT_LIFETIME_MS <= this.now()) { this.remove(entry.name); continue; }
        const progressPath = path.join(dir, "progress.json");
        const progress = fs.existsSync(progressPath) ? read(progressPath) as ResultProgress : { ...INITIAL };
        if (!isPersistableWorkerMessage({ type: "result_offer", jobId: saved.jobId, deliveryId: saved.deliveryId,
          manifest: saved.manifest, progress })) throw new Error("invalid delivery");
        // A crash during the initial scan must never turn a partial list into success.
        if (saved.sealed !== true && !["blocked", "missing"].includes(progress.state)) {
          progress.state = "blocked";
          progress.diagnostic = { stage: "snapshot", code: "SNAPSHOT_INTERRUPTED", bytes: 0, elapsedMs: 0, requestId: crypto.randomUUID() };
        }
        if (progress.diagnostic?.code === "HTTP_429") this.pacer.coolFor(progress.retryAt - this.now());
        this.pending.set(saved.jobId, { saved, progress });
        this.reserved += saved.manifest.files.reduce((n, f) => n + f.size, 0);
      } catch {
        options.log("结果保全记录无法核验，已隔离 " + entry.name);
        if (fs.lstatSync(dir).mtimeMs + RESULT_LIFETIME_MS <= this.now()) this.remove(entry.name);
      }
    }
  }

  private origin(): string {
    const url = new URL(this.options.serverHttpUrl);
    return url.origin + url.pathname;
  }
  private dir(jobId: string): string {
    if (!UUID.test(jobId)) throw new Error("invalid job id");
    return path.join(this.root, jobId);
  }
  private file(jobId: string, slot: number): string { return path.join(this.dir(jobId), slot + ".bin"); }
  get activeCount(): number { return [...this.pending.values()].filter(p => p.active).length; }
  has(jobId: string): boolean { return this.pending.has(jobId); }

  async capture(jobId: string, deliveryId: string, finalResponse: string, signal: AbortSignal,
    collect: (take: (file: string, name: string) => Promise<void>) => Promise<ResultManifest["omittedArtifacts"]>): Promise<void> {
    if (this.pending.has(jobId) || this.snapshots.has(jobId)) return;
    signal.throwIfAborted();
    this.snapshots.add(jobId);
    try {
      if (this.pending.size + this.snapshots.size > 64) throw new TransferError("CAPACITY", "snapshot", false);
      await this.snapshot(jobId, deliveryId, finalResponse, signal, collect);
    } catch (error) {
      signal.throwIfAborted();
      // The model has already finished, even if the local disk filled before
      // the first manifest write. Preserve the text via the regular outbox.
      // Do not claim that the (unsealed) attachment set was empty or complete.
      const failure = classifyTransferError(error, "snapshot");
      const diagnostic = { code: failure.code, stage: "snapshot" as const, elapsedMs: 0, bytes: 0, requestId: crypto.randomUUID() };
      this.options.log(JSON.stringify({ event: "result_snapshot", jobId, ...diagnostic }));
      (this.options.retain ?? this.options.send)({ type: "result_offer", jobId, deliveryId,
        progress: { ...INITIAL, state: "blocked", diagnostic }, manifest: { finalResponse, omittedArtifacts: [], files: [] } });
    } finally { this.snapshots.delete(jobId); }
  }

  private async snapshot(jobId: string, deliveryId: string, finalResponse: string, signal: AbortSignal,
    collect: (take: (file: string, name: string) => Promise<void>) => Promise<ResultManifest["omittedArtifacts"]>): Promise<void> {
    const dir = this.dir(jobId);
    fs.mkdirSync(dir, { mode: 0o700 });
    const saved: SavedResult = {
      jobId, deliveryId, createdAt: this.now(), workerId: this.options.workerId, origin: this.origin(),
      sealed: false, manifest: { finalResponse, omittedArtifacts: [], files: [] },
    };
    const item: Pending = { saved, progress: { ...INITIAL } };
    save(path.join(dir, "manifest.json"), saved);
    const files = saved.manifest.files;
    let bytes = 0;
    try {
      saved.manifest.omittedArtifacts = await collect(async (source, name) => {
        signal.throwIfAborted();
        const stat = await fs.promises.lstat(source);
        if (!stat.isFile() || stat.isSymbolicLink() || (await fs.promises.realpath(source)) !== source)
          throw new TransferError("SOURCE_CHANGED", "snapshot", false);
        if (files.length >= REMOTE_TRANSFER_MAX_FILES_PER_JOB || stat.size > REMOTE_TRANSFER_MAX_FILE_BYTES
          || bytes + stat.size > REMOTE_TRANSFER_MAX_TOTAL_BYTES_PER_JOB || this.reserved + stat.size > MAX_OUTSTANDING_BYTES)
          throw new TransferError("CAPACITY", "snapshot", false);
        const dest = this.file(jobId, files.length);
        const hash = crypto.createHash("sha256");
        let copied = 0;
        this.reserved += stat.size;
        try {
          const copy = new Transform({ transform(chunk: Buffer, _encoding, callback) {
            copied += chunk.length;
            if (copied > stat.size) { callback(new TransferError("SOURCE_CHANGED", "snapshot", false)); return; }
            hash.update(chunk); callback(null, chunk);
          } });
          await pipeline(fs.createReadStream(source), copy, fs.createWriteStream(dest, { flags: "wx", mode: 0o600, flush: true }), { signal });
          if (copied !== stat.size || !sameFile(stat, await fs.promises.lstat(source))) throw new TransferError("SOURCE_CHANGED", "snapshot", false);
          files.push({ name, size: stat.size, sha256: hash.digest("hex"), mimeType: mimeType(name) });
          bytes += stat.size;
        } catch (error) {
          this.reserved -= stat.size; await fs.promises.rm(dest, { force: true }); throw error;
        }
      });
    } catch (error) {
      if (signal.aborted) { this.reserved -= bytes; this.remove(jobId); signal.throwIfAborted(); }
      const failure = classifyTransferError(error, "snapshot");
      item.progress.state = failure.code === "SOURCE_MISSING" ? "missing" : "blocked";
      item.progress.diagnostic = { code: failure.code, stage: "snapshot", elapsedMs: this.now() - saved.createdAt, bytes: 0, requestId: crypto.randomUUID() };
      this.persist(item);
    }
    saved.sealed = item.progress.state === "ready";
    save(path.join(dir, "manifest.json"), saved);
    this.pending.set(jobId, item);
    this.offer(item);
  }

  connect(): void {
    this.online = true;
    for (const item of this.pending.values()) { item.offered = false; this.offer(item); }
  }
  disconnect(): void {
    this.online = false;
    this.epoch++;
    this.queued.clear();
    // A healthy HTTP transfer can finish while the WebSocket reconnects.
    for (const item of this.pending.values()) item.offered = false;
  }
  tick(): void {
    for (const item of this.pending.values()) {
      if (item.saved.createdAt + RESULT_LIFETIME_MS <= this.now()) { this.remove(item.saved.jobId); continue; }
      if (!item.active && !item.timer && !["paused", "blocked", "missing"].includes(item.progress.state)) this.offer(item);
    }
  }
  private offer(item: Pending): void {
    if (!this.online || !this.pending.has(item.saved.jobId)) return;
    const { jobId, deliveryId, manifest } = item.saved;
    const progress = { ...item.progress };
    if (progress.state === "retrying" && progress.retryAt) {
      const remaining = progress.retryAt - this.now();
      if (remaining <= 0) progress.retryAt = 0;
      else if (!item.timer) {
        item.timer = setTimeout(() => { item.timer = undefined; this.offer(item); }, remaining);
        item.timer.unref();
      }
    }
    this.options.send({ type: "result_offer", jobId, deliveryId, progress, ...(!item.offered ? { manifest } : {}) });
  }
  private persist(item: Pending): void { save(path.join(this.dir(item.saved.jobId), "progress.json"), item.progress); }

  async control(message: ResultControl): Promise<void> {
    const { jobId, deliveryId } = message;
    const item = this.pending.get(jobId);
    if (message.type === "result_release") {
      if (item?.saved.deliveryId === deliveryId) this.remove(jobId);
      return;
    }
    if (!this.online) return;
    if (!item || item.saved.deliveryId !== deliveryId) {
      this.options.send({ type: "result_offer", jobId, deliveryId, progress: { ...INITIAL, state: "missing" } });
      return;
    }
    if (message.type === "result_request") { this.offer(item); return; }
    if (message.type !== "result_grant" || item.active || message.generation < item.progress.generation) return;
    item.offered = true;
    if (message.generation > item.progress.generation) {
      if (item.timer) clearTimeout(item.timer);
      item.timer = undefined;
      item.progress = { ...INITIAL, generation: message.generation };
    }
    if (!["ready", "retrying"].includes(item.progress.state) || item.progress.retryAt > this.now()
      || item.progress.attempt > RETRY_DELAYS_MS.length || !item.saved.sealed) return;
    if (this.activeCount >= 2) { this.queued.add(jobId); return; }
    this.queued.delete(jobId);
    const epoch = this.epoch;
    const files = item.saved.manifest.files;
    const confirmed = new Set(message.confirmed);
    if (!files.some((_, i) => !confirmed.has(i))) return;
    const controller = new AbortController();
    item.active = controller;
    const { signal } = controller;
    const start = this.now();
    let requestId: string = crypto.randomUUID();
    try {
      item.progress = { ...item.progress, state: "ready", retryAt: 0 };
      this.persist(item);
      for (const [slot, file] of files.entries()) {
        if (confirmed.has(slot)) continue;
        signal.throwIfAborted();
        const response = await this.pacer.run({ stage: "upload", signal, durable: true }, async () => {
          if (!this.online || epoch !== this.epoch) return;
          requestId = crypto.randomUUID();
          const result = await (this.options.upload ?? uploadFile)(
            this.options.serverHttpUrl + "/api/remote-worker-files/" + jobId + "/output", message.token,
            this.file(jobId, slot), file.name, { signal, slot, requestId, expectedSize: file.size });
          if (!result.ok) throw responseError(result, "response", file.size);
          return result;
        });
        if (!response) break;
        const receipt = await response.json().catch(() => null) as { artifact?: { size: number; sha256: string } } | null;
        if (!receipt?.artifact) throw new TransferError("INVALID_RECEIPT", "response", true, file.size);
        if (receipt.artifact.size !== file.size || receipt.artifact.sha256 !== file.sha256)
          throw new TransferError("SOURCE_CHANGED", "response", false, file.size);
        // The server's durable receipts are authoritative even if this process
        // exits immediately after a PUT. No grant is ever written to disk.
      }
    } catch (error) {
      if (signal.aborted || !this.pending.has(jobId)) return;
      const failure = classifyTransferError(error, "upload");
      const waiting = failure instanceof SharedCooldown;
      const attempt = item.progress.attempt + (waiting ? 0 : 1);
      const retry = failure.retryable && attempt <= RETRY_DELAYS_MS.length;
      const minimum = Math.max(failure.retryAfterMs, failure.code === "HTTP_429" ? this.pacer.remaining : 0);
      const delay = waiting ? minimum : retry ? retryDelayMs(attempt, minimum) : 0;
      const diagnostic = { stage: failure.stage, code: failure.code, bytes: failure.bytes, elapsedMs: Math.max(0, this.now() - start),
        requestId: failure.requestId ?? requestId };
      item.progress = {
        attempt, generation: message.generation, diagnostic,
        state: retry ? "retrying" : failure.retryable ? "paused" : failure.code === "SOURCE_MISSING" ? "missing" : "blocked",
        // Persist the gateway's cooldown even on the last automatic attempt.
        retryAt: retry ? this.now() + delay : failure.code === "HTTP_429" ? this.now() + minimum : 0,
      };
      this.persist(item);
      this.options.log(JSON.stringify({ event: "result_transfer", jobId, attempt, ...diagnostic }));
    } finally {
      item.active = undefined;
      const next = this.queued.values().next().value;
      if (next) {
        this.queued.delete(next);
        const queued = this.pending.get(next);
        if (queued) this.offer(queued);
      }
    }
    this.offer(item);
  }

  private remove(jobId: string): void {
    const item = this.pending.get(jobId);
    if (item) {
      item.active?.abort();
      if (item.timer) clearTimeout(item.timer);
      this.reserved -= item.saved.manifest.files.reduce((n, f) => n + f.size, 0);
      this.pending.delete(jobId);
      this.queued.delete(jobId);
    }
    try { fs.rmSync(this.dir(jobId), { recursive: true, force: true, maxRetries: 2 }); }
    catch { this.options.log("暂未清理回传副本，下次启动将重新核验 " + jobId); }
  }
}
