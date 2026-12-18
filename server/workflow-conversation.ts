import type { DatabaseSync } from "node:sqlite";

/** A conversation permanently owns one task. Its execution epochs, admission
 * order and completion receipts can change independently of that identity. */
export function installConversationOwnership(sql: DatabaseSync): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS workflow_prior_results(
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, epoch INTEGER NOT NULL, state TEXT NOT NULL, phase TEXT NOT NULL, reason TEXT NOT NULL,
      closing_job TEXT, evidence TEXT, updated_at TEXT NOT NULL, PRIMARY KEY(workflow_id,revision));
    CREATE TABLE IF NOT EXISTS workflow_prior_releases(
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      instance TEXT NOT NULL, request_id INTEGER NOT NULL, sha TEXT NOT NULL, PRIMARY KEY(workflow_id,instance,request_id));
    CREATE VIEW IF NOT EXISTS workflow_open_releases AS SELECT r.* FROM workflow_releases r
      WHERE NOT EXISTS(SELECT 1 FROM workflow_prior_releases p WHERE p.workflow_id=r.workflow_id
        AND p.instance=r.instance AND p.request_id=r.request_id AND p.sha=r.sha);
    CREATE INDEX IF NOT EXISTS workflow_conversations_owner ON workflow_conversations(workflow_id,conversation_id);
    CREATE INDEX IF NOT EXISTS workflow_runs_owner ON workflow_runs(workflow_id,settled);
    CREATE TRIGGER IF NOT EXISTS workflow_followup BEFORE UPDATE OF state ON workflows
      WHEN OLD.state IN ('completed','aborted') AND NEW.state='queued'
    BEGIN
      INSERT INTO workflow_prior_results VALUES(OLD.id,OLD.revision,OLD.epoch,OLD.state,OLD.phase,OLD.reason,
        OLD.closing_job,OLD.evidence,OLD.updated_at);
      INSERT OR REPLACE INTO workflow_prior_releases SELECT * FROM workflow_releases WHERE workflow_id=OLD.id;
      DELETE FROM workflow_validation_waits WHERE workflow_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS workflow_retrack_release AFTER UPDATE ON workflow_releases
    BEGIN
      DELETE FROM workflow_prior_releases WHERE workflow_id=NEW.workflow_id AND instance=NEW.instance AND request_id=NEW.request_id;
    END;
    DROP TRIGGER IF EXISTS workflow_attach_job;
    DROP TRIGGER IF EXISTS workflow_attach_pending;
    DROP TRIGGER IF EXISTS workflow_attach_pending_ready;
    DROP TRIGGER IF EXISTS workflow_attach_wake;
    DROP TRIGGER IF EXISTS workflow_attach_voice;
  `);
  const voice = sql.prepare("SELECT 1 FROM pragma_table_info('pending_prompts') WHERE name='steer_state'").get();
  const attach = (table: string, kind: string, suffix: string, timing: string, condition: string, entity = "NEW.id") => sql.exec(`
    CREATE TRIGGER workflow_attach_${suffix} AFTER ${timing} ON ${table} ${condition}
    BEGIN
      SELECT CASE WHEN EXISTS(SELECT 1 FROM workflow_conversations wc JOIN workflows w ON w.id=wc.workflow_id
        JOIN conversations c ON c.id=wc.conversation_id WHERE c.id=NEW.conversation_id AND
          (w.user_id<>c.user_id OR (w.source_key IS NOT NULL AND w.state IN ('completed','aborted'))))
        THEN RAISE(ABORT,'WORKFLOW_OWNER_MISMATCH') END;
      INSERT INTO workflows(id,user_id,title,created_at,updated_at)
        SELECT lower(hex(randomblob(16))),user_id,substr(title,1,160),NEW.created_at,NEW.created_at FROM conversations
        WHERE id=NEW.conversation_id AND NOT EXISTS(SELECT 1 FROM workflow_conversations WHERE conversation_id=NEW.conversation_id);
      INSERT INTO workflow_conversations SELECT NEW.conversation_id,id FROM workflows
        WHERE seq=last_insert_rowid() AND NOT EXISTS(SELECT 1 FROM workflow_conversations WHERE conversation_id=NEW.conversation_id);
      INSERT INTO workflow_entities SELECT '${kind}',${entity},workflow_id FROM workflow_conversations
        WHERE conversation_id=NEW.conversation_id AND NOT EXISTS(
          SELECT 1 FROM workflow_entities WHERE kind='${kind}' AND entity_id=${entity});
      SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM workflow_entities e JOIN workflow_conversations c ON c.workflow_id=e.workflow_id
        WHERE c.conversation_id=NEW.conversation_id AND e.kind='${kind}' AND e.entity_id=${entity})
        THEN RAISE(ABORT,'WORKFLOW_OWNER_MISMATCH') END;
      UPDATE workflows SET
        seq=CASE WHEN state IN ('completed','aborted') THEN (SELECT MAX(seq)+1 FROM workflows) ELSE seq END,
        priority=CASE WHEN state IN ('completed','aborted') THEN 0 ELSE priority END,
        state=CASE WHEN state IN ('completed','aborted') THEN 'queued' WHEN state='closing' THEN 'active' ELSE state END,
        phase=CASE WHEN state IN ('completed','aborted') THEN '收到追问，等待执行'
                   WHEN state='closing' THEN '收到补充，继续处理' ELSE phase END,
        reason=CASE WHEN state IN ('completed','aborted','closing') THEN '' ELSE reason END,
        closing_job=NULL,evidence=NULL,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id=(SELECT workflow_id FROM workflow_conversations WHERE conversation_id=NEW.conversation_id);
    END;
  `);
  attach("jobs", "job", "job", "INSERT", "");

  // An unstarted recording or deferred guide can remain in the editor for a
  // long time. Give it an identity immediately, but do not let it sit at the
  // head of a finite global queue when it has no runnable work. Admission
  // and the actual pump use the same SQL. Claiming still checks execution
  // ownership, capacity, exits and the exact continuation destination.
  if (sql.prepare("SELECT 1 FROM pragma_table_info('pending_prompts') WHERE name='steer_continuation'").get()) {
    sql.exec(`
      CREATE VIEW IF NOT EXISTS workflow_dispatchable_prompts AS
      SELECT pending.* FROM pending_prompts pending
      JOIN conversations conversation ON conversation.id=pending.conversation_id
      LEFT JOIN workflow_validation_dispatch verification ON verification.conversation_id=pending.conversation_id
      WHERE (verification.conversation_id IS NULL OR verification.pending_prompt_id=pending.id)
        AND pending.status='queued' AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL AND conversation.external_status<>'running'
        AND NOT EXISTS(SELECT 1 FROM workflow_entities e WHERE e.kind='pending' AND e.entity_id=pending.id
          AND NOT EXISTS(SELECT 1 FROM workflow_conversations c JOIN workflows w ON w.id=c.workflow_id
            WHERE c.conversation_id=pending.conversation_id AND w.user_id=conversation.user_id AND w.id=e.workflow_id))
        AND (
          (pending.steer_continuation=1 AND EXISTS (
            SELECT 1 FROM pending_delivery_actions granted WHERE granted.pending_id=pending.id
              AND granted.ready AND granted.steer_state='requested'))
          OR (pending.steer_state IS NULL AND pending.target_pending_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM voice_submissions held WHERE held.pending_prompt_id=pending.id
              AND (held.steer_action IS NOT NULL OR held.steer_state IS NOT NULL)))
        )
        -- An earlier unresolved recording or an unconfirmed external send
        -- owns its place in the queue. Reordering a guide above its own
        -- anchor cannot reverse the dependency and deadlock the conversation.
        AND NOT EXISTS (SELECT 1 FROM pending_prompts blocked
          LEFT JOIN voice_submissions voice ON blocked.id=voice.pending_prompt_id
          WHERE blocked.conversation_id=pending.conversation_id AND blocked.id<>pending.id
          AND blocked.position<=pending.position
          AND (voice.state<>'completed' OR blocked.voice_editor=1 OR voice.steer_state IS NOT NULL OR blocked.steer_state IS NOT NULL)
          AND NOT (blocked.steer_expired=1 AND coalesce(voice.steer_state,blocked.steer_state,'')='failed')
          AND blocked.target_pending_id IS NOT pending.id
          AND (pending.steer_continuation=0 OR (voice.steer_state IS NULL AND blocked.steer_state IS NULL))
          AND NOT EXISTS (SELECT 1 FROM conversation_voice_operations v WHERE v.pending_id=pending.id AND v.source_seq>0))
        AND NOT EXISTS (
          SELECT 1 FROM jobs active
          WHERE active.conversation_id=pending.conversation_id AND active.status IN ('queued','running','delivering')
          AND (active.status IN ('running','delivering') OR verification.pending_prompt_id IS NULL)
          AND (active.status IN ('running','delivering')
            OR NOT EXISTS (SELECT 1 FROM conversation_voice_operations v WHERE v.pending_id=pending.id AND v.source_seq>0)
            OR EXISTS (SELECT 1 FROM conversation_voice_operations v WHERE v.job_id=active.id AND v.source_seq>0))
        )
        AND (NOT EXISTS (
          SELECT 1 FROM wake_plans wake
          WHERE wake.conversation_id=pending.conversation_id AND wake.state='armed'
        ) OR EXISTS (
          SELECT 1 FROM conversation_voice_operations voice
          WHERE voice.conversation_id=pending.conversation_id AND voice.pending_id=pending.id
        ));
      DROP VIEW IF EXISTS workflow_admission_queue;
      CREATE VIEW workflow_admission_queue AS SELECT w.* FROM workflows w
        WHERE w.state<>'queued' OR (
          NOT EXISTS(SELECT 1 FROM workflow_validation_waits v WHERE v.workflow_id=w.id AND v.ready=0)
          AND (w.source_key IS NOT NULL
            OR NOT EXISTS(SELECT 1 FROM workflow_conversations c JOIN workflow_accepted_prompts p ON p.conversation_id=c.conversation_id
              WHERE c.workflow_id=w.id)
            OR EXISTS(SELECT 1 FROM workflow_conversations c WHERE c.workflow_id=w.id AND (
              EXISTS(SELECT 1 FROM jobs j WHERE j.conversation_id=c.conversation_id AND j.status IN ('queued','running','delivering'))
              OR EXISTS(SELECT 1 FROM workflow_dispatchable_prompts p WHERE p.conversation_id=c.conversation_id)
            ))
          )
        );
    `);
  }
  attach("pending_prompts", "pending", "pending", "INSERT",
    voice ? "WHEN NEW.status='queued' OR NEW.steer_state IS NOT NULL" : "WHEN NEW.status='queued'");
  attach("pending_prompts", "pending", "pending_ready", voice ? "UPDATE OF status,steer_state" : "UPDATE OF status",
    "WHEN (NEW.status='queued' AND OLD.status<>'queued')" + (voice ? " OR (NEW.steer_state IS NOT NULL AND OLD.steer_state IS NULL)" : ""));
  if (voice) {
    // During transcription the original text is held in an editing row.
    // An unsent editor or attachment container alone has no ownership.
    sql.exec(`CREATE VIEW IF NOT EXISTS workflow_accepted_prompts AS
      SELECT p.id,p.conversation_id FROM pending_prompts p
      WHERE p.status='queued' OR (p.status='editing' AND (p.steer_state IS NOT NULL OR EXISTS(
        SELECT 1 FROM voice_submissions v JOIN conversations c ON c.id=v.conversation_id AND c.user_id=v.user_id
        WHERE v.pending_prompt_id=p.id AND v.conversation_id=p.conversation_id AND v.state<>'cancelled')));`);
    attach("voice_submissions", "pending", "voice", "INSERT", `WHEN NEW.pending_prompt_id IS NOT NULL AND NEW.state<>'cancelled'
      AND EXISTS(SELECT 1 FROM pending_prompts p JOIN conversations c ON c.id=p.conversation_id
        WHERE p.id=NEW.pending_prompt_id AND p.conversation_id=NEW.conversation_id AND c.user_id=NEW.user_id)
      AND NOT EXISTS(SELECT 1 FROM workflow_entities e JOIN workflows w ON w.id=e.workflow_id
        WHERE e.kind='pending' AND e.entity_id=NEW.pending_prompt_id AND w.state NOT IN ('completed','aborted','closing'))`, "NEW.pending_prompt_id");
  }
  sql.exec(`CREATE TRIGGER workflow_attach_wake AFTER INSERT ON wake_plans
    BEGIN
      INSERT OR IGNORE INTO workflow_conversations SELECT c.id,e.workflow_id FROM conversations c
        JOIN workflow_entities e ON e.kind='job' AND e.entity_id=NEW.created_by_job_id
        JOIN jobs j ON j.id=e.entity_id AND j.conversation_id=c.id
        JOIN workflows w ON w.id=e.workflow_id AND w.user_id=c.user_id
        WHERE c.id=NEW.conversation_id AND w.state NOT IN ('completed','aborted');
      SELECT CASE WHEN NEW.created_by_job_id IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM workflow_conversations wc JOIN workflow_entities e ON e.workflow_id=wc.workflow_id
        JOIN workflows w ON w.id=wc.workflow_id JOIN conversations c ON c.id=wc.conversation_id AND c.user_id=w.user_id
        JOIN jobs j ON j.id=e.entity_id
        WHERE c.id=NEW.conversation_id AND e.kind='job' AND e.entity_id=NEW.created_by_job_id
          AND (j.conversation_id=NEW.conversation_id OR (NEW.new_conversation=1 AND NEW.target_conversation_id=NEW.conversation_id))
          AND w.state NOT IN ('completed','aborted')) THEN RAISE(ABORT,'WORKFLOW_OWNER_MISMATCH') END;
      INSERT INTO workflow_entities SELECT 'wake',NEW.id,c.workflow_id FROM workflow_conversations c JOIN workflows w ON w.id=c.workflow_id
        WHERE c.conversation_id=NEW.conversation_id AND w.state NOT IN ('completed','aborted');
      UPDATE workflows SET state=CASE WHEN state='closing' THEN 'active' ELSE state END,phase='等待续跑',
        evidence=NULL,closing_job=NULL,revision=revision+1 WHERE id=(SELECT workflow_id FROM workflow_entities
          WHERE kind='wake' AND entity_id=NEW.id);
    END;`);
}
