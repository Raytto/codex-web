import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import { REMOTE_TRANSFER_MAX_FILE_BYTES } from "./transfer-policy.js";
import { classifyTransferError, responseError, TransferError, type TransferStage } from "./transfer-errors.js";
import type { TransferPacer } from "./transfer-pacing.js";

export type UploadOptions = {
  signal?: AbortSignal; slot?: number; expectedSize?: number; requestId?: string;
  connectMs?: number; idleMs?: number; responseMs?: number;
};

// The compatibility and manual-fetch endpoints have no immutable slot
// ledger. Share the gateway throttle, but never replay an ambiguous PUT.
export async function uploadUntrackedFile(pacer: TransferPacer, url: string, token: string, file: string, name: string, signal?: AbortSignal): Promise<void> {
  await pacer.run({ stage: "upload", signal }, async () => {
    // The gate may have waited since the caller resolved the permitted file.
    if (await fs.promises.realpath(file) !== file) throw new TransferError("SOURCE_CHANGED", "upload", false);
    const result = await uploadFile(url, token, file, name, { signal });
    if (!result.ok) throw responseError(result, "response");
  });
}

// Use the socket's inactivity timeout while the body drains. The separate
// response deadline starts only after finish. Never follow a credentialed redirect.
export async function uploadFile(url: string, transferToken: string, filePath: string, name: string, options: UploadOptions = {}): Promise<Response> {
  options.signal?.throwIfAborted();
  const stat = await fs.promises.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 0 || stat.size > REMOTE_TRANSFER_MAX_FILE_BYTES
    || (options.expectedSize !== undefined && options.expectedSize !== stat.size)) throw new TransferError("SOURCE_CHANGED", "upload", false);
  const target = new URL(url);
  if (target.protocol !== "https:" && target.protocol !== "http:") throw new TransferError("INVALID_ORIGIN", "connect", false);
  return new Promise<Response>((resolve, reject) => {
    let stage: TransferStage = "connect";
    const client = target.protocol === "https:" ? https : http;
    const request = client.request(target, {
      method: "PUT", signal: options.signal, agent: false,
      headers: {
        authorization: `Bearer ${transferToken}`,
        "content-type": mimeType(name),
        "content-length": String(stat.size),
        "x-file-name": encodeURIComponent(name),
        ...(options.slot === undefined ? {} : { "x-delivery-slot": String(options.slot) }),
        ...(options.requestId ? { "x-request-id": options.requestId } : {}),
      },
    });
    const body = fs.createReadStream(filePath);
    const timeout = (code: string) => request.destroy(new TransferError(code, stage, true, body.bytesRead));
    let timer = setTimeout(() => timeout("CONNECT_TIMEOUT"), options.connectMs ?? 20_000);
    let responded = false;
    let settled = false;
    const close = () => {
      settled = true; clearTimeout(timer); body.destroy(); request.destroy();
    };
    const fail = (error: unknown) => {
      if (settled) return;
      close();
      reject(classifyTransferError(error, stage, body.bytesRead));
    };
    request.once("error", fail);
    request.once("close", () => {
      if (!responded && !settled) fail(new TransferError("ECONNRESET", stage, true, body.bytesRead));
    });
    body.once("error", error => fail(classifyTransferError(error, "upload", body.bytesRead)));
    request.once("socket", socket => {
      socket.once(target.protocol === "https:" ? "secureConnect" : "connect", () => {
        if (settled) return;
        clearTimeout(timer); stage = "upload";
        request.setTimeout(options.idleMs ?? 120_000, () => timeout("IDLE_TIMEOUT"));
      });
    });
    request.once("finish", () => {
      if (settled || responded) return;
      clearTimeout(timer); stage = "response"; request.setTimeout(0);
      timer = setTimeout(() => timeout("RESPONSE_TIMEOUT"), options.responseMs ?? 600_000);
    });
    request.once("response", incoming => {
      responded = true; stage = "response";
      const headers = new Headers();
      for (const key of ["retry-after", "x-request-id", "x-remote-error", "content-type"]) {
        const value = incoming.headers[key];
        if (typeof value === "string") headers.set(key, value);
      }
      incoming.once("error", fail);
      // Nginx may reject the headers before reading a large request body.
      // Preserve the throttle and Retry-After even if its error page is
      // truncated or larger than the successful receipt limit.
      if (incoming.statusCode === 429) {
        close();
        resolve(new Response(null, { status: 429, headers }));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      incoming.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 64 * 1024) { fail(new TransferError("INVALID_RECEIPT", stage, false, body.bytesRead)); return; }
        chunks.push(chunk);
      });
      incoming.once("end", () => {
        if (settled) return;
        try {
          const response = new Response(size ? Buffer.concat(chunks) : null, { status: incoming.statusCode, headers });
          close(); resolve(response);
        } catch (error) { fail(error); }
      });
    });
    body.pipe(request);
  });
}

export function mimeType(name: string): string { const ext = path.extname(name).toLowerCase(); return ({ ".html": "text/html", ".htm": "text/html", ".txt": "text/plain", ".md": "text/markdown", ".json": "application/json", ".csv": "text/csv", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".pdf": "application/pdf", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation", ".zip": "application/zip" } as Record<string, string>)[ext] || "application/octet-stream"; }
