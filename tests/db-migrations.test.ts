import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AppDatabase } from "../server/db.js";
import { MODEL_CAPACITY_CONTINUATION_PROMPT } from "../server/internal-messages.js";
import { ParaStore } from "../server/para-store.js";
import { LEGACY_USER_ID } from "../server/db.js";

test("PARA order migration preserves existing board identities and survives reopen", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "para-order-upgrade-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = new AppDatabase(root, undefined, false);
  const store = new ParaStore(first);
  const a = store.createBoard(LEGACY_USER_ID, "existing A", null);
  const b = store.createBoard(LEGACY_USER_ID, "existing B", null);
  first.sqlite.prepare("UPDATE para_boards SET created_at=? WHERE id=?").run("2026-09-28T00:00:00Z", a.id);
  first.sqlite.exec("ALTER TABLE para_boards DROP COLUMN position; DELETE FROM schema_migrations WHERE version=2026093001");
  first.close();
  const upgraded = new AppDatabase(root, undefined, false);
  const upgradedStore = new ParaStore(upgraded);
  assert.deepEqual(upgradedStore.boards(LEGACY_USER_ID).map((board) => board.id), [a.id, b.id]);
  upgradedStore.reorderBoards(LEGACY_USER_ID, b.id, a.id, "before");
  upgraded.close();
  const reopened = new AppDatabase(root, undefined, false);
  assert.deepEqual(new ParaStore(reopened).boards(LEGACY_USER_ID).map((board) => board.id), [b.id, a.id]);
  assert.deepEqual(reopened.sqlite.prepare("PRAGMA foreign_key_check").all(), []);
  reopened.close();
});

test("remote snapshot lookups stay indexed on an upgraded database", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "remote-lookup-upgrade-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const old = new AppDatabase(root, undefined, false);
  old.sqlite.exec(`DROP INDEX jobs_message_idx; DROP INDEX files_message_idx;
    DROP INDEX remote_thread_items_message_idx; DELETE FROM schema_migrations WHERE version=2026121401;`);
  old.close();
  const db = new AppDatabase(root, undefined, false);
  try {
    const plan = (sql: string) => db.sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all().map(r => r.detail).join("\n");
    const join = plan(`SELECT DISTINCT item.turn_id FROM remote_thread_items item
      JOIN jobs job ON job.message_id=item.message_id
      WHERE item.executor_id='e' AND item.thread_id='t' AND item.conversation_id='c'`);
    assert.match(join, /SEARCH job USING (?:COVERING )?INDEX jobs_message_idx/);
    for (const table of ["jobs", "files", "remote_thread_items"]) {
      assert.match(plan(`SELECT 1 FROM ${table} WHERE message_id='m'`), /SEARCH .*message_idx/);
    }
  } finally { db.close(); }
});

