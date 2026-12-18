import type { DatabaseSync } from "node:sqlite";

export function migrateRemoteResults(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE remote_result_deliveries (
      job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      worker_id TEXT NOT NULL, user_id TEXT NOT NULL, project_id TEXT NOT NULL,
      delivery_id TEXT NOT NULL UNIQUE,
      message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK(state IN ('waiting','uncertain','sending','retrying','offline','paused','requested','blocked','missing','verifying','expired','cancelled')),
      generation INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0,
      attempt INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
      diagnostic TEXT, payload TEXT, expires_at INTEGER NOT NULL
    );
    CREATE INDEX remote_result_expiry ON remote_result_deliveries(expires_at) WHERE payload IS NOT NULL;
    CREATE INDEX remote_result_workers ON remote_result_deliveries(worker_id) WHERE payload IS NOT NULL;
    CREATE TABLE remote_result_receipts (
      job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      worker_id TEXT NOT NULL, delivery_id TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE INDEX remote_result_receipt_expiry ON remote_result_receipts(expires_at);
    CREATE TABLE remote_result_slots (
      job_id TEXT NOT NULL REFERENCES remote_result_deliveries(job_id) ON DELETE CASCADE,
      slot INTEGER NOT NULL, file_id TEXT, name TEXT NOT NULL, mime_type TEXT NOT NULL,
      size INTEGER NOT NULL, sha256 TEXT NOT NULL, received INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(job_id,slot)
    ) WITHOUT ROWID;
  `);
}
