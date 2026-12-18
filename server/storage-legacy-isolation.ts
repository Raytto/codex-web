import {isSqliteBusy} from './sqlite-contention.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { sha256Path } from './storage-chunks.js';
import { assertFileNotOpen, safeStorageMember } from './storage-file-lifecycle.js';
import { STORAGE_DAY } from './storage-lifecycle-policy.js';
import {storageMetadataRows} from './storage-scan.js';

export type LegacyGeneration = {
  kind:'conversation'|'voice'|'reader'; subject_id:string; generation:number; user_id:string;
  manifest_json:string; manifest_sha256:string; remote_drive:string; remote_path:string; archive_sha256:string;
  archive_bytes:number; verified_at:number; isolated_path:string|null; isolated_at:number|null; purge_started_at:number|null; released_at:number|null; blocked_reason:string|null;
  retry_priority?:number;
};
const hash=(s:string)=>crypto.createHash('sha256').update(s).digest('hex');
const time=(s:unknown)=>typeof s==='string' && Number.isFinite(Date.parse(s)) ? Date.parse(s) : null;

/** Current state and last updated time are deliberately absent from this key.
 * Rewarming cannot hide or restart the grace period of an earlier generation. */
export function importLegacyIsolation(db:DatabaseSync,only?:{kind:string;id:string;generation:number}):{imported:number;issues:Array<{kind:string;id:string;reason:string}>} {
  const issues:Array<{kind:string;id:string;reason:string}>=[];let imported=0;
  const put=(r:LegacyGeneration)=>{
    if(!r.isolated_path || !r.isolated_at || !r.verified_at || !/^[a-f0-9]{64}$/.test(r.archive_sha256)
      || hash(r.manifest_json)!==r.manifest_sha256 || !r.remote_path || !r.remote_drive || r.archive_bytes<1)throw new Error('legacy_evidence_incomplete');
    imported+=Number(db.prepare(`INSERT INTO storage_legacy_generations(kind,subject_id,generation,user_id,manifest_json,manifest_sha256,
      remote_drive,remote_path,archive_sha256,archive_bytes,verified_at,isolated_path,isolated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(kind,subject_id,generation) DO NOTHING`).run(r.kind,r.subject_id,r.generation,r.user_id,
        r.manifest_json,r.manifest_sha256,r.remote_drive,r.remote_path,r.archive_sha256,r.archive_bytes,r.verified_at,r.isolated_path,r.isolated_at).changes);
    const existing=db.prepare('SELECT * FROM storage_legacy_generations WHERE kind=? AND subject_id=? AND generation=?').get(r.kind,r.subject_id,r.generation) as LegacyGeneration;
    if(existing.user_id!==r.user_id || existing.manifest_sha256!==r.manifest_sha256 || existing.remote_path!==r.remote_path
      || existing.archive_sha256!==r.archive_sha256 || existing.isolated_path!==r.isolated_path)throw new Error('legacy_generation_identity_conflict');
  };
  for(const kind of ['conversation','reader','voice'] as const){
    if(only && only.kind!==kind)continue;
    const table=kind==='conversation'?'conversation_storage_audit':kind==='reader'?'reading_storage_audit':'voice_recording_storage_audit';
    const idColumn=kind==='conversation'?'conversation_id':kind==='reader'?'version_id':'transcription_id';
    const action=kind==='voice'?'archive_remote_verified':'remote_verify';
    const rows=storageMetadataRows(db,`SELECT rowid AS _storage_rowid,${idColumn} AS id,generation,details_json,created_at FROM ${table} WHERE action=? ${only?'AND '+idColumn+'=? AND generation=?':''}`,
      only?[action,only.id,only.generation]:[action]);
    for(const raw of rows){
      const id=String(raw.id),generation=Number(raw.generation);
      try{
        const evict=db.prepare(`SELECT details_json,created_at FROM ${table} WHERE ${idColumn}=? AND generation=? AND action='local_evict_complete' ORDER BY created_at LIMIT 1`).get(id,generation);
        if(!evict)continue; // upload success without successful isolation never authorizes deletion
        const verified=JSON.parse(String(raw.details_json)),isolated=JSON.parse(String(evict.details_json));
        let userId:string,manifest:string,manifestHash:string,drive:string,remote:string,sha:string,bytes:number,isolatedPath:string;
        if(kind==='conversation'){
          manifest=verified.manifest_json;manifestHash=verified.manifest_sha256;
          const m=JSON.parse(manifest);userId=m.userId;
          if(m.conversationId!==id || m.generation!==generation || !['conversation-cold-storage-v1','conversation-cold-storage-v2','conversation-cold-storage-v3'].includes(m.format))throw new Error('legacy_manifest_identity');
          drive=verified.remote_drive_id;remote=verified.remote_path;sha=verified.archive_sha256;bytes=verified.archive_bytes;isolatedPath=isolated.local_isolated_path;
        }else if(kind==='reader'){
          manifest=verified.storage_manifest_json;manifestHash=verified.storage_manifest_sha256;
          const m=JSON.parse(manifest);userId=m.userId;
          if(m.versionId!==id || m.generation!==generation || m.format!=='reader-normalized-v1')throw new Error('legacy_manifest_identity');
          drive=verified.remote_drive_id;remote=verified.remote_path;sha=verified.storage_archive_sha256;bytes=verified.storage_archive_bytes;isolatedPath=isolated.local_isolated_path;
        }else{
          const voice=db.prepare('SELECT user_id,audio_relative_path,audio_bytes,audio_sha256 FROM voice_transcriptions WHERE id=?').get(id);
          if(!voice)throw new Error('legacy_voice_owner_unknown');
          userId=String(voice.user_id);manifest=JSON.stringify({format:'pp-legacy-voice-v1',userId,id,generation,
            path:voice.audio_relative_path,size:voice.audio_bytes,sha256:voice.audio_sha256});manifestHash=hash(manifest);
          drive=verified.audio_remote_drive_id;remote=verified.audio_remote_path;sha=verified.audio_archive_sha256;bytes=verified.audio_archive_bytes;isolatedPath=isolated.audio_local_isolated_path;
        }
        put({kind,subject_id:id,generation,user_id:userId,manifest_json:manifest,manifest_sha256:manifestHash,remote_drive:drive,
          remote_path:remote,archive_sha256:sha,archive_bytes:bytes,verified_at:time(raw.created_at)!,isolated_path:isolatedPath,
          isolated_at:time(evict.created_at),purge_started_at:null,released_at:null,blocked_reason:null});
      }catch(e){if(isSqliteBusy(e))throw e;issues.push({kind,id,reason:e instanceof Error?e.message:'legacy_import_failed'});}
    }
  }
  return {imported,issues};
}

