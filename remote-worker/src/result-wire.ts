// Explicit offer/receipt protocol. A slot is an ordinal in one immutable
// manifest, never a file name, path, or a user supplied server file ID.
export type ResultFile = { name: string; mimeType: string; size: number; sha256: string };
export type ResultManifest = {
  finalResponse: string;
  omittedArtifacts: Array<{ path: string; reason: "count_limit" | "outside_project" | "missing" | "not_file" | "too_large" | "total_size_limit" | "manifest_limit" }>;
  files: ResultFile[];
};
export type ResultDiagnostic = {
  stage: "snapshot" | "connect" | "upload" | "response" | "download"; code: string;
  bytes: number; elapsedMs: number; requestId: string;
};
export type ResultProgress = {
  generation: number; attempt: number; state: "ready" | "retrying" | "paused" | "blocked" | "missing";
  retryAt: number; diagnostic?: ResultDiagnostic;
};
type Scope = { jobId: string; deliveryId: string };
export type ResultOffer = Scope & { type: "result_offer"; progress: ResultProgress; manifest?: ResultManifest };
export type ResultControl = Scope & (
  | { type: "result_request" | "result_release" }
  | { type: "result_grant"; token: string; generation: number; confirmed: number[] }
);
export const RESULT_LIFETIME_MS = 7 * 24 * 60 * 60_000;
