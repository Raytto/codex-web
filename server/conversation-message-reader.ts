import type { AppDatabase, FileRow, MessagePage, MessageRow } from "./db.js";
import { isDeliverablePath } from "./paths.js";
import { voicePresentation } from "./voice-presentation.js";
import { replySelections } from "./reply-selection.js";

function presentMessages(db: AppDatabase, conversationId: string, messages: MessageRow[], files: FileRow[]) {
  const selections = replySelections(db.sqlite, conversationId, messages.filter(m => m.role === "assistant").map(m => m.id));
  const byMessage = new Map<string, FileRow[]>();
  for (const file of files) {
    if (!file.message_id || (file.kind !== "upload" && !isDeliverablePath(file.relative_path))) continue;
    const group = byMessage.get(file.message_id);
    if (group) group.push(file);
    else byMessage.set(file.message_id, [file]);
  }
  return messages.map(message => ({
    ...message, ...(message.role === "assistant" ? selections.get(message.id) : undefined),
    files: byMessage.get(message.id) ?? [],
  }));
}

function visibleHistory(db: AppDatabase, conversationId: string, voice: ReturnType<typeof voicePresentation>) {
  const stored = db.sqlite.prepare("SELECT * FROM messages WHERE conversation_id=? AND is_internal=0 ORDER BY created_at,id")
    .all(conversationId) as MessageRow[];
  return [...stored.filter(message => !voice.hidden.has(message.id)), ...voice.messages]
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

export function readConversationMessages(db: AppDatabase, conversationId: string) {
  const messages = visibleHistory(db, conversationId, voicePresentation(db, conversationId));
  const files = db.sqlite.prepare("SELECT * FROM files WHERE conversation_id=? AND message_id IS NOT NULL ORDER BY created_at,rowid")
    .all(conversationId) as FileRow[];
  return presentMessages(db, conversationId, messages, files);
}

export function readConversationPage(db: AppDatabase, conversationId: string, beforeId?: string, limit = 30): MessagePage | undefined {
  const size = Math.min(100, Math.max(1, Math.trunc(limit)));
  const voice = voicePresentation(db, conversationId);
  let messages: MessageRow[];
  let hasMore: boolean;
  if (voice.active) {
    const history = visibleHistory(db, conversationId, voice);
    const end = beforeId ? history.findIndex(message => message.id === beforeId) : history.length;
    if (end < 0) return undefined;
    messages = history.slice(Math.max(0, end - size), end);
    hasMore = end > size;
  } else {
    let rows: MessageRow[];
    if (beforeId) {
      const cursor = db.getMessage(beforeId);
      if (!cursor || cursor.conversation_id !== conversationId) return undefined;
      rows = db.sqlite.prepare(`
        SELECT * FROM messages WHERE conversation_id=? AND is_internal=0
        AND (created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC,id DESC LIMIT ?
      `).all(conversationId, cursor.created_at, cursor.created_at, cursor.id, size + 1) as MessageRow[];
    } else {
      rows = db.sqlite.prepare(`
        SELECT * FROM messages WHERE conversation_id=? AND is_internal=0 ORDER BY created_at DESC,id DESC LIMIT ?
      `).all(conversationId, size + 1) as MessageRow[];
    }
    hasMore = rows.length > size;
    messages = rows.slice(0, size).reverse();
  }
  if (!messages.length) return { messages: [], hasMore: false, nextCursor: null };
  const ids = messages.map(message => message.id);
  const files = db.sqlite.prepare(`
    SELECT * FROM files WHERE conversation_id=? AND message_id IN (${ids.map(() => "?").join(",")}) ORDER BY created_at,rowid
  `).all(conversationId, ...ids) as FileRow[];
  return { messages: presentMessages(db, conversationId, messages, files), hasMore, nextCursor: hasMore ? messages[0].id : null };
}
