import type { DatabaseSync } from "node:sqlite";
import type { VoiceRetryProgress } from "./transcription-retry.js";
import type { TranscriptionProvider } from "./transcription-config.js";

export function migrateVoiceSubmissionRetries(sql: DatabaseSync) {
  for (const table of ["voice_submissions", "voice_transcription_receipts"]) {
    sql.exec(`
      ALTER TABLE ${table} ADD COLUMN provider TEXT CHECK(provider IN ('openai','dashscope'));
      ALTER TABLE ${table} ADD COLUMN isolated_switch INTEGER NOT NULL DEFAULT 0 CHECK(isolated_switch IN (0,1));
      ALTER TABLE ${table} ADD COLUMN can_switch INTEGER NOT NULL DEFAULT 1 CHECK(can_switch IN (0,1));
      ALTER TABLE ${table} ADD COLUMN retry_json TEXT;
    `);
  }
  // A manual action owns a version. Each individual worker claim owns an
  // epoch, including claims after a restart of the same manual action.
  sql.exec(`
    ALTER TABLE voice_submissions ADD COLUMN retry_version INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE voice_submissions ADD COLUMN run_epoch INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE voice_submissions ADD COLUMN draft_attempt INTEGER;
    ALTER TABLE voice_transcription_receipts ADD COLUMN request_id TEXT;
    ALTER TABLE voice_transcription_receipts ADD COLUMN conversation_id TEXT;
    ALTER TABLE voice_transcription_receipts ADD COLUMN project_id TEXT;
    ALTER TABLE voice_transcription_receipts ADD COLUMN purpose TEXT CHECK(purpose IN ('composer','search'));
    ALTER TABLE voice_transcription_receipts ADD COLUMN interrupted INTEGER NOT NULL DEFAULT 0 CHECK(interrupted IN (0,1));
  `);
}

export function validVoiceProvider(value: unknown): value is TranscriptionProvider {
  return value === "openai" || value === "dashscope";
}

function validProgress(value: VoiceRetryProgress): boolean {
  return !!value && (value.phase === "waiting" || value.phase === "retrying")
    && Number.isSafeInteger(value.attempt) && value.attempt > 0
    && Number.isSafeInteger(value.maxAttempts) && value.attempt <= value.maxAttempts && value.maxAttempts <= 5
    && Number.isSafeInteger(value.retryAt) && value.retryAt >= 0;
}

export function readVoiceRetry(raw: string | null | undefined): VoiceRetryProgress | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as VoiceRetryProgress;
    if (validProgress(value)) return {
      attempt: value.attempt, maxAttempts: value.maxAttempts, phase: value.phase, retryAt: value.retryAt,
    };
  } catch { /* Do not expose malformed stored JSON in the pending prompt. */ }
}

// A delayed waiting event cannot move a running attempt back into its
// countdown or replace a newer attempt's persisted recovery point.
export function nextVoiceRetry(previous: string | null, progress: VoiceRetryProgress): string | undefined {
  if (!validProgress(progress)) return;
  const last = readVoiceRetry(previous);
  if (last && (last.attempt > progress.attempt ||
      (last.attempt === progress.attempt && (last.phase === "retrying" || last.phase === progress.phase)))) return;
  const { attempt, maxAttempts, phase, retryAt } = progress;
  return JSON.stringify({ attempt, maxAttempts, phase, retryAt });
}
