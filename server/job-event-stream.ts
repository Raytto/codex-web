import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type StreamTrialMode = "shadow" | "delta";
type Anchor = { raw: string; bytes: Buffer; hash: string; seq: number };
export type StreamTrial = {
  mode: StreamTrialMode;
  disabled?: boolean;
  previous?: { seq: number; item: string; detail: string; anchor: Anchor };
};

const decoded = (anchor: string, delta: string) =>
  `CAST(substr(CAST(${anchor} AS BLOB),1,json_extract(${delta},'$.n')) || json_extract(${delta},'$.s') AS TEXT)`;

// Full rows continue to use the old schema and protocol. An encoded row refers
// directly to an immutable dictionary, never to a prunable neighbouring row.
export function migrateEventStreams(db: DatabaseSync): void {
  db.exec(`CREATE TABLE job_event_stream_bases (
    id INTEGER PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    hash TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(job_id,hash));
    ALTER TABLE job_events ADD COLUMN stream_base_id INTEGER REFERENCES job_event_stream_bases(id);
    CREATE VIEW job_event_history_v1 AS SELECT e.job_id,e.seq,e.event_type,
      CASE WHEN e.stream_base_id IS NULL THEN e.payload
           WHEN b.id IS NULL THEN json('missing event dictionary')
           ELSE ${decoded("b.payload","e.payload")} END AS payload,e.created_at
      FROM job_events e LEFT JOIN job_event_stream_bases b ON b.id=e.stream_base_id AND b.job_id=e.job_id;
    CREATE TABLE job_event_stream_policy (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK(mode IN ('shadow','delta')),PRIMARY KEY(user_id,conversation_id));
    CREATE TABLE job_event_shadow_counts (
      job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      events INTEGER NOT NULL, deltas INTEGER NOT NULL, raw_bytes INTEGER NOT NULL, candidate_bytes INTEGER NOT NULL,
      mismatches INTEGER NOT NULL DEFAULT 0); `);
}

export function streamTrialForTurn(db: DatabaseSync, userId: string, conversationId: string): StreamTrial | undefined {
  const row = db.prepare("SELECT mode FROM job_event_stream_policy WHERE user_id=? AND conversation_id=?").get(userId, conversationId);
  return row ? { mode: row.mode as StreamTrialMode } : undefined;
}

export function publicStreamEvent(payload: unknown): { payload: unknown; item?: string } {
  if (!payload || typeof payload !== "object" || !("kind" in payload) || payload.kind !== "assistant_stream" || !("_ppStreamItem" in payload)) return { payload };
  const { _ppStreamItem, ...publicFields } = payload;
  return { payload: publicFields, item: typeof _ppStreamItem === "string" && _ppStreamItem.length <= 512 ? _ppStreamItem : undefined };
}

function suffixPayload(anchor: Buffer, raw: string): string | undefined {
  const bytes = Buffer.from(raw);
  let n = 0;
  while (n < anchor.length && n < bytes.length && anchor[n] === bytes[n]) n++;
  // Keep the UTF-8 suffix representable by a JSON string even if the first
  // differing code point shares leading bytes with the previous character.
  while (n > 0 && n < bytes.length && (bytes[n] & 0xc0) === 0x80) n--;
  if (n < 96) return undefined;
  const compact = JSON.stringify({ kind: "assistant_stream", n, s: bytes.subarray(n).toString("utf8") });
  return Buffer.byteLength(compact) + 24 < bytes.length ? compact : undefined;
}

export function storeStreamEvent(db: DatabaseSync, trial: StreamTrial, jobId: string, seq: number,
  item: string, detail: string, raw: string): { payload: string; baseId: number | null } {
  if (trial.disabled) return { payload: raw, baseId: null };
  const previous = trial.previous;
  let compact: string | undefined, anchor = previous?.anchor;
  if (previous && anchor && previous.seq + 1 === seq && previous.item === item && seq - anchor.seq < 32 && detail.startsWith(previous.detail)) {
    compact = suffixPayload(anchor.bytes, raw);
  }
  if (!compact || !anchor) {
    anchor = { raw, bytes: Buffer.from(raw), hash: createHash("sha256").update(raw).digest("hex"), seq };
  }
  trial.previous = { seq, item, detail, anchor };
  if (trial.mode === "shadow") {
    const mismatch = Boolean(compact && db.prepare(`SELECT ${decoded("?1", "?2")} AS raw`).get({ 1: anchor.raw, 2: compact })?.raw !== raw);
    if (mismatch) trial.disabled = true;
    db.prepare(`INSERT INTO job_event_shadow_counts(job_id,events,deltas,raw_bytes,candidate_bytes,mismatches) VALUES(?,1,?,?,?,?)
      ON CONFLICT(job_id) DO UPDATE SET events=events+1,deltas=deltas+excluded.deltas,
        raw_bytes=raw_bytes+excluded.raw_bytes,candidate_bytes=candidate_bytes+excluded.candidate_bytes,
        mismatches=mismatches+excluded.mismatches`)
      .run(jobId, compact ? 1 : 0, Buffer.byteLength(raw), Buffer.byteLength(compact ?? raw), Number(mismatch));
    return { payload: raw, baseId: null };
  }
  if (!compact) return { payload: raw, baseId: null };
  // Check in the current transaction. A surrounding savepoint or spool
  // transaction can roll back after this in-memory cursor has advanced.
  const existing = db.prepare("SELECT id FROM job_event_stream_bases WHERE job_id=? AND hash=?").get(jobId, anchor.hash);
  const baseId = existing ? Number(existing.id) : Number(db.prepare("INSERT INTO job_event_stream_bases(job_id,hash,payload) VALUES(?,?,?)")
    .run(jobId, anchor.hash, anchor.raw).lastInsertRowid);
  return { payload: compact, baseId };
}

export function releaseEventBases(db: DatabaseSync, jobId: string): void {
  if (!db.prepare("SELECT 1 FROM job_events WHERE job_id=? LIMIT 1").get(jobId)) {
    db.prepare("DELETE FROM job_event_stream_bases WHERE job_id=?").run(jobId);
  }
}

// Run with the writer disabled for this conversation. Each transaction
// restores one bounded page, allowing interruption between pages.
export function expandStreamPage(db: DatabaseSync, jobId: string, limit = 128): number {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256) throw new Error("invalid expansion page size");
  db.exec("SAVEPOINT expand_stream_page");
  try {
    const rows = db.prepare(`SELECT e.seq, h.payload FROM job_events e JOIN job_event_history_v1 h
      ON h.job_id=e.job_id AND h.seq=e.seq WHERE e.job_id=? AND e.stream_base_id IS NOT NULL ORDER BY e.seq LIMIT ?`).all(jobId, limit);
    const write = db.prepare("UPDATE job_events SET payload=?,stream_base_id=NULL WHERE job_id=? AND seq=?");
    for (const row of rows) write.run(row.payload, jobId, row.seq);
    if (rows.length < limit) {
      db.prepare(`DELETE FROM job_event_stream_bases WHERE job_id=? AND NOT EXISTS
        (SELECT 1 FROM job_events WHERE job_id=? AND stream_base_id IS NOT NULL)`).run(jobId, jobId);
    }
    db.exec("RELEASE expand_stream_page");
    return rows.length;
  } catch (error) {
    db.exec("ROLLBACK TO expand_stream_page; RELEASE expand_stream_page");
    throw error;
  }
}
