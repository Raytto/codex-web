import {conversationIdle,releaseItemIdle,storageJobsActive} from './storage-release-scope.js';
import path from 'node:path';
import {fileFingerprint} from './storage-chunks.js';
import {storageRoot} from './storage-inventory.js';
import {isSqliteBusy} from './sqlite-contention.js';
import {nativeUnitSuccessor} from './storage-native-lifecycle.js';
import fs from 'node:fs';
import type {StorageHost} from './storage-host.js';
import type {StorageReplica} from './storage-catalog.js';
import {STORAGE_DAY} from './storage-lifecycle-policy.js';
import {verifyFinalVersion} from './storage-final-proof.js';
import {archiveEventBatch} from './storage-events.js';
import {verifyPortableNative,verifyPortableLegacy} from './storage-recovery-proof.js';
import {withStorageTransfer} from './storage-transfer-control.js';
import {acquireColdStorageLock,removeColdStorageLock} from './conversation-cold-storage.js';
import {purgeLegacyGeneration,legacyIsolationState,type LegacyGeneration} from './storage-legacy-isolation.js';
import {consumeAgeFile} from './storage-age-stream.js';
import {verifyTarStream,type TarMember} from './storage-tar.js';
import crypto from 'node:crypto';

type Candidate={kind:'legacy-native'|'file'|'native'|'events'|'legacy'|'rewarm-file'|'rewarm-native';subject_id:string;user_id:string;queued_at:number;attempt_at:number|null;failures:number};
function inheritedRetry(host:StorageHost,kind:string,id:string,user:string):{scope:string;at:number}|null{
  const issue=kind==='native'?host.db.prepare("SELECT last_seen_at FROM storage_issues WHERE scope='native-purge' AND source_key=? AND user_id=? AND resolved_at IS NULL").get(id,user)
    :kind==='file'?host.db.prepare(`SELECT MAX(i.last_seen_at) last_seen_at FROM storage_issues i JOIN storage_replicas r ON r.id=i.source_key AND r.user_id=i.user_id
      WHERE i.scope='replica-purge' AND i.user_id=? AND r.version_id=? AND r.released_at IS NULL AND i.resolved_at IS NULL`).get(user,id)
    :kind==='legacy'?host.db.prepare("SELECT last_seen_at FROM storage_issues WHERE scope='legacy-purge' AND source_key=? AND user_id=? AND resolved_at IS NULL").get(id,user):null;
  const at=Number(issue?.last_seen_at??0);
  return Number.isSafeInteger(at)&&at>0&&at<=host.catalog.now()?{scope:kind==='native'?'native-purge':kind==='file'?'replica-purge':'legacy-purge',at}:null;
}
function rewarmFingerprint(host:StorageHost,c:Pick<Candidate,'kind'|'subject_id'|'user_id'>):string|null{
  let files:string[];
  if(c.kind==='rewarm-file')files=[host.source(host.catalog.item(c.user_id,c.subject_id))];
  else{
    const {m}=unitMembers(host,c.subject_id);
    files=m.rollouts.map((p:{itemId:string})=>host.source(host.catalog.item(c.user_id,p.itemId)));
    if(m.format==='pp-native-unit-v1'){
      const home=storageRoot(host.catalog,host.roots,c.user_id,'native');files.push(path.join(home,'thread_history_1.sqlite'),path.join(home,'thread_history_1.sqlite-wal'),path.join(home,'state_5.sqlite'));
    }
  }
  if(!files.some(f=>fs.existsSync(f)))return null;
  return crypto.createHash('sha256').update(JSON.stringify(files.map(file=>({file,fingerprint:fs.existsSync(file)?fileFingerprint(fs.lstatSync(file)):null})))).digest('hex');
}
/** Metadata-only discovery; the existing maintenance flock is the sole runner.
 * Every actual attempt is persisted before any cloud/local side effect. */