test("new cross-layer schema changes are versioned and idempotent", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-schema-migrations-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = new AppDatabase(root, undefined, false);
  const migrations = (first.sqlite.prepare("SELECT version,name FROM schema_migrations ORDER BY version").all() as Array<{ version: number; name: string }>)
    .map((row) => ({ version: row.version, name: row.name }));
  assert.deepEqual(migrations, [
    { version: 2026080401, name: "wake-plan-prompt-revision" },
    { version: 2026080402, name: "job-finalization-saga-and-file-hash" },
    { version: 2026080403, name: "conversation-tombstone-gc" },
    { version: 2026080404, name: "remote-worker-device-credentials" },
    { version: 2026080405, name: "terminal-job-finalization-reconciliation" },
    { version: 2026080406, name: "unique-active-project-thread" },
    { version: 2026080801, name: "tus-resumable-uploads" },
    { version: 2026080901, name: "public-file-sharing-and-audit" },
    { version: 2026081201, name: "conversation-optional-capability-state" },
    { version: 2026081501, name: "agent-wake-new-conversation" },
    { version: 2026081502, name: "conversation-unread-message-anchor" },
    { version: 2026081503, name: "personal-memory-pipeline" },
    { version: 2026081504, name: "hide-personal-context-progress-echoes" },
    { version: 2026081601, name: "voice-lexicon-pipeline" },
    { version: 2026081602, name: "remove-run-auto-pins" },
    { version: 2026081603, name: "personal-memory-management" },
    { version: 2026081701, name: "codex-conversation-title-audit" },
    { version: 2026082001, name: "allow-multiple-agent-wake-plans" },
    { version: 2026082002, name: "scheduled-message-identity" },
    { version: 2026082101, name: "executor-codex-account-quota-scope" },
    { version: 2026082201, name: "conversation-cold-storage" },
    { version: 2026082202, name: "codex-quota-reset-time" },
    { version: 2026082401, name: "voice-recording-storage" },
    { version: 2026082501, name: "login-throttle" },
    { version: 2026082601, name: "voice-transcription-idempotency" },
    { version: 2026082602, name: "reader-sources-and-annotations" },
    { version: 2026082603, name: "reader-storage-state-columns" },
    { version: 2026082604, name: "reader-storage-archive-metadata" },
    { version: 2026090701, name: "hide-capacity-continuation-messages" },
    { version: 2026090801, name: "durable-job-attempts" },
    { version: 2026090802, name: "worker-enrollment-and-rotation" },
    { version: 2026092301, name: "durable-task-recovery" },
    { version: 2026092302, name: "codex-reset-credit-snapshots" },
    { version: 2026092903, name: "para-board-v1" },
    { version: 2026093001, name: "para-board-order" },
    { version: 2026093002, name: "para-sidebar-projects" },
    { version: 2026093003, name: "para-default-hidden" },
    { version: 2026093004, name: "personal-kanban-lifecycle" },
    { version: 2026093005, name: "public-share-expiry" },
    { version: 2026101001, name: "project-recurring-tasks" },
    { version: 2026101401, name: "durable-voice-submissions" },
    { version: 2026101402, name: "opportunity-cards" },
    { version: 2026101403, name: "opportunity-topic-order" },
    { version: 2026101404, name: "opportunity-feedback-learning" },
    { version: 2026101405, name: "opportunity-project-knowledge" },
    { version: 2026101701, name: "opportunity-images" },
    { version: 2026101702, name: "file-presentation-versions" },
    { version: 2026101801, name: "judgment-book-v1" },
    { version: 2026101901, name: "opportunity-background-voice-feedback" },
    { version: 2026102301, name: "agent-engine-sessions" },
    { version: 2026102302, name: "codex-auto-reset-uses" },
    { version: 2026102801, name: "opportunity-backlog" },
    { version: 2026102901, name: "opportunity-upload-base-revision" },
    { version: 2026110501, name: "pp-dot-v1" },
    { version: 2026110701, name: "conversation-voice" },
    { version: 2026110702, name: "job-event-sequence-retention" },
    { version: 2026110703, name: "storage-lifecycle-v1" },
    { version: 2026110801, name: "personal-memory-codex-audit" },
    { version: 2026110802, name: "durable-complete-workflows" },
    { version: 2026110803, name: "workflow-execution-ack" },
    { version: 2026110804, name: "transcription-provider" },
    { version: 2026110901, name: "composer-draft-voice-links" },
    { version: 2026110902, name: "codex-auto-reset-preferences" },
    { version: 2026110903, name: "voice-deferred-steering" },
    { version: 2026111001, name: "durable-remote-controlled-turns" },
    { version: 2026111101, name: "storage-file-chunk-layout" },
    { version: 2026111901, name: "claude-engine-sessions" },
    { version: 2026112301, name: "external-workflow-continuations" },
    { version: 2026112601, name: "durable-job-callback-receipts" },
    { version: 2026112602, name: "latest-final-reply-status" },
    { version: 2026112701, name: "project-text-tool-policy" },
    { version: 2026113001, name: "workflow-queued-results-independent" },
    { version: 2026120101, name: "personal-context-delivery-receipts" },
    { version: 2026120102, name: "job-event-stream-codec" },
    { version: 2026120103, name: "stream-checkpoint-reference-index" },
    { version: 2026120501, name: "voice-action-slots" },
    { version: 2026120502, name: "waiting-steer-actions" },
    { version: 2026121001, name: "message-final-choice-binding" },
    { version: 2026121002, name: "conversation-creation-receipts" },
    { version: 2026121003, name: "storage-final-verification-queue" },
    { version: 2026121101, name: "workflow-validation-waits" },
    { version: 2026121401, name: "remote-message-lookup-indexes" },
    { version: 2026121801, name: "storage-persistent-file-work" },
    { version: 2026121802, name: "foreground-upload-capacity" },
    { version: 2026121803, name: "storage-incremental-inventory" },
    { version: 2026121804, name: "remote-result-deliveries" },
    { version: 2026121805, name: "pending-voice-edits" },
    { version: 2026121806, name: "voice-transcription-token-usage" },
    { version: 2026121901, name: "voice-submission-retries" },
    { version: 2026121902, name: "pending-steer-targets" },
    { version: 2026121903, name: "conversation-workflow-ownership" },
    { version: 2026121904, name: "reply-execution-selection" },
  ]);
  assert.deepEqual((first.sqlite.prepare("PRAGMA table_info(personal_memory_runs)").all() as Array<{name:string}>).filter(column => ["provider", "reasoning_effort", "runtime_verified"].includes(column.name)).map(column => column.name), ["provider", "reasoning_effort", "runtime_verified"]);
  const chunkEpoch=first.sqlite.prepare("SELECT updated_at FROM storage_scan_state WHERE name='file-chunk-policy-v2'").get()!.updated_at;
  assert.equal(first.sqlite.prepare("SELECT 1 FROM storage_scan_state WHERE name='local-protection-policy'").get(),undefined,'schema migration must not activate any instance policy');
  first.sqlite.prepare("INSERT INTO storage_final_queue(kind,subject_id,user_id,queued_at,attempt_at,next_attempt_at,failures,error) VALUES('file','fixture','fixture',1,2,3,1,'interrupted')").run();
  first.close();
  const reopened = new AppDatabase(root, undefined, false);
  assert.equal(reopened.sqlite.prepare("SELECT 1 FROM storage_scan_state WHERE name='local-protection-policy'").get(),undefined);
  assert.deepEqual({...reopened.sqlite.prepare("SELECT attempt_at,next_attempt_at,failures,error FROM storage_final_queue WHERE subject_id='fixture'").get()},{attempt_at:2,next_attempt_at:3,failures:1,error:'interrupted'});
  assert.equal(reopened.sqlite.prepare("SELECT updated_at FROM storage_scan_state WHERE name='file-chunk-policy-v2'").get()!.updated_at,chunkEpoch);
  assert.equal((reopened.sqlite.prepare("SELECT count(*) AS value FROM schema_migrations").get() as { value: number }).value, migrations.length);
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(conversation_voice_state)").all() as Array<{name:string}>).some(column => column.name === "delegated_seq"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(job_recovery_checkpoints)").all() as Array<{ name: string }>).some((column) => column.name === "checkpoint_json"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(jobs)").all() as Array<{ name: string }>).some((column) => column.name === "finalization_state"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(remote_worker_credentials)").all() as Array<{ name: string }>).some((column) => column.name === "token_hash"));
  assert.ok((reopened.sqlite.prepare("PRAGMA index_list(conversations)").all() as Array<{ name: string }>).some((index) => index.name === "conversations_active_project_thread_idx"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(resumable_uploads)").all() as Array<{ name: string }>).some((column) => column.name === "offset"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(public_file_shares)").all() as Array<{ name: string }>).some((column) => column.name === "enabled"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(public_file_share_assets)").all() as Array<{ name: string }>).some((column) => column.name === "source_ref"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(public_share_access_events)").all() as Array<{ name: string }>).some((column) => column.name === "ip_address"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(public_share_access_rollups)").all() as Array<{ name: string }>).some((column) => column.name === "access_count"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(conversations)").all() as Array<{ name: string }>).some((column) => column.name === "optional_capabilities_json"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(wake_plans)").all() as Array<{ name: string }>).some((column) => column.name === "new_conversation"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(wake_plans)").all() as Array<{ name: string }>).some((column) => column.name === "target_conversation_id"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(conversations)").all() as Array<{ name: string }>).some((column) => column.name === "unread_anchor_message_id"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(conversations)").all() as Array<{ name: string }>).some((column) => column.name === "personal_context_revision"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(personal_memory_entries)").all() as Array<{ name: string }>).some((column) => column.name === "canonical_key"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(personal_memory_entries)").all() as Array<{ name: string }>).some((column) => column.name === "review_state"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(conversation_storage)").all() as Array<{ name: string }>).some((column) => column.name === "manifest_sha256"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(codex_quota_snapshots)").all() as Array<{ name: string }>).some((column) => column.name === "reset_at"));
  assert.ok((reopened.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='trigger'").all() as Array<{ name: string }>).some((trigger) => trigger.name === "conversations_storage_init"));
  assert.ok((reopened.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='trigger'").all() as Array<{ name: string }>).some((trigger) => trigger.name === "personal_memory_enqueue_user_message"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(voice_transcriptions)").all() as Array<{ name: string }>).some((column) => column.name === "selected_terms_json"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(voice_transcriptions)").all() as Array<{ name: string }>).some((column) => column.name === "audio_relative_path"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(voice_transcriptions)").all() as Array<{ name: string }>).some((column) => column.name === "audio_storage_state"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(voice_transcriptions)").all() as Array<{ name: string }>).some((column) => column.name === "client_recording_id"));
  assert.ok((reopened.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all() as Array<{ name: string }>).some((table) => table.name === "reading_sources"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(reading_source_versions)").all() as Array<{ name: string }>).some((column) => column.name === "storage_generation"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(reading_source_versions)").all() as Array<{ name: string }>).some((column) => column.name === "storage_archive_sha256"));
  assert.ok((reopened.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all() as Array<{ name: string }>).some((table) => table.name === "reading_annotations"));
  assert.ok((reopened.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all() as Array<{ name: string }>).some((table) => table.name === "voice_transcription_receipts"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(voice_recording_storage_audit)").all() as Array<{ name: string }>).some((column) => column.name === "remote_path" || column.name === "to_state"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(voice_lexicon_terms)").all() as Array<{ name: string }>).some((column) => column.name === "rank_index"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(conversation_title_audits)").all() as Array<{ name: string }>).some((column) => column.name === "request_sha256"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((column) => column.name === "is_scheduled"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((column) => column.name === "is_internal"));
  assert.ok((reopened.sqlite.prepare("PRAGMA table_info(executor_codex_account_state)").all() as Array<{ name: string }>).some((column) => column.name === "active_account_id"));
  assert.equal((reopened.sqlite.prepare("PRAGMA index_list(wake_plans)").all() as Array<{ name: string }>).some((index) => index.name === "wake_plans_active_creator_idx"), false);
  reopened.close();

  const legacy = new AppDatabase(root, undefined, false);
  legacy.sqlite.exec("CREATE UNIQUE INDEX wake_plans_active_creator_idx ON wake_plans(created_by_job_id) WHERE state='armed' AND created_by_job_id IS NOT NULL");
  legacy.sqlite.prepare("DELETE FROM schema_migrations WHERE version=2026082001").run();
  legacy.close();
  const migrated = new AppDatabase(root, undefined, false);
  assert.equal((migrated.sqlite.prepare("PRAGMA index_list(wake_plans)").all() as Array<{ name: string }>).some((index) => index.name === "wake_plans_active_creator_idx"), false);
  migrated.close();
});