export function legacyIsolationDue(db:DatabaseSync,now=Date.now(),graceDays=3):LegacyGeneration[]{
  if(!Number.isFinite(graceDays)||graceDays<3)throw new Error('legacy_grace_too_short');
  return db.prepare(`SELECT *,CASE WHEN EXISTS(SELECT 1 FROM storage_issues
    WHERE scope='legacy-purge' AND source_key=kind||':'||subject_id||':'||generation AND resolved_at IS NULL AND last_seen_at<?) THEN 0 ELSE 1 END AS retry_priority
    FROM storage_legacy_generations WHERE released_at IS NULL AND isolated_path IS NOT NULL
    AND COALESCE(blocked_reason,'')!='storage_original_host_not_present'
    AND isolated_at<=? ORDER BY retry_priority,COALESCE((SELECT last_seen_at FROM storage_issues
     WHERE scope='legacy-purge' AND source_key=kind||':'||subject_id||':'||generation AND resolved_at IS NULL),0),isolated_at`).all(now-STORAGE_DAY,now-graceDays*STORAGE_DAY) as LegacyGeneration[];
}

/** Read-only preflight: missing bytes alone never prove a historical release. */
export function legacyIsolationState(db:DatabaseSync,row:LegacyGeneration,isolationRoot:string,now=Date.now(),committed=false):{expected:string;missing:boolean;priorAt:number|null}{
 const current=db.prepare('SELECT * FROM storage_legacy_generations WHERE kind=? AND subject_id=? AND generation=?').get(row.kind,row.subject_id,row.generation) as LegacyGeneration;
 if(!current)throw new Error('legacy_generation_missing');
 for(const key of ['user_id','manifest_sha256','remote_drive','remote_path','archive_sha256','archive_bytes','isolated_path','isolated_at'] as const)
  if(current[key]!==row[key])throw new Error('legacy_generation_changed_before_purge');
 if(hash(current.manifest_json)!==current.manifest_sha256)throw new Error('legacy_manifest_hash');
    const m=JSON.parse(current.manifest_json),root=path.resolve(isolationRoot);
    let expected:string;
    if(row.kind==='voice')expected=path.join(root,row.user_id,row.subject_id,String(row.generation),path.basename(m.path));
    else expected=path.join(root,row.subject_id,String(row.generation));
    if(expected!==current.isolated_path || safeStorageMember(root,path.relative(root,expected))!==expected)throw new Error('legacy_isolation_path_mismatch');
 if(fs.existsSync(expected))return {expected,missing:false,priorAt:null};
      // Absence is not release evidence. Old purgers recorded their exact
      // subject/generation before removing a renamed trash path; require that
      // audit and no surviving trash, or our own durable removal intent.
      const table=row.kind==='conversation'?'conversation_storage_audit':row.kind==='voice'?'voice_recording_storage_audit':'reading_storage_audit';
      const idColumn=row.kind==='conversation'?'conversation_id':row.kind==='voice'?'transcription_id':'version_id';
      const prior=db.prepare(`SELECT created_at FROM ${table} WHERE ${idColumn}=? AND generation=? AND action='local_isolation_purged' ORDER BY created_at DESC LIMIT 1`).get(row.subject_id,row.generation);
      const priorAt=time(prior?.created_at),parent=path.dirname(expected),base=path.basename(expected);
      const trash=fs.existsSync(parent)?fs.readdirSync(parent).filter(name=>name.startsWith(`.purged-${base}-`)||name.startsWith(`${base}.purged-`)):[];
      // The old voice purger renamed before its CAS and audit. Resume only
      // the one exact generation with a canonical UUID suffix. Purge still
      // requires the whole local hash, ownership, remote proof and locks.
      if(committed && row.kind==='voice' && trash.length===1 && trash[0].startsWith(base+'.purged-')
        && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(trash[0].slice(base.length+8))){
        const file=safeStorageMember(root,path.relative(root,path.join(parent,trash[0])));
        if(!fs.lstatSync(file).isFile())throw new Error('legacy_isolation_trash_pending');
        return {expected:file,missing:false,priorAt};
      }
      if(trash.length)throw new Error('legacy_isolation_trash_pending');
      if(!current.purge_started_at&&(!priorAt||priorAt<(current.isolated_at??now)+3*STORAGE_DAY||priorAt>now))throw new Error('legacy_isolation_missing_unexplained');
 return {expected,missing:true,priorAt};
}

