import type { DatabaseSync } from "node:sqlite";
import type { JobRow } from "./db.js";
import type { AgentSelection } from "./model-options.js";

type ReplySelection = { agent_model?: string; reasoning_effort?: string };

export function migrateReplySelections(sql: DatabaseSync): void {
  // The input message referenced by jobs.message_id is never a reply.
  // Look up the terminal event by its sequence index, even on installations
  // with millions of progress events. Old events may already be archived.
  sql.exec(`
    CREATE TABLE job_reply_selections (
      job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      message_id TEXT UNIQUE REFERENCES messages(id) ON DELETE SET NULL,
      agent_model TEXT,
      reasoning_effort TEXT
    );
    CREATE INDEX job_reply_conversation ON job_reply_selections(conversation_id);
    WITH candidates(job_id,message_id) AS (
      SELECT s.job_id, json_extract(e.payload,'$.messageId')
      FROM job_event_sequences s CROSS JOIN job_events e
      WHERE e.job_id=s.job_id AND e.seq=s.high_water AND e.event_type='done'
        AND CASE WHEN json_valid(e.payload)
          THEN coalesce(json_extract(e.payload,'$.status'),'completed')='completed' ELSE 0 END
      UNION
      SELECT r.job_id,r.message_id FROM conversation_voice_results r
        JOIN jobs j ON j.id=r.job_id AND j.conversation_id=r.conversation_id
      UNION
      SELECT CASE WHEN json_valid(m.final_choice_json) THEN json_extract(m.final_choice_json,'$.jobId') END,m.id
        FROM messages m WHERE m.role='assistant' AND m.final_choice_json IS NOT NULL
      UNION
      SELECT j.id,CASE WHEN json_valid(j.finalization_payload) THEN json_extract(j.finalization_payload,'$.message.id') END
        FROM jobs j WHERE j.finalization_state='db_committed' AND j.finalization_payload IS NOT NULL
    ), scoped AS (
      SELECT j.id AS job_id,j.conversation_id,m.id AS message_id,j.agent_model,j.reasoning_effort,
        count(*) OVER (PARTITION BY j.id) AS replies,count(*) OVER (PARTITION BY m.id) AS owners
      FROM candidates c CROSS JOIN jobs j ON j.id=c.job_id
        CROSS JOIN messages m ON m.id=c.message_id AND m.conversation_id=j.conversation_id
      WHERE j.status='completed' AND m.role='assistant'
    )
    INSERT INTO job_reply_selections(job_id,conversation_id,message_id,agent_model,reasoning_effort)
      SELECT job_id,conversation_id,message_id,agent_model,reasoning_effort FROM scoped
      WHERE replies=1 AND owners=1;
  `);
}

// The catalog may repair an obsolete queued selection before dispatch. Preserve
// the parameters actually sent to the executor without rewriting the request.
export function rememberRunSelection(sql: DatabaseSync, jobId: string, conversationId: string, selection: AgentSelection): void {
  const write = sql.prepare(`
    INSERT INTO job_reply_selections(job_id,conversation_id,agent_model,reasoning_effort)
      SELECT id,conversation_id,?,? FROM jobs WHERE id=? AND conversation_id=? AND status='running'
    ON CONFLICT(job_id) DO UPDATE SET agent_model=excluded.agent_model,reasoning_effort=excluded.reasoning_effort
      WHERE message_id IS NULL AND conversation_id=excluded.conversation_id
  `).run(selection.model, selection.reasoningEffort, jobId, conversationId);
  if (!write.changes) throw new Error("Job selection no longer belongs to this execution");
}

// Both local finalization and the remote delivery receipt commit here. A job
// already running during upgrade can have only the original job selection.
export function bindReplySelection(sql: DatabaseSync, jobId: string, conversationId: string, messageId: string): void {
  if (!sql.isTransaction) throw new Error("Reply binding requires the finalization transaction");
  // Skip conflicting metadata. Never move an existing binding to a different
  // job or prevent the original message publication because of a label.
  sql.prepare(`
    INSERT INTO job_reply_selections(job_id,conversation_id,message_id,agent_model,reasoning_effort)
      SELECT j.id,j.conversation_id,m.id,j.agent_model,j.reasoning_effort
      FROM jobs j JOIN messages m ON m.conversation_id=j.conversation_id
      WHERE j.id=? AND j.conversation_id=? AND m.id=? AND m.role='assistant'
        AND NOT EXISTS (SELECT 1 FROM job_reply_selections other WHERE other.message_id=m.id AND other.job_id<>j.id)
    ON CONFLICT(job_id) DO UPDATE SET message_id=excluded.message_id
      WHERE conversation_id=excluded.conversation_id AND (message_id IS NULL OR message_id=excluded.message_id)
  `).run(jobId, conversationId, messageId);
}

export function activeJobSelection(sql: DatabaseSync, job: JobRow): JobRow {
  const row = sql.prepare(`SELECT agent_model,reasoning_effort FROM job_reply_selections
    WHERE job_id=? AND conversation_id=? AND message_id IS NULL`).get(job.id, job.conversation_id);
  return row ? { ...job, ...row } : job;
}

export function replySelections(sql: DatabaseSync, conversationId: string, messageIds: string[]): Map<string, ReplySelection> {
  const result = new Map<string, ReplySelection>();
  if (!messageIds.length) return result;
  const rows = sql.prepare(`
    SELECT r.message_id,r.agent_model,r.reasoning_effort
    FROM json_each(?) page CROSS JOIN job_reply_selections r ON r.message_id=page.value
      CROSS JOIN jobs j ON j.id=r.job_id AND j.conversation_id=r.conversation_id
    WHERE r.conversation_id=? AND j.status='completed'
  `).all(JSON.stringify(messageIds), conversationId);
  for (const row of rows) {
    const selection: ReplySelection = {};
    if (typeof row.agent_model === "string" && row.agent_model.trim()) selection.agent_model = row.agent_model;
    if (typeof row.reasoning_effort === "string" && row.reasoning_effort.trim()) selection.reasoning_effort = row.reasoning_effort;
    result.set(String(row.message_id), selection);
  }
  return result;
}