test("capacity continuation migration hides legacy observer imports without deleting their audit row", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-internal-continuation-migration-"));
  let db: AppDatabase | undefined = new AppDatabase(root);
  context.after(() => {
    db?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const project = db.createProject(crypto.randomUUID(), "00000000-0000-4000-8000-000000000001", "work", "E:\\work", "remote:worker-a");
  const conversation = db.createConversation(crypto.randomUUID(), "容量续接", undefined, undefined, project.id);
  db.updateConversation(conversation.id, { codexThreadId: "thread-capacity-migration" });
  const messageId = crypto.randomUUID();
  db.addMessage({
    id: messageId, conversation_id: conversation.id, role: "user",
    content: MODEL_CAPACITY_CONTINUATION_PROMPT, created_at: "2026-09-07T08:00:00.000Z",
  });
  db.sqlite.prepare(`
    INSERT INTO remote_thread_items(executor_id,thread_id,turn_id,item_id,conversation_id,message_id,role,created_at)
    VALUES('remote:worker-a','thread-capacity-migration','turn-capacity','user-capacity',?,?,'user','2026-09-07T08:00:00.000Z')
  `).run(conversation.id, messageId);
  db.sqlite.prepare("UPDATE messages SET is_internal=0 WHERE id=?").run(messageId);
  db.sqlite.prepare("DELETE FROM schema_migrations WHERE version=2026090701").run();
  db.close();
  db = new AppDatabase(root);

  assert.equal(db.getMessage(messageId)?.is_internal, 1);
  assert.deepEqual(db.listMessages(conversation.id), []);
  assert.deepEqual(db.listMessagesPage(conversation.id)?.messages, []);
  assert.equal((db.sqlite.prepare("SELECT count(*) AS value FROM messages WHERE id=?").get(messageId) as { value: number }).value, 1);
});

test("terminal finalization migration clears published journals without hiding recoverable work", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-terminal-finalization-migration-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = new AppDatabase(root, undefined, false);
  const rows = ["published", "terminal-empty", "db-committed", "terminal-pending"].map((label) => {
    const conversation = first.createConversation(crypto.randomUUID(), label);
    return first.createJob(crypto.randomUUID(), conversation.id);
  });
  first.sqlite.prepare("UPDATE jobs SET status='completed',finalization_state='published',finalization_payload='legacy' WHERE id=?").run(rows[0].id);
  first.sqlite.prepare("UPDATE jobs SET status='failed',finalization_state='staging',finalization_payload=NULL,finalization_error='legacy' WHERE id=?").run(rows[1].id);
  first.sqlite.prepare("UPDATE jobs SET status='completed',finalization_state='db_committed',finalization_payload='recover' WHERE id=?").run(rows[2].id);
  first.sqlite.prepare("UPDATE jobs SET status='failed',finalization_state='staging',finalization_payload='recover' WHERE id=?").run(rows[3].id);
  first.sqlite.prepare("DELETE FROM schema_migrations WHERE version=2026080405").run();
  first.close();

  const reopened = new AppDatabase(root, undefined, false);
  assert.deepEqual(
    rows.map((row) => {
      const job = reopened.getJob(row.id);
      return [job?.finalization_state, job?.finalization_payload, job?.finalization_error];
    }),
    [
      ["published", null, null],
      ["published", null, null],
      ["db_committed", "recover", null],
      ["staging", "recover", null],
    ],
  );
  reopened.close();
});

