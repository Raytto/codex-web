import { randomUUID } from 'node:crypto';
import type { AppDatabase, MessageRow } from './db.js';
import { choicesForActivity, choiceMessageId } from '../remote-worker/src/conversation-choices.js';

/** Transport deduplication only; no unanswered question state or new Job.
 * A restart fails closed for pre-existing executions, including ambiguous sends. */
export class ConversationChoiceReplies {
  private readonly preexisting: Set<string>;
  private readonly token = randomUUID();
  private readonly sends = new Map<string, { jobId: string; option: string; result: Promise<MessageRow> }>();
  constructor(private readonly db: AppDatabase, private readonly steer: (jobId: string, text: string) => Promise<string>, private readonly changed: (conversationId: string) => void) { this.preexisting = new Set(db.sqlite.prepare("SELECT id FROM jobs WHERE status='running'").all().map(r => String(r.id))); }
  private active(userId: string, jobId: string) {
    const job = this.db.getJobForUser(jobId, userId);
    if (!job || job.status !== 'running' || job.agent_model?.startsWith('antigravity:')
      || this.preexisting.has(jobId)) throw new Error('当前反馈已不可快捷回复，请使用普通输入框。');
    return job;
  }
  session(userId: string, jobId: string) {
    this.active(userId, jobId);
    // Read ordinary acknowledged messages even when the chat has paged them
    // out. This is the existing steer receipt, not a persisted question state.
    const replies = this.db.sqlite.prepare(`SELECT m.id,m.content FROM remote_steered_inputs r JOIN messages m ON m.id=r.message_id
      WHERE r.job_id=? AND m.id LIKE ? ORDER BY m.created_at`).all(jobId, `choice-${jobId}-%`) as Array<{id:string;content:string}>;
    return { token: this.token, replies };
  }
  async reply(userId: string, jobId: string, input: { token?: unknown; seq?: unknown; question?: unknown; option?: unknown }): Promise<MessageRow> {
    if (input.token !== this.token || !Number.isSafeInteger(input.seq) || !Number.isSafeInteger(input.question) || typeof input.option !== 'string') throw new Error('选项已失效，请刷新当前反馈。');
    const seq = input.seq as number, question = input.question as number, option = input.option;
    const job = this.active(userId, jobId), id = choiceMessageId(jobId, seq, question);
    const receipt = this.db.getMessage(id);
    if (receipt?.conversation_id === job.conversation_id) return receipt;
    for (const [key, send] of this.sends) if (this.db.getJob(send.jobId)?.status !== 'running') this.sends.delete(key);
    const previous = this.sends.get(id);
    if (previous) { if (previous.option !== option) throw new Error('此处已提交选择，请等待确认。'); return previous.result; }
    const events = this.db.listRecentEventsWithRetainedUpdates(jobId, 50, 5)
      .map(e => ({ ...JSON.parse(e.payload), seq: e.seq }));
    const activity = events.find(e => e.seq === seq);
    const choice = activity && choicesForActivity(activity)[question];
    if (!choice?.options.includes(option)) throw new Error('原阶段反馈已退场或选项不再有效。');
    const result = Promise.resolve().then(async () => {
      this.active(userId, jobId);
      const turnId = await this.steer(jobId, option);
      // This is the ordinary user-message/steer receipt, only after transport
      // acknowledgement. Composer drafts, files, queues and event logs are untouched.
      const message: MessageRow = { id, conversation_id: job.conversation_id, role: 'user', content: option, created_at: new Date().toISOString() };
      this.db.sqlite.exec('BEGIN IMMEDIATE');
      try {
        this.db.addMessage(message);
        this.db.sqlite.prepare('INSERT INTO remote_steered_inputs(message_id,job_id,turn_id) VALUES(?,?,?)').run(id,jobId,turnId);
        this.db.sqlite.exec('COMMIT');
      } catch (error) { this.db.sqlite.exec('ROLLBACK'); throw error; }
      this.changed(job.conversation_id); return message;
    });
    // A timeout/unknown acknowledgement must not cause automatic redelivery.
    this.sends.set(id, { jobId, option, result });
    return result;
  }
}