/** Existing subject lock is required. Caller reconciles live activity and
 * validates the exact remote immutable object before passing remoteVerified. */
export function purgeLegacyGeneration(db:DatabaseSync,row:LegacyGeneration,options:{isolationRoot:string;remoteVerified:boolean;
  now?:number;graceDays?:number;finalReadback?:boolean;committed?:boolean;reconcileMissingOnly?:boolean;guard?:(paths:string[])=>void}):{releasedBytes:number;alreadyMissing:boolean} {
  const now=options.now??Date.now(),grace=options.graceDays??3;
  try{
    const current=db.prepare('SELECT * FROM storage_legacy_generations WHERE kind=? AND subject_id=? AND generation=?').get(row.kind,row.subject_id,row.generation) as LegacyGeneration;
    for(const key of ['user_id','manifest_sha256','remote_drive','remote_path','archive_sha256','archive_bytes','isolated_path','isolated_at'] as const)
      if(current[key]!==row[key])throw new Error('legacy_generation_changed_before_purge');
    if(current.released_at)return {releasedBytes:0,alreadyMissing:true};
    if(!options.remoteVerified || !current.verified_at || !current.isolated_at || grace<(options.committed?0:options.finalReadback?1:3) || current.isolated_at+grace*STORAGE_DAY>now)throw new Error('legacy_purge_not_verified_or_due');
    if(hash(current.manifest_json)!==current.manifest_sha256)throw new Error('legacy_manifest_hash');
    const m=JSON.parse(current.manifest_json);
    const {expected,missing,priorAt}=legacyIsolationState(db,row,options.isolationRoot,now,options.committed);
    if(options.reconcileMissingOnly&&!missing)throw new Error('legacy_isolation_reappeared');
    if(missing){
      db.exec('SAVEPOINT legacy_release_reconcile');
      try{
        if(fs.existsSync(expected))throw new Error('legacy_isolation_reappeared');
        db.prepare('UPDATE storage_legacy_generations SET released_at=?,blocked_reason=NULL WHERE kind=? AND subject_id=? AND generation=?').run(now,row.kind,row.subject_id,row.generation);
        db.prepare('INSERT INTO storage_audit(user_id,item_id,version_id,action,at,bytes,details_json) VALUES(?,NULL,NULL,?,?,0,?)')
          .run(row.user_id,'legacy_release_reconciled',now,JSON.stringify({kind:row.kind,id:row.subject_id,generation:row.generation,historicalPurgeAt:priorAt,purgeStartedAt:current.purge_started_at,alreadyMissing:true}));
        db.exec('RELEASE legacy_release_reconcile');
      }catch(error){db.exec('ROLLBACK TO legacy_release_reconcile; RELEASE legacy_release_reconcile');throw error;}
      return {releasedBytes:0,alreadyMissing:true};
    }
    const entries:Array<{relative:string;size:number;sha256:string}>=row.kind==='voice'?[{relative:'',size:m.size,sha256:m.sha256}]:m.entries.map((e:{kind?:string;relativePath:string;size:number;sha256:string})=>({
      relative:row.kind==='conversation'?`${e.kind}/${e.relativePath}`:e.relativePath,size:e.size,sha256:e.sha256}));
    const expectedFiles=new Map(entries.map(e=>[e.relative,e])),files:string[]=[];let bytes=0;
    const directories:string[]=[],fingerprints=new Map<string,string>();
    const fingerprint=(s:fs.Stats)=>[s.dev,s.ino,s.size,s.ctimeMs,s.mtimeMs,s.nlink].join(':');
    const walk=(file:string,relative:string)=>{
      const stat=fs.lstatSync(file);if(stat.isSymbolicLink())throw new Error('legacy_isolation_symlink');bytes+=stat.blocks*512;
      if(stat.isDirectory()){directories.push(file);for(const name of fs.readdirSync(file))walk(path.join(file,name),relative?`${relative}/${name}`:name);return;}
      const entry=expectedFiles.get(relative);
      if(!stat.isFile() || stat.nlink!==1 || !entry || stat.size!==entry.size || sha256Path(file)!==entry.sha256)throw new Error('legacy_isolation_member_changed');
      fingerprints.set(file,fingerprint(stat));files.push(file);expectedFiles.delete(relative);
    };
    walk(expected,'');if(expectedFiles.size && !current.purge_started_at)throw new Error('legacy_isolation_member_missing');
    (options.guard??((paths:string[])=>paths.forEach(assertFileNotOpen)))(files);
    // Persist intent only after the complete tree passed validation. A killed
    // recursive unlink may leave a subset; retries still validate every
    // surviving member and may only tolerate missing members of this manifest.
    db.prepare('UPDATE storage_legacy_generations SET purge_started_at=COALESCE(purge_started_at,?) WHERE kind=? AND subject_id=? AND generation=?')
      .run(now,row.kind,row.subject_id,row.generation);
    // Delete only this exact verified generation. The current conversation may
    // be local or on a later generation; no state=cold filter is used.
    if(expected!==current.isolated_path && fs.existsSync(current.isolated_path!))throw new Error('legacy_isolation_reappeared');
    for(const file of files){
      if(fs.realpathSync(file)!==file || fingerprint(fs.lstatSync(file))!==fingerprints.get(file))throw new Error('legacy_isolation_member_changed');
      fs.unlinkSync(file);
    }
    // A concurrent addition must survive. Never recursively delete a tree.
    for(const directory of directories.reverse())fs.rmdirSync(directory);
    db.prepare('UPDATE storage_legacy_generations SET released_at=?,blocked_reason=NULL WHERE kind=? AND subject_id=? AND generation=?').run(now,row.kind,row.subject_id,row.generation);
    if(row.kind==='conversation')db.prepare('UPDATE conversation_storage SET local_isolated_path=NULL WHERE conversation_id=? AND local_isolated_path=?').run(row.subject_id,current.isolated_path);
    else if(row.kind==='voice')db.prepare('UPDATE voice_transcriptions SET audio_local_isolated_path=NULL WHERE id=? AND audio_local_isolated_path=?').run(row.subject_id,current.isolated_path);
    else db.prepare('UPDATE reading_source_versions SET local_isolated_path=NULL WHERE id=? AND local_isolated_path=?').run(row.subject_id,current.isolated_path);
    db.prepare('INSERT INTO storage_audit(user_id,item_id,version_id,action,at,bytes,details_json) VALUES(?,NULL,NULL,?,?,?,?)')
      .run(row.user_id,'legacy_physically_released',now,bytes,JSON.stringify({kind:row.kind,id:row.subject_id,generation:row.generation}));
    return {releasedBytes:bytes,alreadyMissing:false};
  }catch(e){db.prepare('UPDATE storage_legacy_generations SET blocked_reason=? WHERE kind=? AND subject_id=? AND generation=?')
    .run(e instanceof Error?e.message:'legacy_purge_failed',row.kind,row.subject_id,row.generation);throw e;}
}