export function discoverFinalQueue(host:StorageHost):void {
  const {db,catalog}=host,now=catalog.now();
  const immediate=catalog.immediate;
  const additions:Array<[string,string,string,number]>=[];
  const put=(kind:string,id:string,user:string,activity=0)=>{
    const prior=db.prepare('SELECT user_id,state,completed_at FROM storage_final_queue WHERE kind=? AND subject_id=?').get(kind,id);
    if(prior && prior.user_id!==user)throw new Error('storage_final_queue_owner');
    if(!prior || prior.state==='completed' && Number(prior.completed_at)<=activity)additions.push([kind,id,user,activity]);
  };
  // Discovery repairs old or interrupted work. Use the active local and
  // unreleased-replica indexes instead of opening all historical versions.
  // Confirmed early publications already have a queue row in the same commit.
  for(const r of db.prepare(`WITH candidates AS (
    SELECT id,item_id,user_id,restored_at,0 replica FROM storage_versions
      WHERE verified_at IS NOT NULL AND state IN ('local','verified','isolating') AND (restored_at IS NOT NULL OR ?)
    UNION ALL SELECT v.id,v.item_id,v.user_id,v.restored_at,1 FROM storage_replicas r JOIN storage_versions v ON v.id=r.version_id
      WHERE r.released_at IS NULL AND v.verified_at IS NOT NULL
    ) SELECT DISTINCT v.id,v.user_id,v.restored_at FROM candidates v JOIN storage_items i ON i.id=v.item_id
    WHERE (v.replica=1 OR i.current_version=v.id) AND i.kind!='native-history' AND i.scope!='backup-material'
    AND NOT EXISTS(SELECT 1 FROM storage_final_queue q WHERE q.kind='file' AND q.subject_id=v.id AND q.user_id=v.user_id
      AND (q.state!='completed' OR q.completed_at>COALESCE(v.restored_at,0)))
    AND NOT EXISTS(SELECT 1 FROM storage_event_batches b WHERE b.item_id=i.id AND b.deleted_at IS NULL)
    LIMIT 256`).all(immediate?1:0))put('file',String(r.id),String(r.user_id),Number(r.restored_at??0));
  for(const r of db.prepare("SELECT id,user_id,restored_at,state FROM storage_native_units n WHERE verified_at IS NOT NULL AND (state IN ('verified','isolating','isolated','evicting','restored') OR (state='cold' AND EXISTS(SELECT 1 FROM storage_references ref JOIN storage_replicas r ON r.version_id=ref.version_id WHERE ref.kind='native-unit' AND ref.ref_id=n.id AND r.released_at IS NULL)))").all())if(r.state!=='restored'||!nativeUnitSuccessor(host.catalog,String(r.user_id),String(r.id)))put('native',String(r.id),String(r.user_id),Number(r.restored_at??0));
  if(!immediate)for(const r of db.prepare(`SELECT b.id,b.user_id FROM storage_event_batches b JOIN storage_items i ON i.id=b.item_id JOIN storage_versions v ON v.id=i.current_version
    WHERE b.deleted_at IS NULL AND v.verified_at IS NOT NULL`).all())put('events',String(r.id),String(r.user_id));
  if(immediate){
    for(const r of db.prepare(`SELECT DISTINCT v.id,v.user_id,v.restored_at FROM storage_items i JOIN storage_versions v ON v.id=i.current_version
      JOIN storage_legacy_members m ON m.version_id=v.id AND m.user_id=v.user_id AND m.item_id=i.id AND m.kind='conversation'
      WHERE i.kind='native-history' AND v.verified_at IS NOT NULL AND v.state='local'
      AND NOT EXISTS(SELECT 1 FROM storage_references ref WHERE ref.version_id=v.id AND ref.kind='native-unit')`).all())
      put('legacy-native',String(r.id),String(r.user_id),Number(r.restored_at??0));
    // Resume only already admitted units and batches, never newly idle data.
    for(const r of db.prepare("SELECT id,user_id FROM storage_native_units WHERE state='preparing' AND manifest_json IS NOT NULL").all())
      put('native',String(r.id),String(r.user_id));
    for(const r of db.prepare("SELECT id,user_id FROM storage_event_batches WHERE deleted_at IS NULL").all())
      put('events',String(r.id),String(r.user_id));
  }
  const warm=immediate?[]:[...db.prepare(`SELECT i.id subject_id,i.user_id,'rewarm-file' kind FROM storage_items i JOIN storage_versions v ON v.id=i.current_version
    WHERE i.kind!='native-history' AND i.scope!='backup-material' AND v.restored_at IS NOT NULL AND v.state IN ('local','verified')`).all(),
    ...db.prepare("SELECT id subject_id,user_id,'rewarm-native' kind FROM storage_native_units WHERE (state='restored' OR (state='verified' AND json_extract(manifest_json,'$.cachePressure')=1)) AND verified_at IS NOT NULL").all()];
  for(const raw of warm){const c=raw as Pick<Candidate,'kind'|'subject_id'|'user_id'>;
    try{
      if(c.kind==='rewarm-native'&&nativeUnitSuccessor(catalog,c.user_id,c.subject_id))continue;
      const fingerprint=rewarmFingerprint(host,c),prior=db.prepare('SELECT value_json FROM storage_scan_state WHERE name=?').get(`${c.kind}:${c.subject_id}`);
      if(fingerprint&&(!prior||JSON.parse(String(prior.value_json)).fingerprint!==fingerprint))put(c.kind,c.subject_id,c.user_id,now);
    }catch(e){if(isSqliteBusy(e))throw e;catalog.issue('rewarm-scan',`${c.kind}:${c.subject_id}`,c.user_id,e instanceof Error?e.message:'storage_rewarm_scan_failed');}
  }
  // Isolated event JSONL whose rows were already pruned is still a file target.
  for(const r of db.prepare(`SELECT DISTINCT v.id,v.user_id FROM storage_replicas r JOIN storage_versions v ON v.id=r.version_id JOIN storage_items i ON i.id=v.item_id
    WHERE r.released_at IS NULL AND i.kind='events' AND NOT EXISTS(SELECT 1 FROM storage_event_batches b WHERE b.item_id=i.id AND b.deleted_at IS NULL)`).all())put('file',String(r.id),String(r.user_id));
  for(const r of db.prepare("SELECT kind,subject_id,generation,user_id FROM storage_legacy_generations WHERE released_at IS NULL AND isolated_path IS NOT NULL").all())put('legacy',`${r.kind}:${r.subject_id}:${r.generation}`,String(r.user_id));
  for(let offset=0;offset<additions.length;offset+=128)catalog.transaction(()=>{
    for(const [kind,id,user,activity] of additions.slice(offset,offset+128)){
      // Carry an exact owned old purge failure into the new lane once. Existing
      // queue attempts are authoritative; never refresh them from stale issues.
      const inherited=db.prepare('SELECT 1 FROM storage_final_queue WHERE kind=? AND subject_id=?').get(kind,id)?null:inheritedRetry(host,kind,id,user);
      db.prepare(`INSERT INTO storage_final_queue(kind,subject_id,user_id,queued_at,attempt_at,failures) VALUES(?,?,?,?,?,?)
      ON CONFLICT(kind,subject_id) DO UPDATE SET state='pending',completed_at=NULL,next_attempt_at=0
      WHERE storage_final_queue.user_id=excluded.user_id AND storage_final_queue.state='completed' AND storage_final_queue.completed_at<=?`).run(kind,id,user,now,inherited?.at??null,inherited?1:0,activity);
      if(inherited)catalog.audit(user,null,null,'final_queue_retry_inherited',0,{kind,id,sourceScope:inherited.scope,actualPriorAttemptAt:inherited.at});
    }
  },'storage_final_queue_discovery');
}
function unitMembers(host:StorageHost,id:string){
  const unit=host.db.prepare('SELECT * FROM storage_native_units WHERE id=?').get(id);
  if(!unit?.manifest_json||crypto.createHash('sha256').update(String(unit.manifest_json)).digest('hex')!==unit.manifest_sha256)throw new Error('storage_final_native_manifest');
  const m=JSON.parse(String(unit.manifest_json));
  if((!m.complete && !(host.catalog.immediate && unit.state==='preparing'))||m.unitId!==id||m.userId!==unit.user_id)throw new Error('storage_final_native_identity');
  return {unit,m,members:[...m.parts,...m.rollouts] as Array<{itemId:string;versionId:string}>};
}
function legacyRow(host:StorageHost,id:string):LegacyGeneration {
  const [kind,subject,generation]=id.split(':');
  const row=host.db.prepare('SELECT * FROM storage_legacy_generations WHERE kind=? AND subject_id=? AND generation=?').get(kind,subject,Number(generation));
  if(!row)throw new Error('storage_final_legacy_missing');return row as LegacyGeneration;
}
export function finalCandidateDeadline(host:StorageHost,c:Candidate):number {
  const {catalog}=host;
  const due=(id:string)=>{const v=catalog.version(c.user_id,id);return catalog.finalDeadline(catalog.item(c.user_id,v.item_id),v);};
  if(c.kind.startsWith('rewarm-'))return 0;
  if(c.kind==='file'||c.kind==='legacy-native')return due(c.subject_id);
  if(c.kind==='events'){
    const b=host.db.prepare('SELECT i.current_version FROM storage_event_batches b JOIN storage_items i ON i.id=b.item_id WHERE b.id=? AND b.user_id=?').get(c.subject_id,c.user_id);
    if(!b?.current_version)throw new Error('storage_final_event_version');return due(String(b.current_version));
  }
  if(c.kind==='native'){
    const {unit,members}=unitMembers(host,c.subject_id);
    return Math.max(Math.max(Number(unit.verified_at),Number(unit.last_used_at),Number(unit.restored_at??0))+catalog.localHoldMs,...members.map(p=>due(p.versionId)));
  }
  const r=legacyRow(host,c.subject_id);
  const members=host.db.prepare('SELECT DISTINCT item_id,version_id FROM storage_legacy_members WHERE kind=? AND subject_id=? AND generation=? AND user_id=?').all(r.kind,r.subject_id,r.generation,r.user_id);
  return Math.max(Math.max(r.isolated_at??catalog.now(),r.verified_at)+catalog.localHoldMs,...members.map(p=>due(String(p.version_id))));
}
async function releaseFile(host:StorageHost,user:string,id:string,available:()=>void):Promise<number>{
  let version=host.catalog.version(user,id),item=host.catalog.item(user,version.item_id);
  const file=host.source(item);
  if(item.current_version!==id&&!host.db.prepare('SELECT 1 FROM storage_replicas WHERE version_id=? AND released_at IS NULL').get(id))return 0;
  if(item.current_version===id && (fs.existsSync(file) || version.state==='isolating')){
    if(JSON.parse(item.locator_json).root.startsWith('agy:'))await host.agy.archiveLog(item);
    else await host.files.archive(user,item.id);
    item=host.catalog.item(user,item.id);version=host.catalog.version(user,item.current_version!);
    // A changed rewarm was committed by archive(). Finish its own version
    // now, never apply an earlier generation's proof to the changed bytes.
    if(version.id!==id){
      if(!host.catalog.immediate)throw new Error('storage_final_version_replaced');
      id=version.id;
    }
  }
  await verifyFinalVersion(host,user,id,available);
  let bytes=0;
  for(const replica of host.db.prepare('SELECT * FROM storage_replicas WHERE version_id=? AND released_at IS NULL').all(id) as StorageReplica[]){
    available();bytes+=JSON.parse(item.locator_json).root.startsWith('agy:')?await host.agy.purgeReplica(replica,available):host.files.purge(replica);
  }
  host.writeIndex(user,JSON.parse(item.locator_json).root);return bytes;
}
async function releaseLegacy(host:StorageHost,row:LegacyGeneration,available:()=>void):Promise<number>{
  const lock=acquireColdStorageLock(host.legacyRoots,row.kind==='conversation'?row.subject_id:`${row.kind}-${row.subject_id}`);
  try{
    if(crypto.createHash('sha256').update(row.manifest_json).digest('hex')!==row.manifest_sha256||row.remote_drive!==host.policy.driveId)throw new Error('storage_final_legacy_identity');
    const members=host.db.prepare('SELECT DISTINCT item_id FROM storage_legacy_members WHERE kind=? AND subject_id=? AND generation=? AND user_id=?').all(row.kind,row.subject_id,row.generation,row.user_id);
    const bindings=members.map(p=>{const item=host.catalog.item(row.user_id,String(p.item_id));host.guardObject(item,host.source(item));return {id:item.id,revision:host.catalog.item(row.user_id,item.id).revision};});
    const m=JSON.parse(row.manifest_json);
    if(m.userId!==row.user_id || m.generation!==row.generation || (row.kind==='voice'?m.id!==row.subject_id:row.kind==='reader'?m.versionId!==row.subject_id:m.conversationId!==row.subject_id))throw new Error('storage_final_legacy_manifest_owner');
    const roots=host.legacyRoots as typeof host.legacyRoots&{readerIsolationRoot:string};
    const isolationRoot=row.kind==='conversation'?roots.isolationRoot:row.kind==='voice'?roots.voiceIsolationRoot:roots.readerIsolationRoot;
    const state=legacyIsolationState(host.db,row,isolationRoot,host.catalog.now(),host.catalog.immediate);
    await verifyPortableLegacy(host,row);available();
    if(state.missing){
      // This is reconciliation, not a new deletion. The exact old purge audit,
      // immutable archive identity and independent recovery proof are required;
      // an unknown absence/trash fails before starting another full download.
      if(!path.posix.basename(row.remote_path).includes(row.archive_sha256))throw new Error('storage_legacy_remote_not_content_addressed');
      await host.reader.assertPresent(row.remote_path,row.archive_bytes);available();
      for(const captured of bindings){const item=host.catalog.item(row.user_id,captured.id);host.guardObject(item,host.source(item));
        if(host.catalog.item(row.user_id,captured.id).revision!==captured.revision)throw new Error('storage_final_usage_or_version_changed');}
      return purgeLegacyGeneration(host.db,row,{isolationRoot,remoteVerified:true,now:host.catalog.now(),graceDays:host.catalog.immediate?0:1,committed:host.catalog.immediate,finalReadback:!host.catalog.immediate,reconcileMissingOnly:true}).releasedBytes;
    }
    if(host.catalog.immediate){
      if(!row.verified_at || !/^[a-f0-9]{64}$/.test(row.archive_sha256) || row.archive_bytes<=0)throw new Error('storage_legacy_evidence_missing');
      await host.reader.assertPresent(row.remote_path,row.archive_bytes);
    }else{
    const stream=await host.reader.stream(row.remote_path,row.archive_bytes);
    if(row.kind==='voice')await consumeAgeFile({stream,identity:host.policy.identity,cipherSha256:row.archive_sha256,cipherBytes:row.archive_bytes,sha256:m.sha256,bytes:m.size});
    else{
      const members:Record<string,TarMember>={'manifest.json':{size:Buffer.byteLength(row.manifest_json),sha256:row.manifest_sha256}};
      for(const e of m.entries)members[row.kind==='conversation'?`${e.kind}/${e.relativePath}`:`resources/${e.relativePath}`]={size:e.size,sha256:e.sha256};
      await verifyTarStream({stream,identity:host.policy.identity,ciphertextSha256:row.archive_sha256,ciphertextBytes:row.archive_bytes,members,
        maxPlaintextBytes:Object.values(members).reduce((n,e)=>n+(e.size??0),0),age:host.chunks.age});
    }
    }
    available();
    for(const captured of bindings){const item=host.catalog.item(row.user_id,captured.id);host.guardObject(item,host.source(item));
      if(host.catalog.item(row.user_id,captured.id).revision!==captured.revision)throw new Error('storage_final_usage_or_version_changed');}
    host.catalog.audit(row.user_id,null,null,host.catalog.immediate?'final_legacy_commit_confirmed':'final_legacy_readback_verified',0,{kind:row.kind,id:row.subject_id,generation:row.generation,cipherSha256:row.archive_sha256,streamed:!host.catalog.immediate});
    return purgeLegacyGeneration(host.db,row,{isolationRoot:row.kind==='conversation'?roots.isolationRoot:row.kind==='voice'?roots.voiceIsolationRoot:roots.readerIsolationRoot,
      remoteVerified:true,now:host.catalog.now(),graceDays:host.catalog.immediate?0:1,committed:host.catalog.immediate,finalReadback:!host.catalog.immediate}).releasedBytes;
  }finally{removeColdStorageLock(lock);}
}
// Recompute after cloud I/O. StorageHost also rechecks each member at
// the source move and the final unlink, including inside local transactions.
function canRunAlongsideJobs(host:StorageHost,c:Candidate):boolean {
  const {db,catalog}=host;
  if(!catalog.immediate || !storageJobsActive(db))return true;
  const user=c.user_id,id=c.subject_id;
  if(c.kind==='file' || c.kind==='legacy-native'){
    const version=catalog.version(user,id);
    return releaseItemIdle(db,catalog.item(user,version.item_id));
  }
  if(c.kind==='events'){
    const b=db.prepare(`SELECT b.item_id,j.conversation_id FROM storage_event_batches b
      JOIN jobs j ON j.id=b.job_id WHERE b.id=? AND b.user_id=?`).get(id,user);
    return Boolean(b && conversationIdle(db,user,b.conversation_id) && releaseItemIdle(db,catalog.item(user,String(b.item_id))));
  }
  if(c.kind==='native'){
    const unit=db.prepare('SELECT conversation_id FROM storage_native_units WHERE id=? AND user_id=?').get(id,user);
    return conversationIdle(db,user,unit?.conversation_id);
  }
  if(c.kind==='legacy'){
    const row=legacyRow(host,id);
    if(row.user_id!==user)return false;
    if(row.kind==='conversation')return conversationIdle(db,user,row.subject_id);
    if(row.kind==='voice')return conversationIdle(db,user,db.prepare(
      'SELECT conversation_id FROM voice_transcriptions WHERE id=? AND user_id=?').get(row.subject_id,user)?.conversation_id);
  }
  return false;
}
function releaseGuard(host:StorageHost,c:Candidate,available:()=>void){
  return ()=>{
    available();
    if(!canRunAlongsideJobs(host,c))throw new Error('storage_release_scope_busy');
  };
}
async function executeFinal(host:StorageHost,c:Candidate,available:()=>void):Promise<number>{
  if(c.kind==='rewarm-file'||c.kind==='rewarm-native'){
    const fingerprint=rewarmFingerprint(host,c);if(!fingerprint)return 0;
    if(c.kind==='rewarm-file'){
      const item=host.catalog.item(c.user_id,c.subject_id);
      const files=JSON.parse(item.locator_json).root.startsWith('agy:')?host.agy.files:host.files;
      await files.prepareRewarm(c.user_id,c.subject_id);
    }else{
      const {unit,m}=unitMembers(host,c.subject_id);
      const id=m.format==='pp-agy-native-unit-v1'?await host.agy.archive(m.accountId,m.nativeIds[0],{cachePressure:true,prepareOnly:true})
        :await host.native.archive(String(unit.conversation_id),process.env.STORAGE_ENGINE_VERSION||'unknown',m.lineage.roots[0],String(unit.conversation_id).startsWith('orphan:')?{userId:c.user_id,executor:m.lineage.executorId}:undefined,undefined,{cachePressure:true,prepareOnly:true});
      if(!id)throw new Error('storage_rewarm_native_not_ready');
    }
    if(rewarmFingerprint(host,c)!==fingerprint)throw new Error('storage_rewarm_source_changed');
    host.db.prepare('INSERT INTO storage_scan_state VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at')
      .run(`${c.kind}:${c.subject_id}`,JSON.stringify({fingerprint}),host.catalog.now());
    return 0;
  }
  if(c.kind==='legacy-native'){
    const v=host.catalog.version(c.user_id,c.subject_id),item=host.catalog.item(c.user_id,v.item_id);
    if(!host.catalog.immediate || item.kind!=='native-history')throw new Error('storage_legacy_native_scope');
    if(item.current_version!==v.id || v.state!=='local')return 0;
    const rows=host.db.prepare(`SELECT DISTINCT c.id,c.codex_thread_id FROM storage_legacy_members m JOIN conversations c
      ON c.id=m.subject_id AND c.user_id=m.user_id WHERE m.kind='conversation' AND m.item_id=? AND m.version_id=?
      AND m.user_id=? AND c.deleted_at IS NULL AND c.deletion_state='active'`).all(item.id,v.id,c.user_id);
    if(rows.length!==1 || !rows[0].codex_thread_id)throw new Error('storage_legacy_native_owner');
    const id=await host.native.archive(String(rows[0].id),process.env.STORAGE_ENGINE_VERSION||'unknown',String(rows[0].codex_thread_id));
    if(!id)throw new Error('storage_final_native_not_due');
    const result=await executeFinal(host,{...c,kind:'native',subject_id:id},available);
    if(fs.existsSync(host.source(item)))throw new Error('storage_legacy_native_family_pending');
    return result;
  }
  if(c.kind==='file')return releaseFile(host,c.user_id,c.subject_id,available);
  if(c.kind==='legacy'){
    const row=legacyRow(host,c.subject_id);
    if(row.user_id!==c.user_id)throw new Error('storage_final_legacy_owner');
    return releaseLegacy(host,row,available);
  }
  if(c.kind==='events'){
    const batch=host.db.prepare('SELECT * FROM storage_event_batches WHERE id=? AND user_id=?').get(c.subject_id,c.user_id) as Parameters<typeof archiveEventBatch>[1];
    if(!batch)throw new Error('storage_final_event_owner');
    let item=host.catalog.item(c.user_id,batch.item_id);
    if(host.catalog.immediate && !item.current_version){
      const owned=host.db.prepare(`SELECT 1 FROM jobs j JOIN conversations c ON c.id=j.conversation_id WHERE j.id=? AND c.user_id=?
        AND c.deleted_at IS NULL AND c.deletion_state='active' AND j.status NOT IN ('running','queued')`).get(batch.job_id,c.user_id);
      if(!owned)throw new Error('storage_event_job_became_active');
      await archiveEventBatch(host.files,batch,{beforePrune:available});
      item=host.catalog.item(c.user_id,batch.item_id);
    }
    if(!item.current_version)throw new Error('storage_final_event_version');
    if(fs.existsSync(host.source(item)))await host.files.archive(c.user_id,item.id,{expectedVersion:item.current_version});
    await verifyFinalVersion(host,c.user_id,item.current_version,available);
    await archiveEventBatch(host.files,batch,{verifyExisting:async()=>{},beforePrune:available});
    return releaseFile(host,c.user_id,item.current_version,available);
  }
  let {unit,m,members}=unitMembers(host,c.subject_id);
  if(unit.user_id!==c.user_id)throw new Error('storage_final_native_owner');
  if(['restored','verified','isolating','preparing'].includes(String(unit.state))){
    const cachePressure=unit.state!=='preparing';
    const id=m.format==='pp-agy-native-unit-v1'?await host.agy.archive(m.accountId,m.nativeIds[0],{cachePressure})
      :await host.native.archive(String(unit.conversation_id),process.env.STORAGE_ENGINE_VERSION||'unknown',m.lineage.roots[0],String(unit.conversation_id).startsWith('orphan:')?{userId:c.user_id,executor:m.lineage.executorId}:undefined,undefined,{cachePressure});
    if(!id)throw new Error('storage_final_native_not_due');
    if(id!==c.subject_id){
      if(!host.catalog.immediate)return 0;
      c={...c,subject_id:id};
    }
    ({unit,m,members}=unitMembers(host,c.subject_id));
  }
  if(!m.complete || !unit.verified_at || unit.user_id!==c.user_id || !['isolated','evicting','cold'].includes(String(unit.state)))throw new Error('storage_final_native_incomplete');
  if(m.format==='pp-agy-native-unit-v1')await host.agy.prepareFinal(c.subject_id);
  else if(host.catalog.immediate && await host.native.refreshIsolatedHistory(c.subject_id,c.user_id,available)){
    ({unit,m,members}=unitMembers(host,c.subject_id));
    if(unit.user_id!==c.user_id || !m.complete || !['isolated','evicting'].includes(String(unit.state)))throw new Error('storage_final_native_incomplete');
  }
  await verifyPortableNative(host,c.subject_id,c.user_id,String(unit.manifest_sha256));
  for(const p of members){
    if(host.catalog.version(c.user_id,p.versionId).item_id!==p.itemId)throw new Error('storage_final_native_member');
    await verifyFinalVersion(host,c.user_id,p.versionId,available);
  }
  available();
  if(m.format==='pp-agy-native-unit-v1')return host.agy.purge(c.subject_id,available);
  for(const p of members)for(const r of host.db.prepare('SELECT * FROM storage_replicas WHERE version_id=? AND released_at IS NULL').all(p.versionId) as StorageReplica[])host.native.files.checkPurge(r);
  return host.native.purgeHistory(unit as unknown as Parameters<typeof host.native.purgeHistory>[0],()=>{
    let bytes=0;
    for(const p of members)for(const replica of host.db.prepare('SELECT * FROM storage_replicas WHERE version_id=? AND released_at IS NULL').all(p.versionId) as StorageReplica[]){available();bytes+=host.native.files.purge(replica);}
    return bytes;
  });
}
// The initial operation already owns the maintenance lock and the one
// admitted object slot. Only failures/interruption need rediscovery.
export async function releaseCommitted(host:StorageHost,kind:'file'|'native'|'events',user:string,id:string,available:()=>void):Promise<number>{
  if(!host.catalog.immediate)return 0;
  const candidate={kind,user_id:user,subject_id:id,queued_at:host.catalog.now(),attempt_at:null,failures:0};
  const check=releaseGuard(host,candidate,available);check();
  const bytes=await withStorageTransfer(()=>executeFinal(host,candidate,check),300_000,check);
  host.catalog.audit(user,null,null,'committed_release_completed',0,{kind,id,releasedBytes:bytes});
  return bytes;
}

