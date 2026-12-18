import type {DatabaseSync} from 'node:sqlite';

/** A foreground commit records a short identity only. No file-system scans,
 * checkpoint parsing, recovery reads or catalogue walks run in a trigger. */
export function migrateStorageInventory(db:DatabaseSync):void {
  db.exec(`
    CREATE TABLE storage_inventory_changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, subject TEXT NOT NULL,
      user_id TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1,
      ready_at INTEGER NOT NULL DEFAULT 0, cursor_json TEXT, UNIQUE(kind,subject,user_id,generation)
    );
    CREATE INDEX storage_changes_due ON storage_inventory_changes(ready_at,seq);
    CREATE INDEX storage_changes_checkpoint ON storage_inventory_changes(ready_at,seq) WHERE kind='checkpoint';
    CREATE INDEX storage_changes_owner ON storage_inventory_changes(kind,user_id,seq);
    CREATE INDEX storage_due_files ON storage_items(MAX(last_used_at+retention_days*86400000,
      next_attempt_at,usage_not_before),last_used_at,id) WHERE kind!='native-history' AND scope!='backup-material';
    CREATE INDEX storage_due_native ON storage_items(user_id,MAX(last_used_at+retention_days*86400000,
      next_attempt_at,usage_not_before)) WHERE kind='native-history' AND scope='native-rollout';
    CREATE INDEX storage_gap_sequence ON storage_audit(id) WHERE action='usage_observation_gap';
    CREATE INDEX storage_upload_mapping ON files(conversation_id,relative_path) WHERE kind='upload';
    CREATE INDEX storage_reader_file_usage ON reading_source_versions(file_id,last_accessed_at);
    CREATE INDEX storage_voice_remote ON voice_transcriptions(id,audio_generation) WHERE audio_verified_at IS NOT NULL;
    CREATE INDEX storage_reader_remote ON reading_source_versions(id,storage_generation) WHERE storage_verified_at IS NOT NULL;
    CREATE INDEX storage_conversation_remote ON conversation_storage(conversation_id,generation) WHERE verified_at IS NOT NULL;
    CREATE INDEX storage_native_by_owner_state ON storage_native_units(user_id,state);
    CREATE INDEX storage_verified_local ON storage_versions(id,item_id,user_id,restored_at)
      WHERE verified_at IS NOT NULL AND state IN ('local','verified','isolating');
    CREATE INDEX storage_restores_active ON storage_restores(updated_at) WHERE state IN ('queued','restoring');
    CREATE INDEX storage_legacy_release_candidates ON storage_legacy_generations(kind,subject_id,generation,user_id)
      WHERE released_at IS NULL AND isolated_path IS NOT NULL;
  `);
  const enqueue=(kind:string,id:string,user:string,generation='0')=>`
    INSERT INTO storage_inventory_changes(kind,subject,user_id,generation)
    VALUES('${kind}',${id},COALESCE(${user},''),${generation})
    ON CONFLICT(kind,subject,user_id,generation) DO UPDATE SET revision=revision+1,ready_at=0;`;
  const conversationOwner=(id:string)=>`(SELECT user_id FROM conversations WHERE id=${id})`;
  const checkpointOwner=`(SELECT c.user_id FROM jobs j JOIN conversations c ON c.id=j.conversation_id
    JOIN projects p ON p.id=c.project_id AND p.user_id=c.user_id
    WHERE j.id=NEW.job_id AND p.executor_id IN ('local-host','tenant-local'))`;
  for(const op of ['INSERT','UPDATE']){
    db.exec(`CREATE TRIGGER storage_checkpoint_${op} AFTER ${op} ON job_recovery_checkpoints
      WHEN ${checkpointOwner} IS NOT NULL ${op==='UPDATE'?'AND OLD.checkpoint_json IS NOT NEW.checkpoint_json':''}
      BEGIN ${enqueue('checkpoint','NEW.job_id',checkpointOwner)} END;`);
  }
  db.exec(`
    CREATE TRIGGER storage_changed_file_delete AFTER DELETE ON files
      BEGIN ${enqueue('file-delete','OLD.id',conversationOwner('OLD.conversation_id'))} END;
    CREATE TRIGGER storage_changed_voice_delete AFTER DELETE ON voice_transcriptions
      WHEN OLD.audio_relative_path IS NOT NULL
      BEGIN ${enqueue('voice-delete','OLD.id','OLD.user_id')} END;
    CREATE TRIGGER storage_changed_voice_detach AFTER UPDATE OF audio_relative_path,user_id ON voice_transcriptions
      WHEN OLD.audio_relative_path IS NOT NULL AND (NEW.audio_relative_path IS NULL OR NEW.user_id IS NOT OLD.user_id)
      BEGIN ${enqueue('voice-delete','OLD.id','OLD.user_id')} END;
    CREATE TRIGGER storage_changed_reader_delete AFTER DELETE ON reading_source_versions
      WHEN OLD.normalized_root IS NOT NULL
      BEGIN ${enqueue('root',"'reader:'||OLD.id",'OLD.user_id')} END;
    CREATE TRIGGER storage_changed_conversation AFTER UPDATE OF deleted_at,deletion_state,user_id ON conversations
      WHEN OLD.deleted_at IS NOT NEW.deleted_at OR OLD.deletion_state IS NOT NEW.deletion_state OR OLD.user_id IS NOT NEW.user_id
      BEGIN ${enqueue('root',"'conversation:'||OLD.id",'OLD.user_id')} END;
    CREATE TRIGGER storage_deleted_conversation AFTER DELETE ON conversations
      BEGIN ${enqueue('root',"'conversation:'||OLD.id",'OLD.user_id')} END;
    CREATE TRIGGER storage_workspace_finished AFTER UPDATE OF status ON jobs
      WHEN NEW.status IN ('completed','failed','cancelled','interrupted') AND OLD.status IS NOT NEW.status
      BEGIN ${enqueue('workspace', 'NEW.conversation_id',conversationOwner('NEW.conversation_id'))} END;
  `);
  for(const [kind,table,id,verify] of [
    ['conversation','conversation_storage_audit','conversation_id','remote_verify'],
    ['reader','reading_storage_audit','version_id','remote_verify'],
    ['voice','voice_recording_storage_audit','transcription_id','archive_remote_verified'],
  ]){
    db.exec(`CREATE INDEX storage_inventory_${kind}_audit ON ${table}(action,${id},generation);
      CREATE INDEX storage_inventory_${kind}_sequence ON ${table}(action);
      CREATE TRIGGER storage_audit_${kind}_event AFTER INSERT ON ${table}
        WHEN NEW.action IN ('${verify}','local_evict_complete')
        BEGIN ${enqueue('legacy-'+kind,'NEW.'+id,"''",'NEW.generation')} END;`);
  }
}
