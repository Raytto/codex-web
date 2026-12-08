import type { DatabaseSync } from "node:sqlite";
import type { ConversationPage, ConversationRow } from "./db.js";

export const conversationReadSql = `SELECT
  conversations.*,
  EXISTS (SELECT 1 FROM dot_sessions dot WHERE dot.user_id=conversations.user_id AND dot.conversation_id=conversations.id) AS is_dot_coordinator,
  COALESCE(conversations.last_active_at, conversations.updated_at) AS last_active_at,
  COALESCE(storage.state, 'local') AS cold_storage_state,
  COALESCE(storage.generation, 0) AS cold_storage_generation,
  COALESCE(storage.revision, 0) AS cold_storage_revision,
  storage.manifest_sha256 AS cold_storage_manifest_sha256,
  storage.archive_sha256 AS cold_storage_archive_sha256,
  storage.archive_bytes AS cold_storage_archive_bytes,
  storage.remote_path AS cold_storage_remote_path,
  storage.last_error AS cold_storage_error,
  CASE WHEN
    EXISTS (SELECT 1 FROM jobs WHERE jobs.conversation_id=conversations.id AND jobs.status='queued')
    OR EXISTS (SELECT 1 FROM pending_prompts WHERE pending_prompts.conversation_id=conversations.id AND (pending_prompts.status='queued' OR pending_prompts.steer_state IS NOT NULL))
    OR EXISTS (SELECT 1 FROM voice_submissions WHERE voice_submissions.conversation_id=conversations.id AND voice_submissions.state IN ('queued','processing','failed'))
  THEN 1 ELSE 0 END AS has_pending_work,
  (SELECT w.state FROM workflow_conversations wc JOIN workflows w ON w.id=wc.workflow_id
    WHERE wc.conversation_id=conversations.id
      AND (w.state='queued' OR (SELECT capacity FROM workflow_settings WHERE id=1)>0)) AS workflow_state,
  (SELECT count(1) FROM wake_plans WHERE wake_plans.conversation_id=conversations.id AND wake_plans.state='armed') AS active_wake_count,
  (SELECT min(deadline_at) FROM wake_plans WHERE wake_plans.conversation_id=conversations.id AND wake_plans.state='armed') AS next_wake_at,
  (SELECT mode FROM wake_plans WHERE wake_plans.conversation_id=conversations.id AND wake_plans.state='armed' LIMIT 1) AS active_wake_mode,
  (SELECT label FROM wake_plans WHERE wake_plans.conversation_id=conversations.id AND wake_plans.state='armed' LIMIT 1) AS active_wake_label,
  CASE WHEN
    conversations.status<>'idle'
    OR conversations.external_status<>'idle'
    OR EXISTS (SELECT 1 FROM jobs WHERE jobs.conversation_id=conversations.id AND jobs.status IN ('queued','running'))
    OR EXISTS (SELECT 1 FROM pending_prompts WHERE pending_prompts.conversation_id=conversations.id AND pending_prompts.status IN ('queued','editing'))
    OR EXISTS (SELECT 1 FROM wake_plans WHERE wake_plans.conversation_id=conversations.id AND wake_plans.state='armed')
  THEN 1 ELSE 0 END AS project_move_blocked
  FROM conversations
  LEFT JOIN conversation_storage AS storage ON storage.conversation_id=conversations.id
`;

// Freeze membership before evaluating per-conversation state. The outer ORDER BY
// is required because SQL does not preserve the order of a materialized CTE.
function pageSql(filter: string, order: string): string {
  return `WITH page(page_id) AS MATERIALIZED (
    SELECT id FROM conversations WHERE ${filter} ${order} LIMIT ? OFFSET ?
  )
  ${conversationReadSql}
  WHERE conversations.id IN (SELECT page_id FROM page)
  ${order}`;
}

