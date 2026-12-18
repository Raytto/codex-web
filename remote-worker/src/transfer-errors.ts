export type TransferStage = "snapshot" | "connect" | "upload" | "response" | "download";
export class TransferError extends Error {
  constructor(readonly code: string, readonly stage: TransferStage, readonly retryable: boolean,
    readonly bytes = 0, readonly retryAfterMs = 0, readonly requestId?: string) {
    super(code);
  }
}

export const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
export function retryDelayMs(attempt: number, minimum: number, random = Math.random): number {
  const base = RETRY_DELAYS_MS[attempt - 1] ?? 60_000;
  return Math.max(minimum, Math.round(base * (0.85 + random() * 0.3)));
}

export function responseError(response: Response, stage: TransferStage, bytes = 0): TransferError {
  const value = response.headers.get("retry-after")?.trim() ?? "";
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  const id = response.headers.get("x-request-id");
  const reason = response.headers.get("x-remote-error");
  const limit = reason && /^(?:REMOTE_FILE_COUNT_LIMIT|REMOTE_FILE_TOO_LARGE|REMOTE_JOB_BYTES_LIMIT|STORAGE_QUOTA_EXCEEDED|REMOTE_UPLOAD_DISK_LIMIT)$/.test(reason);
  return new TransferError(limit ? "CAPACITY" : "HTTP_" + response.status, stage,
    !limit && [408, 425, 429, 500, 502, 503, 504].includes(response.status), bytes,
    Number.isNaN(delay) ? 0 : Math.min(8 * 86400_000, Math.max(0, delay)),
    id && /^[a-zA-Z0-9_-]{8,80}$/.test(id) ? id : undefined);
}

// Do not persist stack traces, file names, URLs or arbitrary exception strings.
export function classifyTransferError(error: unknown, stage: TransferStage, bytes = 0): TransferError {
  if (error instanceof TransferError) return error;
  const e = error as {code?: string; cause?: {code?: string}; name?: string};
  const code = e?.cause?.code || e?.code;
  if (code && /^(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EPIPE|EAI_AGAIN|ENOTFOUND|ECONNABORTED|ERR_STREAM_PREMATURE_CLOSE|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT))$/.test(code)) {
    return new TransferError(code, stage, true, bytes);
  }
  if (code === "ENOSPC" || code === "EDQUOT") return new TransferError("CAPACITY", stage, false, bytes);
  if (code === "ENOENT" || code === "EISDIR") return new TransferError("SOURCE_MISSING", stage, false, bytes);
  if (e?.name === "AbortError") return new TransferError("STOPPED", stage, false, bytes);
  return new TransferError("TRANSFER_REJECTED", stage, false, bytes);
}
