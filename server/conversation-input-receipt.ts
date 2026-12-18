import { createHash } from "node:crypto";
import type { AppDatabase } from "./db.js";

type Payload = {
  content: string; quote: string | null; useComposerDraft: boolean;
  draftReceipt?: unknown; voiceIds: string[]; model?: unknown; effort?: unknown;
  files: (Express.Multer.File & {sha256?: string})[];
};

const requestIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/** An ordinary send is distinct from an identical follow-up. Only a client
 * operation ID can identify a replay. Never inspect or consume the *new*
 * composer draft to recognize a replay of an already accepted request. */
export function conversationInputReceipt(db: AppDatabase, owner: string, conversation: string, requestId: unknown, input: Payload) {
  if (requestId === undefined) return {};
  if (typeof requestId !== "string" || !requestIdPattern.test(requestId)
      || input.files.some(file => !file.sha256)) return { error: "消息标识或附件无效，未提交。" };
  const fingerprint = createHash("sha256").update(JSON.stringify({
    ...input,
    files: input.files.map(file => [file.originalname, file.mimetype, file.size, file.sha256]),
  })).digest("hex");
  const row = db.sqlite.prepare(`SELECT conversation_id,fingerprint,source_id FROM conversation_input_receipts
    WHERE user_id=? AND request_id=?`).get(owner, requestId) as {conversation_id:string; fingerprint:string; source_id:string} | undefined;
  if (!row) return {
    record(sourceId: string) {
      if (!db.sqlite.isTransaction) throw new Error("Input receipt requires its acceptance transaction");
      db.sqlite.prepare(`INSERT INTO conversation_input_receipts(user_id,conversation_id,request_id,fingerprint,source_id)
        VALUES(?,?,?,?,?)`).run(owner, conversation, requestId, fingerprint, sourceId);
    },
  };
  if (row.conversation_id !== conversation || row.fingerprint !== fingerprint)
    return { error: "本次发送的会话、文字或附件已变化，未重复提交。请核对原消息。" };
  const pending = db.getPendingPromptForUser(row.source_id, owner);
  if (pending?.conversation_id === conversation) return { replay: { pending } };
  const completed = db.sqlite.prepare(`SELECT m.id,j.id AS job_id FROM messages m
    LEFT JOIN jobs j ON j.message_id=m.id AND j.conversation_id=m.conversation_id
    WHERE m.conversation_id=? AND m.role='user' AND m.id=COALESCE(
      (SELECT message_id FROM pending_delivery_receipts WHERE conversation_id=? AND pending_id=?),?)
    ORDER BY j.queue_seq LIMIT 1`).get(conversation,conversation,row.source_id,row.source_id) as {id:string;job_id:string|null} | undefined;
  if (!completed) return { error: "原消息已处理或被撤回，未重复发送。请核对会话记录。" };
  const job = completed.job_id ? db.getJobForUser(completed.job_id, owner) : undefined;
  return { replay: { message: { id: completed.id }, job } };
}