test("run auto-pin migration removes only pins written during a job", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-run-auto-pin-migration-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = new AppDatabase(root, undefined, false);
  const automatic = first.createConversation(crypto.randomUUID(), "automatic");
  const manual = first.createConversation(crypto.randomUUID(), "manual");
  const job = first.createJob(crypto.randomUUID(), automatic.id);
  first.sqlite.prepare("UPDATE jobs SET created_at=?,updated_at=? WHERE id=?")
    .run("2026-08-16T00:00:00.000Z", "2026-08-16T00:05:00.000Z", job.id);
  first.sqlite.prepare("UPDATE conversations SET pinned_at=? WHERE id=?").run("2026-08-16T00:01:00.000Z", automatic.id);
  first.sqlite.prepare("UPDATE conversations SET pinned_at=? WHERE id=?").run("2026-08-16T00:06:00.000Z", manual.id);
  first.sqlite.prepare("DELETE FROM schema_migrations WHERE version=2026081602").run();
  first.close();

  const reopened = new AppDatabase(root, undefined, false);
  assert.equal(reopened.getConversation(automatic.id)?.pinned_at, null);
  assert.equal(reopened.getConversation(manual.id)?.pinned_at, "2026-08-16T00:06:00.000Z");
  reopened.close();
});

test("Remote Worker credential foundation stores only hashes and rotates atomically", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-web-worker-credentials-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const db = new AppDatabase(root, undefined, false);
  const workerId = crypto.randomUUID();
  db.registerRemoteWorker({
    id: workerId, machine_name: "credential-test", platform: "win32-x64", protocol_version: 5,
    worker_version: "1.15.0", worker_release: null, worker_commit: null, worker_update_capable: 1,
    codex_version: "test", capacity: 1,
  });
  const firstId = crypto.randomUUID();
  const secondId = crypto.randomUUID();
  db.issueRemoteWorkerCredential(workerId, firstId, "a".repeat(64));
  db.issueRemoteWorkerCredential(workerId, secondId, "b".repeat(64));
  const rows = db.listRemoteWorkerCredentials(workerId);
  assert.equal(rows.find((row) => row.credential_id === firstId)?.state, "retired");
  assert.equal(rows.find((row) => row.credential_id === firstId)?.replaced_by, secondId);
  assert.equal(rows.find((row) => row.credential_id === secondId)?.state, "active");
  assert.deepEqual((db.sqlite.prepare("PRAGMA table_info(remote_worker_credentials)").all() as Array<{ name: string }>).some((column) => column.name === "token"), false);
  assert.equal(db.revokeRemoteWorkerCredential(workerId, secondId), true);
  assert.equal(db.listRemoteWorkerCredentials(workerId).some((row) => row.state === "active"), false);
  db.close();
});

