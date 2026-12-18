import { nextDraftRevision } from "./draft-revision.js";
import {mergeVoiceParts,moveVoiceCaret} from '../src/voice-edit-caret.js';
import type {DatabaseSync} from 'node:sqlite';
import type {PersistedVoiceRecording} from './voice-recording.js';

export function migrateVoiceEdits(sql:DatabaseSync) {
  sql.exec(`
    ALTER TABLE pending_prompts ADD COLUMN voice_editor INTEGER NOT NULL DEFAULT 0 CHECK(voice_editor IN (0,1));
    CREATE TABLE voice_edit_clips(
      submission_id TEXT PRIMARY KEY REFERENCES voice_submissions(id) ON DELETE CASCADE,
      pending_id TEXT NOT NULL REFERENCES pending_prompts(id) ON DELETE CASCADE,
      insert_at INTEGER NOT NULL CHECK(insert_at>=0),
      transcript_id TEXT REFERENCES voice_transcriptions(id)
    );
    CREATE INDEX voice_edit_pending ON voice_edit_clips(pending_id);
    -- A downgrade cannot dispatch an unresolved edit as plain text.
    CREATE TRIGGER voice_edit_hold BEFORE UPDATE OF status ON pending_prompts
      WHEN NEW.status='queued' AND EXISTS (SELECT 1 FROM voice_edit_clips WHERE pending_id=NEW.id)
      BEGIN SELECT RAISE(ABORT,'pending_voice_edit_not_resolved'); END;
  `);
}

export const MAX_VOICE_EDIT_CLIPS = 12;

export type NewClip = {id:string; recording:string; hash:string; audio:PersistedVoiceRecording; offset:number; slotAt?:string};
type Position = {submission_id:string;insert_at:number;transcript_id:string|null};

export function addVoiceClip(sql:DatabaseSync,pending:string,user:string,conversation:string,clip:NewClip) {
  if(!sql.isTransaction)throw Error('pending_voice_edit_transaction');
  // Keep one delivery slot per prompt. A second recording waits behind the
  // current clip. No later recognition can commit out of recording order.
  // A direct recording can finish while the user is still editing. Pass
  // its reservation to the next clip so existing guides keep their target.
  const previous=sql.prepare(`UPDATE voice_submissions SET pending_prompt_id=NULL
    WHERE pending_prompt_id=? AND state='completed' AND steer_state IS NULL RETURNING slot_at`).get(pending);
  const occupied=sql.prepare('SELECT 1 FROM voice_submissions WHERE pending_prompt_id=?').get(pending);
  const now=new Date().toISOString();
  sql.prepare(`INSERT INTO voice_submissions(id,user_id,conversation_id,pending_prompt_id,client_recording_id,payload_hash,
    audio_json,state,created_at,updated_at,error,slot_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(clip.id,user,conversation,occupied?null:pending,clip.recording,clip.hash,JSON.stringify(clip.audio),
      // Older pumps cancel unbound queued rows. Park followers in a durable
      // non-runnable state until the preceding clip relinquishes its slot.
      occupied?'failed':'queued',now,now,occupied?'等待上一段录音完成。':null,previous?.slot_at ?? clip.slotAt ?? null);
  sql.prepare('INSERT INTO voice_edit_clips(submission_id,pending_id,insert_at) VALUES(?,?,?)').run(clip.id,pending,clip.offset);
}

export function rebaseVoiceClips(sql:DatabaseSync,pending:string,before:string,after:string) {
  if(before===after)return;
  const update=sql.prepare('UPDATE voice_edit_clips SET insert_at=? WHERE submission_id=?');
  for(const clip of sql.prepare('SELECT * FROM voice_edit_clips WHERE pending_id=?').all(pending) as Position[]) {
    update.run(moveVoiceCaret(before,after,clip.insert_at),clip.submission_id);
  }
}

// Called inside the recognition or edit transaction. Never replace a newer
// draft with the request-time snapshot. User edits may still be in progress.
export function publishVoiceEdit(sql:DatabaseSync,pending:string) {
  if(!sql.isTransaction)throw Error('pending_voice_edit_transaction');
  const current=sql.prepare(`SELECT p.content,p.voice_editor,c.user_id,p.conversation_id,p.updated_at FROM pending_prompts p
    JOIN conversations c ON c.id=p.conversation_id WHERE p.id=? AND p.status='editing' AND c.deleted_at IS NULL`).get(pending);
  if(!current || current.voice_editor)return;
  const clips=sql.prepare(`SELECT e.insert_at,e.transcript_id,t.raw_text FROM voice_edit_clips e
    LEFT JOIN voice_transcriptions t ON t.id=e.transcript_id AND t.pending_prompt_id=e.pending_id
    AND t.user_id=? AND t.conversation_id=? WHERE e.pending_id=? ORDER BY e.rowid`).all(current.user_id,current.conversation_id,pending);
  if(!clips.length || clips.some(c=>!c.transcript_id))return;
  const base=String(current.content);
  const merged=mergeVoiceParts(base,clips.map(({insert_at:insertAt,raw_text:text})=>{
    if(typeof text!=='string' || !text.trim() || typeof insertAt!=='number' || !Number.isInteger(insertAt)
        || insertAt<0 || insertAt>base.length || (insertAt>0 && /[\uD800-\uDBFF]/.test(base[insertAt-1])
          && /[\uDC00-\uDFFF]/.test(base[insertAt] ?? "")))throw Error('语音片段与编辑版本不一致，请核对。');
    return {text,insertAt};
  }));
  if(merged.length>100000)throw Error('合并语音后超过单条文字上限。请精简已编辑文字再重试。');
  sql.prepare('DELETE FROM voice_edit_clips WHERE pending_id=?').run(pending);
  sql.prepare("UPDATE pending_prompts SET content=?,status='queued',updated_at=? WHERE id=?").run(merged,nextDraftRevision(String(current.updated_at)),pending);
}

export function completeVoiceClip(sql:DatabaseSync,pending:string,submission:string,transcript:string) {
  const changed=sql.prepare(`UPDATE voice_edit_clips SET transcript_id=?
    WHERE submission_id=? AND pending_id=? AND transcript_id IS NULL`).run(transcript,submission,pending);
  if(!changed.changes)return false;
  const next=sql.prepare(`SELECT e.submission_id FROM voice_edit_clips e WHERE e.pending_id=? AND e.transcript_id IS NULL ORDER BY e.rowid LIMIT 1`).get(pending);
  if(next) {
    const action=sql.prepare("SELECT * FROM voice_submissions WHERE id=? AND pending_prompt_id=?").get(submission,pending)!;
    sql.prepare(`UPDATE voice_submissions SET pending_prompt_id=NULL,steer_state=NULL,steer_action=NULL,steer_error=NULL,
      target_job_id=NULL,slot_at=NULL WHERE id=?`).run(submission);
    const promoted=sql.prepare(`UPDATE voice_submissions SET state='queued',error=NULL,pending_prompt_id=?,steer_state=?,steer_action=?,steer_error=?,target_job_id=?,slot_at=?
      WHERE id=? AND pending_prompt_id IS NULL AND state='failed' AND user_id=? AND conversation_id=?`).run(pending,
        action.steer_state,action.steer_action,action.steer_error,action.target_job_id,action.slot_at,next.submission_id,action.user_id,action.conversation_id);
    if(!promoted.changes)throw Error('语音片段等待重试，未投递不完整消息。');
  } else publishVoiceEdit(sql,pending);
  return true;
}
