import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {VOICE_RECORDING_REMOTE_ROOT} from './conversation-cold-storage.js';
import type {StorageItem} from './storage-catalog.js';
import type {StorageHost} from './storage-host.js';
import {STORAGE_DAY} from './storage-lifecycle-policy.js';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const digest=/^[a-f0-9]{64}$/;
const missing='storage_original_missing_archive_mapping_required';
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;

/** Recognize the original voice restore chain, not a new file version.
 * The old archiver checked the downloaded ciphertext and decrypted audio
 * before recording archive_remote_verified. Require that exact generation,
 * its independent audit, the current business identity and the recovery map. */
export function verifiedColdVoice(host:StorageHost,item:StorageItem):boolean {
  const {user_id:user,source_key:id}=item;
  if(item.kind!=='voice'||item.scope!=='voice'||item.current_version!==null||item.time_basis!=='voice-business-time'
    ||!uuid.test(user)||!uuid.test(id))return false;
  const r=host.db.prepare(`SELECT t.audio_relative_path,t.audio_bytes,t.audio_sha256,t.created_at,t.audio_verified_at,
      g.generation,g.archive_sha256,g.archive_bytes,g.remote_drive,g.remote_path,g.manifest_json,g.manifest_sha256,
      g.verified_at,g.isolated_at,g.isolated_path,g.released_at
    FROM storage_items i JOIN voice_transcriptions t ON t.id=i.source_key AND t.user_id=i.user_id
    JOIN storage_legacy_generations g ON g.kind='voice' AND g.subject_id=t.id AND g.user_id=t.user_id
      AND g.generation=t.audio_generation
    WHERE i.id=? AND i.user_id=? AND i.source_key=? AND i.revision=? AND i.locator_json=?
      AND i.kind='voice' AND i.scope='voice' AND i.current_version IS NULL AND i.time_basis='voice-business-time'
      AND t.audio_storage_state='cold' AND t.audio_restored_at IS NULL AND t.audio_last_error IS NULL
      AND t.audio_local_isolated_path IS NULL AND g.released_at IS NOT NULL AND g.blocked_reason IS NULL
      AND t.audio_archive_bytes=g.archive_bytes AND t.audio_archive_sha256=g.archive_sha256
      AND t.audio_remote_drive_id=g.remote_drive AND t.audio_remote_path=g.remote_path
      AND EXISTS(SELECT 1 FROM storage_item_links l WHERE l.user_id=i.user_id AND l.kind='voice'
        AND l.subject_id=t.id AND l.item_id=i.id)
      AND NOT EXISTS(SELECT 1 FROM storage_restores WHERE user_id=i.user_id AND kind='item' AND subject_id=i.id
        AND state IN ('queued','restoring'))`).get(item.id,user,id,item.revision,item.locator_json);
  if(!r || !positive(r.generation) || !positive(r.audio_bytes) || !positive(r.archive_bytes)
    || typeof r.created_at!=='string' || typeof r.audio_relative_path!=='string' || typeof r.audio_verified_at!=='string'
    || typeof r.audio_sha256!=='string' || !digest.test(r.audio_sha256)
    || typeof r.archive_sha256!=='string' || !digest.test(r.archive_sha256)
    || typeof r.manifest_json!=='string' || crypto.createHash('sha256').update(r.manifest_json).digest('hex')!==r.manifest_sha256
    || !positive(r.verified_at) || !positive(r.isolated_at) || r.isolated_at<r.verified_at || r.isolated_at>host.catalog.now()
    || !positive(r.released_at) || r.released_at<r.isolated_at || r.released_at>host.catalog.now())return false;
  const month=r.created_at.slice(0,7),verified=Date.parse(r.audio_verified_at);
  const remote=`${VOICE_RECORDING_REMOTE_ROOT}/${user}/${month}/${id}-${r.archive_sha256}.age`;
  const base=path.posix.basename(r.audio_relative_path),member=month+'/'+base;
  if(!positive(verified)||verified>r.verified_at||!Number.isFinite(Date.parse(r.created_at))
    ||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !/^\.(webm|ogg|mp4|mp3|wav|aac|flac)$/i.test(path.extname(base))
    ||base!==id+path.extname(base)||r.audio_relative_path!==`voice-recordings/${user}/${member}`
    ||!host.legacyRoots.voiceIsolationRoot
    ||r.isolated_path!==path.join(host.legacyRoots.voiceIsolationRoot,user,id,String(r.generation),base)
    ||r.remote_drive!==host.policy.driveId||r.remote_path!==remote
    ||!host.reader.config?.allowedRoots.some(root=>root!=='/'&&remote.startsWith(root+'/')))return false;
  const audit=host.db.prepare(`SELECT details_json FROM voice_recording_storage_audit
    WHERE transcription_id=? AND generation=? AND action='archive_remote_verified' AND to_state='remote_verified'
      AND created_at=?`).get(id,r.generation,new Date(r.verified_at).toISOString());
  if(typeof audit?.details_json!=='string')return false;
  try{
    const receipt=JSON.parse(audit.details_json);
    return isDeepStrictEqual(JSON.parse(item.locator_json),{root:'voice',path:member})
      && isDeepStrictEqual(JSON.parse(r.manifest_json),{format:'pp-legacy-voice-v1',userId:user,id,generation:r.generation,
        path:r.audio_relative_path,size:r.audio_bytes,sha256:r.audio_sha256})
      && receipt.audio_verified_at===r.audio_verified_at && receipt.audio_remote_path===remote
      && receipt.audio_remote_drive_id===r.remote_drive && receipt.audio_archive_sha256===r.archive_sha256
      && receipt.audio_archive_bytes===r.archive_bytes;
  }catch{return false;}
}