test("PARA sidebar migration starts from activity and preserves card order, data and manual order on reopen", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "para-sidebar-upgrade-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = new AppDatabase(root, undefined, false), store = new ParaStore(first);
  const board = store.createBoard(LEGACY_USER_ID, "existing", null);
  const a = store.createProject(LEGACY_USER_ID, board.id, "A"), b = store.createProject(LEGACY_USER_ID, board.id, "B");
  first.sqlite.prepare("UPDATE para_projects SET updated_at=? WHERE id=?").run("2026-01-01T00:00:00Z", a.id);
  const conversation = first.createConversation(crypto.randomUUID(), "recent work", { model: "gpt-6-sol", reasoningEffort: "medium" }, LEGACY_USER_ID);
  store.linkConversation(LEGACY_USER_ID, a.id, conversation.id);
  first.sqlite.prepare("UPDATE conversations SET last_active_at=? WHERE id=?").run("2099-01-01T00:00:00Z", conversation.id);
  const before = [a.id, b.id].map((id) => { const { sidebar_order, ...row } = first.sqlite.prepare("SELECT * FROM para_projects WHERE id=?").get(id)!; void sidebar_order; return row; });
  first.sqlite.exec(`DROP TRIGGER para_sidebar_event; DROP TRIGGER para_sidebar_conversation_activity; DROP TRIGGER para_sidebar_resource_activity;
    DROP INDEX para_projects_sidebar; DROP INDEX para_conversations_activity; DROP INDEX para_resources_activity; ALTER TABLE para_projects DROP COLUMN sidebar_order; DELETE FROM schema_migrations WHERE version=2026093002;`);
  first.close();
  const upgraded = new AppDatabase(root, undefined, false), after = new ParaStore(upgraded);
  assert.deepEqual(after.sidebarProjects(LEGACY_USER_ID, board.id, "", false, 5, 0).projects.map((p) => p.id), [a.id, b.id]);
  assert.deepEqual([a.id, b.id].map((id) => { const { sidebar_order, ...row } = upgraded.sqlite.prepare("SELECT * FROM para_projects WHERE id=?").get(id)!; void sidebar_order; return row; }), before);
  after.reorderSidebarProjects(LEGACY_USER_ID, b.id, a.id, "before"); upgraded.close();
  const reopened = new AppDatabase(root, undefined, false);
  assert.deepEqual(new ParaStore(reopened).sidebarProjects(LEGACY_USER_ID, board.id, "", false, 5, 0).projects.map((p) => p.id), [b.id, a.id]);
  assert.deepEqual(reopened.sqlite.prepare("PRAGMA foreign_key_check").all(), []); reopened.close();
});


