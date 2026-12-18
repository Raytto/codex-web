import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { TransferPacer } from "./transfer-pacing.js";
import { REMOTE_TRANSFER_MAX_FILE_BYTES } from "./transfer-policy.js";
import { classifyTransferError, responseError, retryDelayMs } from "./transfer-errors.js";

// Only the idempotent input GET is retried. Never wrap run or steer.
export async function downloadFile(url: string, token: string, destination: string, size: number, signal: AbortSignal, pacer = new TransferPacer()): Promise<{ size: number; sha256: string }> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await pacer.run({ stage: "download", signal }, () => downloadOnce(url, token, destination, size, signal));
    }
    catch (error) {
      signal.throwIfAborted();
      const failure = classifyTransferError(error, "download");
      if (!failure.retryable || attempt >= 3 || failure.retryAfterMs > 60_000) throw new Error("远端附件读取未完成（" + failure.code + "）");
      await delay(retryDelayMs(attempt, failure.retryAfterMs), undefined, { signal });
    }
  }
}

async function downloadOnce(url: string, transferToken: string, destination: string, expectedSize: number, signal: AbortSignal): Promise<{ size: number; sha256: string }> {
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 0 || expectedSize > REMOTE_TRANSFER_MAX_FILE_BYTES) throw new Error("附件声明大小无效");
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${transferToken}`, "accept-encoding": "identity" },
    signal, redirect: "error",
  });
  if (!response.ok || !response.body) { await response.body?.cancel(); throw responseError(response, "download"); }
  const declared = response.headers.get("content-length");
  if (!declared || !/^(?:0|[1-9]\d*)$/.test(declared) || Number(declared) !== expectedSize) { await response.body.cancel(); throw new Error("Content-Length 与附件清单不一致"); }
  const temporary = path.join(path.dirname(destination), `${crypto.randomUUID()}.part`);
  let size = 0;
  const hash = crypto.createHash("sha256");
  const counter = new Transform({
    transform(chunk: Buffer | string, encoding, callback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
      size += bytes.length;
      if (size > expectedSize) { callback(new Error("实际附件超过声明大小")); return; }
      hash.update(bytes);
      callback(null, bytes);
    },
  });
  try {
    await pipeline(
      Readable.from(response.body as unknown as AsyncIterable<Uint8Array>),
      counter,
      fs.createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
    );
    if (size !== expectedSize) throw new Error("实际附件大小与声明不一致");
    await fs.promises.rename(temporary, destination);
    return { size, sha256: hash.digest("hex") };
  } catch (error) {
    await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
