import { publicStreamEvent } from "./job-event-stream.js";
import fs from 'node:fs';
import { shortSqliteAttempt } from './sqlite-contention.js';
import path from 'node:path';
import type { AppDatabase } from './db.js';
import { JobEventSpool, applySpoolEntry } from './job-event-spool.js';
import { recordEngineNativeId } from './agent-engine-sessions.js';
import type { ContextTokenUsage, CodexQuotaUsage } from './app-server-turn.js';
import { containsPersonalContext } from './personal-context.js';

export type DurableJobCallback = {
  kind: 'thread' | 'context' | 'quota' | 'progress'; data: unknown; feedback?: unknown;
  sessionId: string; engine: string; executorId: string; contextRevision?: number; contextFingerprint?: string; observedAt?: string;
};

/** Only DB persistence, never model execution, tool commands, wake creation or
 * terminal success. Called on startup and for inactive journals after unlock. */
export function recoverJobCallbacks(db: AppDatabase, dataRoot: string, active: (jobId: string) => boolean = () => false): { recovered: number; retained: number } {
  const directory = path.join(dataRoot, 'job-event-spool');
  if (!fs.existsSync(directory)) return { recovered: 0, retained: 0 };
  let recovered = 0, retained = 0;
  for (const name of fs.readdirSync(directory).filter(n => n.endsWith('.sqlite')).sort()) {
    let spool: JobEventSpool | undefined;
    try {
      spool = JobEventSpool.open(directory, name);
      const jobId = spool.identity.jobId;
      if (active(jobId)) { spool.close(); spool = undefined; continue; }
      const job = db.getJob(jobId), conversation = job && db.getConversation(job.conversation_id);
      if (!conversation || conversation.user_id !== spool.identity.userId || conversation.deleted_at) {
        // Deleted owners must not be resurrected by a disk journal.
        spool.remove(); spool = undefined; continue;
      }
      for (const row of spool.rows()) {
        const event = JSON.parse(row.payload) as DurableJobCallback;
        shortSqliteAttempt(db.sqlite, () => applySpoolEntry(db.sqlite, spool!, row.seq, () => {
          const session = db.sqlite.prepare('SELECT * FROM agent_engine_sessions WHERE id=? AND conversation_id=?').get(event.sessionId, conversation.id);
          if (!session || session.engine_id !== event.engine || session.executor_id !== event.executorId) throw new Error('Callback session ownership mismatch');
          const latest = db.sqlite.prepare('SELECT id FROM agent_engine_sessions WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1').get(conversation.id);
          const newerJob = db.sqlite.prepare('SELECT 1 FROM jobs WHERE conversation_id=? AND queue_seq>? LIMIT 1').get(conversation.id, job!.queue_seq);
          const current = latest?.id === event.sessionId && !newerJob;
          if (event.kind === 'thread') {
            recordEngineNativeId(db.sqlite, event.sessionId, String(event.data));
            if (current && event.engine === 'codex') db.claimCodexThreadForConversation(conversation.id, String(event.data));
          } else if (event.kind === 'context') {
            if (current) db.setConversationContextUsage(conversation.id, event.data as ContextTokenUsage);
          } else if (event.kind === 'quota') {
            if (current) db.setConversationCodexQuota(conversation.id, event.data as CodexQuotaUsage, event.observedAt ?? new Date(row.queued_at).toISOString());
          } else if (event.kind === 'progress') {
            if (containsPersonalContext(event.data)) return;
            const payload = event.data as { kind?: string; threadId?: string; turnId?: string } | null;
            if (payload?.kind === 'input_accepted') {
              if (typeof payload.turnId === 'string' && payload.threadId === session.native_id) {
                if (event.engine === 'codex' && event.executorId.startsWith('remote:')) db.recordRemoteControlledTurn(jobId, event.executorId, payload.threadId, payload.turnId);
                // Startup may have already finalized a failed job and removed
                // attempt state. Preserve evidence without re-queueing it.
                const state = db.getJobAttemptState(jobId);
                if (state) {
                  state.acceptedTurnId = payload.turnId;
                  state.continuation = true;
                  if (event.contextRevision !== undefined) state.contextRevision = event.contextRevision;
                  db.saveJobAttemptState(jobId, state);
                }
                db.appendEvent(jobId, 'progress', { kind: 'status', label: '已恢复原执行接收记录' });
                if (!state) {
                  const checkpoint = db.captureJobRecovery(jobId, 'interrupted', job?.error);
                  if (checkpoint) {
                    checkpoint.inputAccepted = true;
                    db.sqlite.prepare('UPDATE job_recovery_checkpoints SET checkpoint_json=? WHERE job_id=?').run(JSON.stringify(checkpoint), jobId);
                  }
                }
                if (current && event.contextRevision !== undefined) {
                  db.setConversationPersonalContextRevision(conversation.id, event.contextRevision);
                  db.recordPersonalContextReceipt(jobId, event.contextRevision, event.contextFingerprint);
                }
              }
            } else {
              if (event.feedback) db.appendEvent(jobId, 'progress', event.feedback);
              db.appendEvent(jobId, 'progress', publicStreamEvent(event.data).payload);
            }
          } else throw new Error('Unknown durable callback type');
        }));
        spool.ack(row.seq); recovered++;
      }
      const status = db.getJob(jobId)?.status;
      if (status === 'failed' || status === 'interrupted' || status === 'cancelled') shortSqliteAttempt(db.sqlite, () => db.captureJobRecovery(jobId, status, job?.error));
      spool.remove(); spool = undefined;
    } catch {
      retained++;
      // Do not log callback bodies, credentials or private history.
      console.error(JSON.stringify({ event: 'job_callback_recovery_retained', journal: name }));
    } finally { spool?.close(); }
  }
  return { recovered, retained };
}