test("opportunity order migration preserves old identities and order across reopen", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opportunity-order-migration-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = new AppDatabase(root);
  const project = first.createProject(crypto.randomUUID(), LEGACY_USER_ID, "Server", root, "tenant-local");
  const insert = first.sqlite.prepare("INSERT INTO opportunity_topics(id,user_id,project_id,name,goal,created_at,updated_at) VALUES(?,?,?,?,?,?,?)");
  for (const [id, time] of [["b", "2026-10-14T00:00:00Z"], ["a", "2026-10-14T00:00:00Z"], ["c", "2026-10-15T00:00:00Z"]]) insert.run(id, LEGACY_USER_ID, project.id, id, "goal", time, time);
  first.sqlite.exec("DROP INDEX opportunity_topics_order; ALTER TABLE opportunity_topics DROP COLUMN position; DELETE FROM schema_migrations WHERE version=2026101403");
  first.close();
  const migrated = new AppDatabase(root);
  assert.deepEqual(migrated.sqlite.prepare("SELECT id,position FROM opportunity_topics ORDER BY position").all().map(row=>({...row})), [{id:"a",position:0},{id:"b",position:1},{id:"c",position:2}]);
  migrated.sqlite.exec("UPDATE opportunity_topics SET position=5 WHERE id='a'");
  migrated.close();
  const reopened = new AppDatabase(root);
  assert.equal(reopened.sqlite.prepare("SELECT position FROM opportunity_topics WHERE id='a'").get()?.position,5);
  assert.deepEqual(reopened.sqlite.prepare("PRAGMA foreign_key_check").all(),[]);
  reopened.close();
});

