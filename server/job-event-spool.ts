import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export type SpoolIdentity = { directory: string; jobId: string; userId: string };
export type SpoolRow = { seq: number; payload: string; queued_at: number };
const MAX_BYTES = 16 * 1024 * 1024, MAX_ENTRIES = 4096, MAX_SPOOLS = 16;
const uuid = /^[a-zA-Z0-9-]{1,80}$/;
function privateDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error('Unsafe progress journal directory');
}
function syncDirectory(directory: string): void {
  const fd = fs.openSync(directory, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/** Separate from the contended application DB. Only serialized persistence
 * inputs live here, never executable callbacks or commands. One bounded file
 * per affected job; FULL commits survive process exit. Not a task retry queue. */
export class JobEventSpool {
  readonly id: string;
  readonly file: string;
  readonly sqlite: DatabaseSync;
  readonly identity: SpoolIdentity;
  private closed = false;
  private constructor(file: string, identity: SpoolIdentity, id: string) {
    this.file = file; this.id = id; this.identity = identity;
    this.sqlite = new DatabaseSync(file);
    this.sqlite.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0; PRAGMA max_page_count=8192;');
  }
  static create(identity: SpoolIdentity): JobEventSpool {
    if (!uuid.test(identity.userId) || !uuid.test(identity.jobId)) throw new Error('Invalid progress journal identity');
    privateDirectory(identity.directory);
    // One Web process owns journals. Limit total reserved capacity, including
    // retained failures, instead of letting each job consume an unbounded pool.
    if (fs.readdirSync(identity.directory).filter(n => n.endsWith('.sqlite')).length >= MAX_SPOOLS) throw new Error('Progress journal capacity exhausted');
    const id = crypto.randomUUID(), file = path.join(identity.directory, `${id}.sqlite`);
    fs.closeSync(fs.openSync(file, 'wx', 0o600));
    const spool = new JobEventSpool(file, identity, id);
    try {
      spool.sqlite.exec('CREATE TABLE identity(id TEXT PRIMARY KEY,job_id TEXT NOT NULL,user_id TEXT NOT NULL); CREATE TABLE entries(seq INTEGER PRIMARY KEY AUTOINCREMENT,payload TEXT NOT NULL,queued_at INTEGER NOT NULL);');
      spool.sqlite.prepare('INSERT INTO identity VALUES(?,?,?)').run(id, identity.jobId, identity.userId);
      syncDirectory(identity.directory);
      return spool;
    } catch (error) { spool.close(); fs.unlinkSync(file); throw error; }
  }
  static open(directory: string, name: string): JobEventSpool {
    if (!/^[a-f0-9-]{36}\.sqlite$/.test(name)) throw new Error('Invalid progress journal filename');
    privateDirectory(directory);
    const file = path.join(directory, name), stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) || stat.size > 32 * 1024 * 1024) throw new Error('Unsafe progress journal file');
    const read = new DatabaseSync(file, { readOnly: true });
    let row: { id: string; job_id: string; user_id: string };
    try { row = read.prepare('SELECT * FROM identity').get() as typeof row; } finally { read.close(); }
    if (!row || `${row.id}.sqlite` !== name || !uuid.test(row.job_id) || !uuid.test(row.user_id)) throw new Error('Invalid progress journal owner');
    return new JobEventSpool(file, { directory, jobId: row.job_id, userId: row.user_id }, row.id);
  }
  append(payload: unknown, queuedAt: number): number {
    const json = JSON.stringify(payload);
    const count = this.sqlite.prepare('SELECT count(*) n,coalesce(sum(length(CAST(payload AS BLOB))),0) bytes FROM entries').get()!;
    if (Number(count.n) >= MAX_ENTRIES || Number(count.bytes) + Buffer.byteLength(json) > MAX_BYTES) throw new Error('Progress journal capacity exhausted');
    return Number(this.sqlite.prepare('INSERT INTO entries(payload,queued_at) VALUES(?,?)').run(json, queuedAt).lastInsertRowid);
  }
  rows(): SpoolRow[] { return this.sqlite.prepare('SELECT * FROM entries ORDER BY seq').all() as SpoolRow[]; }
  ack(seq: number): void { this.sqlite.prepare('DELETE FROM entries WHERE seq<=?').run(seq); }
  close(): void { if (!this.closed) { this.sqlite.close(); this.closed = true; } }
  remove(): void { this.close(); fs.unlinkSync(this.file); syncDirectory(this.identity.directory); }
}

/** Marker and callback effects commit together. An ambiguous post-commit
 * journal acknowledgement can only replay a no-op, never duplicate an event. */
export function applySpoolEntry(db: DatabaseSync, spool: JobEventSpool, seq: number, operation: () => void): void {
  db.exec('SAVEPOINT durable_job_callback');
  try {
    const owner = db.prepare('SELECT c.user_id FROM jobs j JOIN conversations c ON c.id=j.conversation_id WHERE j.id=?').get(spool.identity.jobId);
    if (!owner || owner.user_id !== spool.identity.userId) throw new Error('Progress journal owner no longer exists');
    const last = db.prepare('SELECT high_water FROM job_callback_receipts WHERE spool_id=? AND job_id=?').get(spool.id, spool.identity.jobId);
    if (Number(last?.high_water ?? 0) < seq) {
      // Acquire the writer before invoking anything with in-memory effects.
      db.prepare('INSERT INTO job_callback_receipts(spool_id,job_id,high_water) VALUES(?,?,?) ON CONFLICT(spool_id) DO UPDATE SET high_water=excluded.high_water').run(spool.id, spool.identity.jobId, seq);
      operation();
    }
    db.exec('RELEASE durable_job_callback');
  } catch (error) { db.exec('ROLLBACK TO durable_job_callback; RELEASE durable_job_callback'); throw error; }
}
