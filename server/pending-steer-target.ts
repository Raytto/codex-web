import type { DatabaseSync } from "node:sqlite";
import type { AppDatabase, PendingPromptWithFiles, JobRow } from "./db.js";

export type PendingSteerTarget = { id: string; slotAt: string };
export class ExpiredSteerTarget extends Error {
  constructor() {
    super("原会话的引导目标已变化，消息和附件已保留。请核对后继续。");
  }
}

export function migratePendingSteerTargets(sql: DatabaseSync) {
  // A pending prompt keeps its identity while recordings in it are promoted.
  // The two receipt sets contain only IDs, timestamps and a payload digest.
  sql.exec(`
    ALTER TABLE pending_prompts ADD COLUMN target_pending_id TEXT;
    ALTER TABLE pending_prompts ADD COLUMN target_slot_at TEXT;
    ALTER TABLE pending_prompts ADD COLUMN steer_version INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE pending_prompts ADD COLUMN steer_expired INTEGER NOT NULL DEFAULT 0 CHECK(steer_expired IN (0,1));
    ALTER TABLE pending_prompts ADD COLUMN steer_continuation INTEGER NOT NULL DEFAULT 0 CHECK(steer_continuation IN (0,1));
    CREATE INDEX pending_steer_destination ON pending_prompts(target_pending_id,target_slot_at)
      WHERE target_pending_id IS NOT NULL;
    CREATE TABLE pending_delivery_receipts (
      pending_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      slot_at TEXT NOT NULL, message_id TEXT NOT NULL, job_id TEXT NOT NULL,
      target_job_id TEXT, target_pending_id TEXT, target_slot_at TEXT
    );
    CREATE INDEX pending_delivery_conversation ON pending_delivery_receipts(conversation_id,job_id);
    CREATE TABLE conversation_input_receipts (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, source_id TEXT NOT NULL,
      PRIMARY KEY(user_id,request_id)
    );
    CREATE INDEX conversation_input_source ON conversation_input_receipts(conversation_id,source_id);
  `);
}

// Legacy rows with no entity may still be read. A row positively attributed
// to another workflow must never be redirected to the current execution.
export function pendingOwnerMatches(db: AppDatabase, conversationId: string, pendingId: string): boolean {
  return !db.sqlite.prepare(`SELECT 1 FROM workflow_entities e WHERE e.kind='pending' AND e.entity_id=?
    AND NOT EXISTS (SELECT 1 FROM workflow_conversations c JOIN workflows w ON w.id=c.workflow_id
      JOIN conversations owner ON owner.id=c.conversation_id AND owner.user_id=w.user_id
      WHERE c.conversation_id=? AND c.workflow_id=e.workflow_id)`).get(pendingId, conversationId);
}

// Resolve either side of the materialization transaction. Never substitute
// another prompt or a newer execution for an explicitly named destination.
export function pendingSteerDestination(db: AppDatabase, userId: string, conversationId: string,
    id: string, expectedSlot?: string): { anchor: PendingSteerTarget; selection: PendingPromptWithFiles | JobRow; job?: JobRow } | undefined {
  const prompt = db.getPendingPromptForUser(id, userId);
  if (prompt) {
    const v = prompt.voiceSubmission;
    const slotAt = v?.slot_at ?? prompt.created_at;
    // Holding an anchor for editing is temporary. A named target with its
    // exact slot remains valid, but it is not an automatic destination.
    const held = prompt.status === "editing" && expectedSlot === slotAt;
    if (prompt.conversation_id !== conversationId || !pendingOwnerMatches(db, conversationId, id) || (prompt.voice_editor && !held) || prompt.steer_state
        || (prompt.status !== "queued" && !v && !held) || v?.steer_state || v?.steer_action || v?.state === "cancelled"
        || (expectedSlot !== undefined && slotAt !== expectedSlot)
        || db.sqlite.prepare(`SELECT 1 FROM wake_plans WHERE pending_prompt_id=?
          UNION ALL SELECT 1 FROM recurring_runs WHERE pending_prompt_id=?
          UNION ALL SELECT 1 FROM conversation_voice_operations WHERE pending_id=? LIMIT 1`).get(id,id,id)) return;
    return { anchor: { id, slotAt }, selection: prompt };
  }
  // Indexed lookup first. The fallback is solely for pre-migration direct
  // messages. Ambiguous historical job mappings are never guessed.
  const mapped = db.sqlite.prepare(`SELECT r.job_id AS id,r.slot_at AS slot FROM pending_delivery_receipts r
    JOIN jobs j ON j.id=r.job_id AND j.message_id=r.message_id AND j.conversation_id=r.conversation_id
    WHERE r.pending_id=? AND r.conversation_id=?`).get(id,conversationId) as {id:string;slot:string} | undefined;
  const old = mapped ? [] : db.sqlite.prepare(`SELECT j.id,m.created_at AS slot FROM messages m
    JOIN jobs j ON j.message_id=m.id AND j.conversation_id=m.conversation_id
    WHERE m.id=? AND m.conversation_id=? AND m.role='user' AND m.is_scheduled=0 AND m.is_internal=0
      AND m.voice_delivery IN ('insert','direct') LIMIT 2`).all(id,conversationId) as {id:string;slot:string}[];
  const row = mapped ?? (old.length === 1 ? old[0] : undefined);
  if (!row || (expectedSlot !== undefined && row.slot !== expectedSlot)) return;
  const job = db.getJobForUser(row.id, userId);
  if (!job || job.conversation_id !== conversationId || !db.workflows.ownsJob(conversationId, job.id)) return;
  return { anchor: { id, slotAt: row.slot }, selection: job, job };
}