test("feedback learning upgrade retains old topics and starts with all feedback unread", context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opportunity-learning-migration-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = new AppDatabase(root, undefined, false);
  const project = first.createProject(crypto.randomUUID(), LEGACY_USER_ID, "Server", root, "tenant-local");
  first.sqlite.prepare("INSERT INTO opportunity_topics(id,user_id,project_id,name,goal,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run("existing", LEGACY_USER_ID, project.id, "Existing", "goal", "now", "now");
  first.sqlite.exec("DROP TABLE opportunity_feedback_learning; ALTER TABLE opportunity_topics DROP COLUMN feedback_watermark; ALTER TABLE opportunity_topics DROP COLUMN feedback_learned_at; ALTER TABLE opportunity_topics DROP COLUMN knowledge_path; DELETE FROM schema_migrations WHERE version IN (2026101404,2026101405)");first.close();
  const upgraded = new AppDatabase(root, undefined, false);
  assert.equal(upgraded.sqlite.prepare("SELECT feedback_watermark FROM opportunity_topics WHERE id='existing'").get()?.feedback_watermark, 0);
  upgraded.sqlite.exec("UPDATE opportunity_topics SET feedback_watermark=17,feedback_learned_at='learned' WHERE id='existing'");upgraded.close();
  const reopened = new AppDatabase(root, undefined, false);
  assert.equal(reopened.sqlite.prepare("SELECT feedback_watermark FROM opportunity_topics WHERE id='existing'").get()?.feedback_watermark, 17);
  assert.deepEqual(reopened.sqlite.prepare("PRAGMA foreign_key_check").all(), []);reopened.close();
});
