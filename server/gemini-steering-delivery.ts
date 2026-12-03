import { randomUUID } from 'node:crypto';
import type { AppDatabase, PendingPromptWithFiles } from './db.js';

type Receipt = { state: string; turn_id: string | null; message_id: string };
export function geminiSteerReceipt(db: AppDatabase, pendingId: string, conversationId: string) {
  const row = db.sqlite.prepare('SELECT state,turn_id,message_id FROM gemini_steer_deliveries WHERE pending_id=? AND conversation_id=?').get(pendingId, conversationId) as Receipt | undefined;
  if (!row) return null;
  const message = db.getMessage(row.message_id);
  if (message) {
    const delivery = db.sqlite.prepare('SELECT turn_id FROM remote_steered_inputs WHERE message_id=?').get(message.id) as { turn_id: string } | undefined;
    return { ok: true, mode: 'steer', turnId: row.turn_id ?? delivery?.turn_id, message: message.is_internal ? { id: message.id } : message };
  }
  throw new Error(row.state === 'sending' ? 'Gemini 引导正在发送或确认未完成；不会重复提交，请查看当前任务。' : 'Gemini 引导送达未确认，内容和附件保留为草稿；请检查结果后再决定是否创建新补充。');
}

export async function deliverGeminiSteer(db: AppDatabase, pending: PendingPromptWithFiles, jobId: string, send: () => Promise<string>) {
  const existing = geminiSteerReceipt(db, pending.id, pending.conversation_id);
  if (existing) return existing;
  if (db.listPendingPrompts(pending.conversation_id, 'editing').some(draft => draft.id !== pending.id)) throw new Error('请先完成现有草稿，再发送 Gemini 引导。');
  const messageId = randomUUID();
  db.sqlite.exec('BEGIN IMMEDIATE');
  let claimed: PendingPromptWithFiles | undefined;
  try {
    claimed = db.beginEditingPendingPrompt(pending.id);
    if (!claimed) throw new Error('待发送队列已经变化，请刷新后重试。');
    db.sqlite.prepare("INSERT INTO gemini_steer_deliveries(pending_id,conversation_id,job_id,state,message_id,updated_at) VALUES(?,?,?,'sending',?,?)")
      .run(pending.id, pending.conversation_id, jobId, messageId, new Date().toISOString());
    db.sqlite.exec('COMMIT');
  } catch (error) { db.sqlite.exec('ROLLBACK'); throw error; }
  try {
    const turnId = await send();
    const message = db.materializeSteeredPrompt(pending.id, messageId, { jobId, turnId, claimedUpdatedAt: claimed.updated_at });
    if (!message) throw new Error('本地引导记录发生变化');
    db.sqlite.prepare("UPDATE gemini_steer_deliveries SET state='delivered',turn_id=?,updated_at=? WHERE pending_id=?")
      .run(turnId, new Date().toISOString(), pending.id);
    return { ok: true, mode: 'steer', turnId, message: message.is_internal ? { id: message.id } : message };
  } catch {
    db.sqlite.prepare("UPDATE gemini_steer_deliveries SET state='uncertain',updated_at=? WHERE pending_id=?").run(new Date().toISOString(), pending.id);
    throw new Error('Gemini 引导送达未确认，内容和附件已保留为草稿，不会自动重发。请先查看当前任务结果。');
  }
}
