import { randomUUID } from 'node:crypto';
import type { AppDatabase, PendingPromptWithFiles } from './db.js';

/** Pause automatic queue dispatch before sending. An ambiguous failure stays a draft
 * across restarts; only an explicit user action can send it again. Voice already has
 * its own durable sending/acknowledgement state and does not use this claim. */
export async function deliverClaudeSteer(db: AppDatabase, pending: PendingPromptWithFiles, jobId: string,
  send: () => Promise<string>) {
  if (db.listPendingPrompts(pending.conversation_id, 'editing').some(draft => draft.id !== pending.id)) {
    throw new Error('请先完成现有草稿，再发送 Claude 引导。');
  }
  const claimed = db.beginEditingPendingPrompt(pending.id);
  if (!claimed) throw new Error('待发送队列已经变化，请刷新后重试。');
  try {
    const turnId = await send();
    const message = db.materializeSteeredPrompt(pending.id, randomUUID(), { jobId, turnId, claimedUpdatedAt: claimed.updated_at });
    if (!message) throw new Error('本地引导记录发生变化');
    return { turnId, message };
  } catch {
    throw new Error('Claude 引导送达未能确认，内容已保留为草稿，不会自动重发。请先查看当前任务结果，再决定是否继续发送。');
  }
}