export async function runFinalVerification(host:StorageHost,attempt:(id:string)=>boolean,available:()=>void,lane:'all'|'release'|'prepare'='all',discover=true):Promise<{attempted:boolean;releasedBytes:number;error?:string}> {
  if(discover)discoverFinalQueue(host);
  const now=host.catalog.now();
  const candidates=host.db.prepare(`SELECT * FROM storage_final_queue WHERE state='pending' AND next_attempt_at<=?
    AND (?='all' OR (?='prepare' AND kind LIKE 'rewarm-%') OR (?='release' AND kind NOT LIKE 'rewarm-%'))
    ORDER BY CASE WHEN ? AND kind='legacy' THEN 1 ELSE 0 END,CASE WHEN kind LIKE 'rewarm-%' THEN 1 ELSE 0 END,CASE WHEN failures>0 AND attempt_at<? THEN 0 ELSE 1 END,COALESCE(attempt_at,queued_at),kind,subject_id LIMIT 256`).all(now,lane,lane,lane,host.catalog.immediate?1:0,now-STORAGE_DAY) as Candidate[];
  for(const c of candidates){
    if(c.kind==='native' && host.db.prepare("SELECT 1 FROM storage_native_units WHERE id=? AND user_id=? AND state='stale'").get(c.subject_id,c.user_id)){
      host.db.prepare("UPDATE storage_final_queue SET state='superseded',error='native_preparation_changed' WHERE kind=? AND subject_id=?").run(c.kind,c.subject_id);
      host.catalog.audit(c.user_id,null,null,'final_queue_superseded',0,{kind:c.kind,id:c.subject_id,reason:'native_preparation_changed',notReleased:true});continue;
    }
    let deadline:number;
    try{deadline=finalCandidateDeadline(host,c);}catch(e){deadline=now;}
    if(deadline>now){host.db.prepare('UPDATE storage_final_queue SET next_attempt_at=? WHERE kind=? AND subject_id=?').run(deadline,c.kind,c.subject_id);continue;}
    // A busy conversation must not consume the tick's only transfer slot.
    // Rotate its admission check without adding a failure or a hold period.
    let idle=true;
    try{idle=canRunAlongsideJobs(host,c);}catch(e){if(isSqliteBusy(e))throw e;} // report malformed records in the normal error path
    if(!idle){
      host.db.prepare('UPDATE storage_final_queue SET attempt_at=? WHERE kind=? AND subject_id=?').run(now,c.kind,c.subject_id);
      continue;
    }
    if(!attempt(`${c.kind}:${c.subject_id}`))return {attempted:false,releasedBytes:0};
    // An interrupted operation is not success, and gets neither a fresh queue
    // position nor an immediate monopolising retry after process restart.
    host.db.prepare('UPDATE storage_final_queue SET attempt_at=?,next_attempt_at=? WHERE kind=? AND subject_id=?').run(now,now+120_000,c.kind,c.subject_id);
    const auditStart=Number(host.db.prepare('SELECT COALESCE(MAX(id),0) id FROM storage_audit').get()!.id);
    try{
      const check=releaseGuard(host,c,available);check();
      const bytes=await withStorageTransfer(()=>executeFinal(host,c,check),300_000,check);
      host.db.prepare("UPDATE storage_final_queue SET state='completed',completed_at=?,error=NULL WHERE kind=? AND subject_id=?").run(host.catalog.now(),c.kind,c.subject_id);
      host.catalog.resolveIssue('final-verification',`${c.kind}:${c.subject_id}`);
      host.catalog.audit(c.user_id,null,null,c.kind.startsWith('rewarm-')?'rewarm_preparation_completed':'final_queue_processed',0,{kind:c.kind,id:c.subject_id,releasedBytes:bytes});
      return {attempted:true,releasedBytes:bytes};
    }catch(e){
      const error=e instanceof Error?e.message:'storage_final_failed',next=host.catalog.now()+(host.catalog.immediate?Math.min(15*60_000,60_000*2**Math.min(c.failures,4)):Math.min(STORAGE_DAY,120_000*2**Math.min(c.failures,10)));
      host.db.prepare('UPDATE storage_final_queue SET failures=failures+1,next_attempt_at=?,error=? WHERE kind=? AND subject_id=?').run(next,error,c.kind,c.subject_id);
      host.catalog.issue('final-verification',`${c.kind}:${c.subject_id}`,c.user_id,error);
      const releasedBytes=Number(host.db.prepare("SELECT COALESCE(SUM(bytes),0) n FROM storage_audit WHERE id>? AND user_id=? AND action IN ('physically_released','legacy_physically_released')").get(auditStart,c.user_id)!.n);
      host.catalog.audit(c.user_id,null,null,'final_verification_deferred',0,{kind:c.kind,id:c.subject_id,error,releasedBytes,nextAttemptAt:next});
      return {attempted:true,releasedBytes,error};
    }
  }
  return {attempted:false,releasedBytes:0};
}