/** Called only after observing an absent original. The item, receipt and
 * queue revision are checked under one writer lock. No cloud request,
 * isolation, release or change to user access and recovery data is made. */
export function reconcileColdVoice(host:StorageHost,item:StorageItem,work?:{revision:number;queued_at:number}):boolean|'superseded' {
  if(!verifiedColdVoice(host,item))return false;
  const {db,catalog}=host;
  return catalog.transaction(()=>{
    if(fs.lstatSync(host.source(item),{throwIfNoEntry:false})||!verifiedColdVoice(host,item))return false;
    if(work){
      const ack=db.prepare(`DELETE FROM storage_file_work WHERE kind='item' AND subject_id=? AND user_id=? AND revision=? AND queued_at=?`)
        .run(item.id,item.user_id,work.revision,work.queued_at);
      if(!ack.changes)return 'superseded' as const;
    }
    db.prepare(`UPDATE storage_issues SET resolved_at=? WHERE user_id=? AND source_key=? AND resolved_at IS NULL
      AND scope IN ('archive','inventory-path') AND reason=?`).run(catalog.now(),item.user_id,item.id,missing);
    // An archive turn can precede the next early-upload retry. Keep that
    // queue's error visible until the exact pending revision is acknowledged.
    if(work)db.prepare(`UPDATE storage_issues SET resolved_at=? WHERE user_id=? AND source_key=? AND resolved_at IS NULL
      AND scope='early-upload' AND reason IN ('storage_early_original_not_local','storage_early_voice_owner')`)
      .run(catalog.now(),item.user_id,item.id);
    db.prepare(`UPDATE storage_items SET blocked_reason=NULL,failures=0,next_attempt_at=?
      WHERE id=? AND user_id=? AND revision=? AND (blocked_reason IS NULL OR blocked_reason=?)`)
      .run(catalog.now()+STORAGE_DAY,item.id,item.user_id,item.revision,missing);
    if(work)catalog.audit(item.user_id,item.id,null,'legacy_voice_work_reconciled',0,{revision:work.revision});
    return true;
  },'storage_legacy_voice_reconcile');
}