export function listConversationPage(sqlite: DatabaseSync, userId: string, options: { projectId?: string; query?: string; limit?: number; offset?: number } = {}): ConversationPage {
  const requestedLimit = Number.isFinite(options.limit) ? Number(options.limit) : 20;
  const requestedOffset = Number.isFinite(options.offset) ? Number(options.offset) : 0;
  const limit = Math.max(1, Math.min(100, Math.trunc(requestedLimit)));
  const offset = Math.max(0, Math.trunc(requestedOffset));
  const where = ["user_id=?", "deleted_at IS NULL", "archived_at IS NULL"];
  const parameters: Array<string | number> = [userId];
  if (options.projectId) { where.push("project_id=?"); parameters.push(options.projectId); }
  const query = options.query?.trim().slice(0, 100);
  // The bound coordinator has its own extension entry. Keep direct access and
  // search intact; only ordinary project pages (including totals) omit it.
  if (options.projectId && !query) where.push("NOT EXISTS (SELECT 1 FROM dot_sessions dot WHERE dot.user_id=conversations.user_id AND dot.conversation_id=conversations.id)");
  if (query) { where.push("title LIKE ? ESCAPE '\\' COLLATE NOCASE"); parameters.push(`%${query.replace(/[\\%_]/g, "\\$&")}%`); }
  const clause = where.join(" AND ");
  const total = Number((sqlite.prepare(`SELECT count(1) AS count FROM conversations WHERE ${clause}`).get(...parameters) as { count: number }).count);
  const order = "ORDER BY CASE WHEN pinned_at IS NULL THEN 1 ELSE 0 END, sidebar_order DESC, id";
  const conversations = sqlite.prepare(pageSql(clause, order))
    .all(...parameters, limit, offset) as ConversationRow[];
  const nextOffset = offset + conversations.length;
  return { conversations, total, hasMore: nextOffset < total, nextOffset: nextOffset < total ? nextOffset : null };
}

export function listConversationBodySearchPage(sqlite: DatabaseSync, userId: string, options: { projectId?: string; query?: string; limit?: number; offset?: number } = {}): ConversationPage {
  const query = options.query?.trim().slice(0, 100);
  if (!query) return { conversations: [], total: 0, hasMore: false, nextOffset: null };
  const requestedLimit = Number.isFinite(options.limit) ? Number(options.limit) : 1;
  const requestedOffset = Number.isFinite(options.offset) ? Number(options.offset) : 0;
  const limit = Math.max(1, Math.min(20, Math.trunc(requestedLimit)));
  const offset = Math.max(0, Math.trunc(requestedOffset));
  const escaped = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
  const where = [
    "conversations.user_id=?",
    "conversations.deleted_at IS NULL",
    "conversations.archived_at IS NULL",
    "conversations.title NOT LIKE ? ESCAPE '\\' COLLATE NOCASE",
    "EXISTS (SELECT 1 FROM messages message WHERE message.conversation_id=conversations.id AND message.is_internal=0 AND message.content LIKE ? ESCAPE '\\' COLLATE NOCASE)",
  ];
  const parameters: Array<string | number> = [userId, escaped, escaped];
  if (options.projectId) { where.push("conversations.project_id=?"); parameters.push(options.projectId); }
  const order = "ORDER BY CASE WHEN conversations.pinned_at IS NULL THEN 1 ELSE 0 END, conversations.sidebar_order DESC, conversations.id";
  const rows = sqlite.prepare(pageSql(where.join(" AND "), order))
    .all(...parameters, limit + 1, offset) as ConversationRow[];
  const hasMore = rows.length > limit;
  const conversations = rows.slice(0, limit);
  const nextOffset = offset + conversations.length;
  return { conversations, total: nextOffset + (hasMore ? 1 : 0), hasMore, nextOffset: hasMore ? nextOffset : null };
}

export function listArchivedConversationPage(sqlite: DatabaseSync, userId: string, options: { query?: string; limit?: number; offset?: number } = {}): ConversationPage {
  const requestedLimit = Number.isFinite(options.limit) ? Number(options.limit) : 50;
  const requestedOffset = Number.isFinite(options.offset) ? Number(options.offset) : 0;
  const limit = Math.max(1, Math.min(100, Math.trunc(requestedLimit)));
  const offset = Math.max(0, Math.trunc(requestedOffset));
  const where = ["user_id=?", "deleted_at IS NULL", "archived_at IS NOT NULL"];
  const parameters: Array<string | number> = [userId];
  const query = options.query?.trim().slice(0, 100);
  if (query) { where.push("title LIKE ? ESCAPE '\\' COLLATE NOCASE"); parameters.push(`%${query.replace(/[\\%_]/g, "\\$&")}%`); }
  const clause = where.join(" AND ");
  const total = Number((sqlite.prepare(`SELECT count(1) AS count FROM conversations WHERE ${clause}`).get(...parameters) as { count: number }).count);
  const conversations = sqlite.prepare(pageSql(clause, "ORDER BY archived_at DESC,id"))
    .all(...parameters, limit, offset) as ConversationRow[];
  const nextOffset = offset + conversations.length;
  return { conversations, total, hasMore: nextOffset < total, nextOffset: nextOffset < total ? nextOffset : null };
}