export function bindPendingSteers(sql: DatabaseSync, prompt: PendingPromptWithFiles, jobId: string, messageId: string): void {
  const slot = prompt.voiceSubmission?.slot_at ?? prompt.created_at;
  const target = prompt.target_job_id ?? prompt.voiceSubmission?.target_job_id ?? null;
  sql.prepare(`INSERT INTO pending_delivery_receipts(pending_id,conversation_id,slot_at,message_id,job_id,
    target_job_id,target_pending_id,target_slot_at) VALUES(?,?,?,?,?,?,?,?)`)
    .run(prompt.id, prompt.conversation_id, slot, messageId, jobId, target,
      prompt.target_pending_id ?? null, prompt.target_slot_at ?? null);
  // Bind once before the pending anchor disappears. Restart after this commit
  // sees the exact queued job, including for an ordinary text or file prompt.
  sql.prepare(`UPDATE pending_prompts SET target_job_id=? WHERE target_pending_id=? AND target_slot_at=?
    AND conversation_id=? AND target_job_id IS NULL AND steer_state='requested'`)
    .run(jobId, prompt.id, slot, prompt.conversation_id);
  sql.prepare(`UPDATE voice_submissions SET target_job_id=? WHERE pending_prompt_id IN (
      SELECT id FROM pending_prompts WHERE target_pending_id=? AND target_slot_at=? AND conversation_id=?)
    AND conversation_id=? AND steer_state='requested' AND steer_action='steer' AND target_job_id IS NULL`)
    .run(jobId, prompt.id, slot, prompt.conversation_id, prompt.conversation_id);
}

// A duplicate POST may arrive after the pending prompt has been consumed.
// Only acknowledge the destination actually recorded for the original send.
export function matchesSteerReceipt(db: AppDatabase, messageId: string, conversationId: string,
    request: { targetJobId?: unknown; targetPendingId?: unknown; targetSlotAt?: unknown }): boolean {
  const row = db.sqlite.prepare(`SELECT j.id,coalesce(d.pending_id,j.message_id) AS source,
    coalesce(d.slot_at,m.created_at) AS slot FROM remote_steered_inputs r
    JOIN jobs j ON j.id=r.job_id LEFT JOIN messages m ON m.id=j.message_id AND m.conversation_id=j.conversation_id
    LEFT JOIN pending_delivery_receipts d ON d.job_id=j.id AND d.conversation_id=j.conversation_id AND d.message_id=j.message_id
    WHERE r.message_id=? AND j.conversation_id=?
    UNION ALL SELECT target_job_id,target_pending_id,target_slot_at FROM pending_delivery_receipts
      WHERE pending_id=? AND conversation_id=? AND target_job_id IS NOT NULL`)
    .get(messageId, conversationId, messageId, conversationId);
  return !!row && (request.targetJobId == null || request.targetJobId === row.id)
    && (request.targetPendingId === undefined || request.targetPendingId === row.source)
    && (request.targetSlotAt === undefined || request.targetSlotAt === row.slot);
}

export function canContinueGuide(db: AppDatabase, pending: PendingPromptWithFiles): boolean {
  const id = pending.target_job_id ?? pending.voiceSubmission?.target_job_id;
  return !!id && pendingOwnerMatches(db, pending.conversation_id, pending.id) && db.workflows.canContinueAfter(pending.conversation_id, id)
    && !db.sqlite.prepare("SELECT 1 FROM jobs WHERE conversation_id=? AND status IN ('running','queued','delivering') LIMIT 1")
      .get(pending.conversation_id)
    && !db.getActiveWakePlan(pending.conversation_id)
    && db.workflows.forConversation(pending.conversation_id)?.state !== "closing";
}
