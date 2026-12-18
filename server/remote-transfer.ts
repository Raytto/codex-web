import crypto from "node:crypto";
import type {UploadCapacity} from './upload-capacity.js';
import fs from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

// Keep the server and standalone Worker limits aligned (covered by contract tests).
// Bound per-file HTTP/metadata overhead even for empty files. This does not limit local file creation.
export const REMOTE_TRANSFER_MAX_FILES_PER_JOB = 256;
export const REMOTE_TRANSFER_MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;
export const REMOTE_TRANSFER_MAX_TOTAL_BYTES_PER_JOB = 8 * 1024 * 1024 * 1024;
export const REMOTE_TRANSFER_TIMEOUT_MS = 30 * 60_000;

export class RemoteTransferError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "RemoteTransferError";
  }
}

export function parseRemoteContentLength(value: string | string[] | undefined): number {
  if (Array.isArray(value) || typeof value !== "string" || !/^(?:0|[1-9]\d*)$/.test(value.trim())) {
    throw new RemoteTransferError("必须提供有效的 Content-Length。", 411, "REMOTE_CONTENT_LENGTH_REQUIRED");
  }
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new RemoteTransferError("Content-Length 无效。", 400, "REMOTE_CONTENT_LENGTH_INVALID");
  }
  if (size > REMOTE_TRANSFER_MAX_FILE_BYTES) {
    throw new RemoteTransferError("远程文件超过 2 GiB 上限。", 413, "REMOTE_FILE_TOO_LARGE");
  }
  return size;
}

export async function streamRemoteUpload(source: Readable, temporaryPath: string, expectedSize: number, capacity?:UploadCapacity): Promise<{ size: number; sha256: string }> {
  let size = 0;
  const hash = crypto.createHash("sha256");
  let output:fs.WriteStream|undefined;
  const lease=capacity?.begin('worker',expectedSize,()=>output?.bytesWritten??0);
  const counter = new Transform({
    transform(chunk: Buffer | string, encoding, callback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
      size += bytes.length;
      if (size > expectedSize || size > REMOTE_TRANSFER_MAX_FILE_BYTES) {
        callback(new RemoteTransferError("请求体字节数超过声明值或文件上限。", 400, "REMOTE_BODY_SIZE_MISMATCH"));
        return;
      }
      try{lease?.beforeWrite(bytes.length);}catch(e){callback(e as Error);return;}
      hash.update(bytes);
      callback(null, bytes);
    },
  });
  try {
    output=fs.createWriteStream(temporaryPath, { flags: "wx", mode: 0o600 });
    await pipeline(source, counter, output);
    if (size !== expectedSize) {
      throw new RemoteTransferError("请求体字节数与 Content-Length 不一致。", 400, "REMOTE_BODY_SIZE_MISMATCH");
    }
    return { size, sha256: hash.digest("hex") };
  } catch (error) {
    await fs.promises.rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  } finally {lease?.finish();}
}
