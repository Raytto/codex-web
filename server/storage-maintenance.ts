import {withStorageTransfer} from './storage-transfer-control.js';
import {runEarlyUploads,type EarlyReceipt} from './storage-early-upload.js';
import {reconcileColdVoice} from './storage-legacy-voice.js';
import {storageDeliveryActive,storageLocalExecutionActive,storageUploadActive,storageRestoreActive,storageJobsActive} from './storage-release-scope.js';
import {migrateObservationWindows} from './storage-protection-policy.js';
import {releaseCommitted,runFinalVerification,discoverFinalQueue} from './storage-final-queue.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {reconcileStorageProcess,type StorageHost} from './storage-host.js';
import type {StorageChunk,StorageItem,StorageReplica} from './storage-catalog.js';
import {acquireColdStorageLock,removeColdStorageLock} from './conversation-cold-storage.js';
import {readLineageInventory} from './conversation-lineage.js';
import {nativeOwnership,enrollNativeRollouts} from './storage-native-ownership.js';
import {legacyIsolationDue,purgeLegacyGeneration} from './storage-legacy-isolation.js';
import {eventArchiveCandidates,prepareEventBatch,archiveEventBatch,reconcileEventReferences} from './storage-events.js';
import {storageRoot} from './storage-inventory.js';
import {STORAGE_DAY} from './storage-lifecycle-policy.js';
import {collectStorageCloud} from './storage-cloud-gc.js';
import {verifyPortableVersion,verifyPortableLegacy,verifyPortableNative,resetPortableRecoveryProof} from './storage-recovery-proof.js';
import {enforceWarmCacheBudget} from './storage-cache.js';
import {collectNativeRebuildable} from './storage-local-gc.js';
import {acquireCodexLifecycleLock,assertNoUnmanagedCodexRuntime} from './codex-lifecycle-lock.js';
import {isSqliteBusy,retrySqliteBusy,shortSqliteAttempt} from './sqlite-contention.js';

export type MaintenanceReceipt={early?:EarlyReceipt;startedAt:number;finishedAt:number;inventory:unknown;legacyImported:number;filesIsolated:number;nativeUnits:number;blockedCount:number;
  eventRowsArchived:number;releasedBytes:number;blocked:Array<{scope:string;id:string;reason:string}>;deadlineReached:boolean;operationsAttempted:number;yieldedToUser:boolean;conservative:boolean;
  outcome?:'completed'|'deferred'|'failed';retryable?:boolean;error?:string;failurePhase?:string;auditPending?:boolean};
export function maintenanceLock(root:string,name='maintenance'):()=>void{
  fs.mkdirSync(root,{recursive:true,mode:0o700});const fd=fs.openSync(path.join(root,`.${name}.flock`),fs.constants.O_CREAT|fs.constants.O_RDWR|fs.constants.O_NOFOLLOW,0o600);
  try{execFileSync('flock',['--exclusive','--nonblock','3'],{stdio:['ignore','ignore','pipe',fd]});return()=>fs.closeSync(fd);}
  catch{fs.closeSync(fd);throw new Error(`storage_${name}_already_running`);}
}
export async function verifyVersionPresent(host:StorageHost,userId:string,versionId:string):Promise<void>{
  const version=host.catalog.version(userId,versionId);if(!version.verified_at)throw new Error('storage_remote_version_unverified');
  // Cipher chunks alone are insufficient after losing the original server.
  // Its immutable manifest/ownership must also be reachable from a verified
  // cloud recovery point or portable object catalogue before local release.
  if(!host.db.prepare(`SELECT 1 FROM storage_backup_materials m JOIN storage_backup_points b ON b.id=m.point_id
    WHERE m.user_id=? AND m.version_id=? AND b.state='verified'`).get(userId,versionId)){
    try{await verifyPortableVersion(host,userId,versionId);}catch(error){if(error instanceof Error&&error.message==='storage_recovery_catalog_proof_pending')throw new Error('storage_version_recovery_manifest_pending');throw error;}
  }
  const chunks=host.db.prepare(`SELECT c.* FROM storage_version_chunks v JOIN storage_chunks c ON c.id=v.chunk_id WHERE v.version_id=? ORDER BY v.ordinal`).all(versionId) as StorageChunk[];
  if(chunks.reduce((sum,c)=>sum+c.plaintext_bytes,0)!==version.logical_bytes)throw new Error('storage_remote_chunks_missing');
  if(host.catalog.immediate && (!chunks.length || chunks.some(c=>!c.verified_at || c.verified_at>host.catalog.now() || !c.remote_file_id
    || c.remote_drive!==host.policy.driveId || c.codec!=='gzip-age-v1' || c.ciphertext_bytes<=0 || c.plaintext_bytes<0
    || !/^[a-f0-9]{64}$/.test(c.plaintext_sha256) || !/^[a-f0-9]{64}$/.test(c.ciphertext_sha256)
    || c.remote_path!==[host.policy.remoteRoot,userId,'chunks',c.plaintext_sha256.slice(0,2),c.plaintext_sha256+'-'+c.ciphertext_sha256+'.gz.age'].join('/'))))
    throw new Error('storage_commit_evidence_missing');
  for(const chunk of chunks){if(chunk.user_id!==userId)throw new Error('storage_remote_owner');await host.reader.assertPresent(chunk.remote_path,chunk.ciphertext_bytes,chunk.remote_file_id);}
}
/** Metadata only. A remote execution or a disconnected delivery may last
 * for days. Preserve progress under the instance lock in smaller slices.
 * Never use this path to admit an archive, a release or a native DB check. */
export function scopedInventorySlice(host:StorageHost,force:boolean,maxMs:number,available:()=>boolean){
  const ready=()=>available()&&!storageLocalExecutionActive(host.db);
  if(!ready())return null;
  return shortSqliteAttempt(host.db,()=>host.inventory(force,{
    available:ready,maxRows:256,maxMs:Math.min(250,Math.max(0,maxMs)),registrations:true,metadataOnly:true,
  }));
}

/** Incremental maintenance. Every pass has bounded work; all
 * intentions and errors survive in the catalogue, including unknown owners. */
export async function runStorageMaintenance(host:StorageHost,options:{preupload?:'copy'|'register';reclaimOnly?:boolean;inventory?:boolean;maxItems?:number;budgetMs?:number;conservative?:boolean}={}):Promise<MaintenanceReceipt>{
 const release=maintenanceLock(host.roots.lifecycleRoot!),started=Date.now(),deadline=started+(options.budgetMs??10*60_000),max=options.maxItems??32;
 const result:MaintenanceReceipt={startedAt:started,finishedAt:0,inventory:null,legacyImported:0,filesIsolated:0,nativeUnits:0,eventRowsArchived:0,releasedBytes:0,blocked:[],blockedCount:0,deadlineReached:false,operationsAttempted:0,yieldedToUser:false,conservative:options.conservative===true};
 const statusFile=path.join(host.roots.lifecycleRoot!,'maintenance-progress.json');
 let activePhase='inventory',nextPhase:string|undefined,subject:string|null=null,completed=false;
 const checkpoint=(state:'running'|'finished'|'failed'|'deferred')=>{
  const value={format:'pp-storage-maintenance-progress-v1',pid:process.pid,startedAt:started,updatedAt:Date.now(),phase:activePhase,subject,state,operationsAttempted:result.operationsAttempted,blockedCount:result.blockedCount,error:result.error,auditPending:result.auditPending};
  const temporary=statusFile+'.'+crypto.randomUUID()+'.tmp';fs.writeFileSync(temporary,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,statusFile);
 };
 // Only individual idempotent metadata steps may be replayed. Never retry an
 // entire phase/pass: a cloud operation or local release may already have run.
 const metadata=<T>(label:string,run:()=>T)=>retrySqliteBusy(()=>shortSqliteAttempt(host.db,run),{label:`storage_tick_${label}`,maxMs:10_000,attempts:16});
 const defer=(phase:string)=>{result.outcome='deferred';result.retryable=true;result.error='storage_database_busy';result.failurePhase=phase;
  console.warn(JSON.stringify({event:'storage_maintenance_deferred',code:'SQLITE_BUSY',phase,startedAt:started,operationsAttempted:result.operationsAttempted,retry:'next_natural_tick'}));};
 const blocked=(scope:string,id:string,owner:string|null,error:unknown)=>{const reason=error instanceof Error?error.message:'storage_maintenance_failed';host.catalog.issue(scope,id,owner,reason);result.blockedCount++;if(result.blocked.length<256)result.blocked.push({scope,id,reason});};
 // Under load, admit only already queued recovery/release work. A tick
 // that started idle still yields its broad scan when foreground work starts.
 let scoped=false;
 const foregroundBusy=()=>storageRestoreActive(host.db)||storageUploadActive(host.db)||(scoped?storageDeliveryActive(host.db):storageJobsActive(host.db));
 const available=()=>{
  if(foregroundBusy()){
   result.yieldedToUser=true;return false;
  }
  if(Date.now()<deadline)return true;result.deadlineReached=true;return false;
 };
 const within=()=>result.operationsAttempted<max&&available();
 const attempt=(id?:string)=>{if(!within())return false;result.operationsAttempted++;subject=id??null;
  if(nextPhase)host.db.prepare("INSERT INTO storage_scan_state VALUES('maintenance-phase',?,?) ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").run(JSON.stringify({next:nextPhase}),Date.now());
  checkpoint('running');return true;};
 const requireAvailable=()=>{if(!available())throw new Error(result.yieldedToUser?'storage_yield_to_user':'storage_maintenance_deadline');};

 try{
  if(fs.existsSync(statusFile)){
   const st=fs.lstatSync(statusFile);if(!st.isFile()||st.isSymbolicLink()||st.size>65536)throw new Error('storage_maintenance_progress_invalid');
   const prior=JSON.parse(fs.readFileSync(statusFile,'utf8'));
   if(['running','deferred','failed'].includes(prior.state))await metadata('prior_receipt',()=>host.catalog.audit('__shared__',null,null,'maintenance_interrupted',0,{phase:prior.phase,subject:prior.subject,startedAt:prior.startedAt,lastUpdatedAt:prior.updatedAt,state:prior.state,error:prior.error,auditPending:prior.auditPending}));
  }
  checkpoint('running');resetPortableRecoveryProof(host);
  scoped=host.catalog.immediate && !options.conservative && (options.reclaimOnly===true || storageJobsActive(host.db));
  if(!within()){completed=true;return result;}
  if(host.catalog.local24h && !options.conservative)
    await metadata('observation_migration',()=>migrateObservationWindows(host.catalog));
  const foreground=()=>{
    if(foregroundBusy()){
      result.yieldedToUser=true;throw new Error('storage_yield_to_user');
    }
  };
  // The between-object budget cannot time out an admitted transfer.
  // Foreground uploads may interrupt a resumable stream at any point.
  const backgroundTransfer=<T>(work:()=>Promise<T>)=>withStorageTransfer(work,300_000,foreground);
  const finish=async(kind:'file'|'events'|'native',user:string,id:string)=>{
    if(host.catalog.immediate&&!options.conservative)result.releasedBytes+=await releaseCommitted(host,kind,user,id,foreground);
  };
  let discovered=false,finalAttempted=false;
  const finalLane=async(lane:'release'|'prepare')=>{
    if(!host.catalog.local24h || options.conservative)return;
    if(host.catalog.immediate && lane==='prepare')return;
    const final=await runFinalVerification(host,attempt,foreground,lane,!scoped&&!discovered);
    discovered=true;finalAttempted=final.attempted;
    result.releasedBytes+=final.releasedBytes;
    if(final.error){result.blockedCount++;result.blocked.push({scope:'final-verification',id:subject??'',reason:final.error});}
  };
  const early=async(slots:number,until=deadline)=>{
    if(!host.catalog.immediate || options.conservative || !within())return;
    const copyAvailable=()=>within()&&Date.now()<until&&!storageLocalExecutionActive(host.db);
    const copyGuard=()=>{foreground();if(storageLocalExecutionActive(host.db)){
      result.yieldedToUser=true;throw Error('storage_yield_to_user');
    }};
    if(!copyAvailable()){if(options.preupload)result.yieldedToUser=true;return;}
    activePhase='early-upload';checkpoint('running');
    const receipt=await runEarlyUploads(host,slots,{
      available:copyAvailable,attempt,foreground:copyGuard,blocked,
      release:(user,id)=>releaseCommitted(host,'file',user,id,copyGuard),
    },options.preupload==='register'?max:4);
    result.early=receipt;result.releasedBytes+=receipt.releasedBytes;
  };
  if(options.preupload){
    if(!host.catalog.immediate || options.conservative || options.reclaimOnly)throw Error('storage_immediate_policy_required');
    await early(options.preupload==='register'?0:max);completed=true;return result;
  }
  // Keep the existing cap for all phases together. On a busy host, never
  // convert or run an unbounded inventory because a remote job was admitted.
  const earlyCutoff=started+Math.floor((deadline-started)*0.6);
  const earlySlots=Math.floor(max*3/4);
  if(options.reclaimOnly || scoped){
    if(!host.catalog.immediate || options.conservative)throw new Error('storage_immediate_policy_required');
    if(!options.reclaimOnly && within()){
      activePhase='inventory';checkpoint('running');
      result.inventory=scopedInventorySlice(host,options.inventory===true,
        Math.min(deadline-Date.now(),Math.floor((deadline-started)/10)),available);
    }
    const rotate=!options.reclaimOnly && max===1 && !storageLocalExecutionActive(host.db);
    if(rotate && host.db.prepare("SELECT 1 FROM storage_scan_state WHERE name='scoped-next-early'").get()){
      await early(1);host.db.prepare("DELETE FROM storage_scan_state WHERE name='scoped-next-early'").run();
    }
    if(within()){
      activePhase='reclaim';
      discoverFinalQueue(host);
      if(max>1 && !options.reclaimOnly){
        // Release an already committed, due copy before admitting new work.
        await finalLane('release');
        await early(earlySlots,earlyCutoff);
        activePhase='reclaim';
      }
      while(within()){
        const prior=result.operationsAttempted;
        await finalLane('release');
        if(prior===result.operationsAttempted)break;
      }
      if(rotate && result.operationsAttempted)host.db.prepare("INSERT OR IGNORE INTO storage_scan_state VALUES('scoped-next-early','{}',?)").run(Date.now());
      if(rotate && within() && !result.early)await early(1);
    }
    completed=true;return result;
  }
  let inventoried=false;
  const ensureInventory=()=>{
   if(inventoried)return;
   activePhase='inventory';checkpoint('running');
   const remaining=Math.max(0,deadline-Date.now());
   const slice=Math.min(1500,remaining,Math.floor((deadline-started)/10));
   result.inventory=shortSqliteAttempt(host.db,()=>host.inventory(options.inventory===true,{available,maxRows:1024,maxMs:slice,registrations:true}));
   inventoried=true;
  };
  // Never let continued pre-upload demand consume an entire pass before
  // reconciliation. Reserve a due release and a bounded metadata slice.
  // One- and two-slot configurations continue to rotate through all lanes.
  let reservedRelease=false;
  if(max>1){
    ensureInventory();
    if(max>2 && within() && host.catalog.immediate && !options.conservative){
      activePhase='final-verification';subject=null;checkpoint('running');
      await finalLane('release');reservedRelease=true;
      nextPhase=undefined;
      await early(Math.min(earlySlots,max-result.operationsAttempted-1),earlyCutoff);
    }
  }
  const phases=[
   {name:'final-verification',run:async()=>{if(!reservedRelease)await finalLane('release');}},
   {name:'early-upload',run:async()=>{if(max<=2)await early(1);}},
   {name:'rewarm-preparation',run:()=>finalLane('prepare')},
   {name:'legacy-import',run:async()=>{
  for(const old of host.db.prepare(`SELECT s.conversation_id,s.generation,c.user_id FROM (
    SELECT conversation_id,generation,verified_at FROM conversation_storage WHERE verified_at IS NOT NULL AND manifest_json IS NOT NULL
    UNION ALL SELECT g.subject_id,g.generation,g.verified_at FROM storage_legacy_generations g
      WHERE g.kind='conversation' AND g.verified_at IS NOT NULL AND g.manifest_json IS NOT NULL AND NOT EXISTS(SELECT 1 FROM conversation_storage current
        WHERE current.conversation_id=g.subject_id AND current.generation=g.generation AND current.verified_at IS NOT NULL)
      AND EXISTS(SELECT 1 FROM conversations owner WHERE owner.id=g.subject_id AND owner.user_id=g.user_id)
    ) s JOIN conversations c ON c.id=s.conversation_id
    WHERE c.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM storage_legacy_imports i
    WHERE i.kind='conversation' AND i.subject_id=s.conversation_id AND i.generation=s.generation AND i.verified_at IS NOT NULL)
    ORDER BY CASE WHEN EXISTS(SELECT 1 FROM storage_issues WHERE scope='legacy-import' AND source_key=s.conversation_id
      AND resolved_at IS NULL AND last_seen_at<?) THEN 0 ELSE 1 END,
      COALESCE((SELECT last_seen_at FROM storage_issues WHERE scope='legacy-import' AND source_key=s.conversation_id AND resolved_at IS NULL),0),s.verified_at LIMIT ?`).all(Date.now()-STORAGE_DAY,max)){
    if(!within())break;
    if(!attempt(String(old.conversation_id)))break;
    try{await backgroundTransfer(()=>host.importConversation(String(old.conversation_id),Number(old.generation)));result.legacyImported++;host.catalog.resolveIssue('legacy-import',String(old.conversation_id));}
    catch(e){blocked('legacy-import',String(old.conversation_id),String(old.user_id),e);}
  }
   }},
   {name:'legacy-resource',run:async()=>{
  for(const resource of host.db.prepare(`SELECT * FROM (
    SELECT 'reader' kind,id,user_id,storage_generation generation FROM reading_source_versions WHERE storage_verified_at IS NOT NULL
    UNION ALL SELECT 'voice',id,user_id,audio_generation FROM voice_transcriptions WHERE audio_verified_at IS NOT NULL) r
    WHERE NOT EXISTS(SELECT 1 FROM storage_legacy_imports i WHERE i.kind=r.kind AND i.subject_id=r.id AND i.generation=r.generation AND i.verified_at IS NOT NULL)
    ORDER BY CASE WHEN EXISTS(SELECT 1 FROM storage_issues WHERE scope='legacy-resource' AND source_key=r.kind||':'||r.id
      AND resolved_at IS NULL AND last_seen_at<?) THEN 0 ELSE 1 END,
      COALESCE((SELECT last_seen_at FROM storage_issues WHERE scope='legacy-resource' AND source_key=r.kind||':'||r.id AND resolved_at IS NULL),0),r.id LIMIT ?`).all(Date.now()-STORAGE_DAY,max)){
    if(!within())break;
    if(host.db.prepare('SELECT 1 FROM storage_legacy_imports WHERE kind=? AND subject_id=? AND generation=? AND verified_at IS NOT NULL').get(resource.kind,resource.id,resource.generation))continue;
    if(!attempt(`${resource.kind}:${resource.id}`))break;
    try{await backgroundTransfer(()=>host.importResource(resource.kind as 'reader'|'voice',String(resource.id),String(resource.user_id)));result.legacyImported++;host.catalog.resolveIssue('legacy-resource',`${resource.kind}:${resource.id}`);}
    catch(e){blocked('legacy-resource',`${resource.kind}:${resource.id}`,String(resource.user_id),e);}
  }
   }},
   {name:'legacy-purge',run:async()=>{
  // Existing generations are independent of the conversation's current state.
  for(const row of (options.conservative||host.catalog.local24h)?[]:legacyIsolationDue(host.db).sort((a,b)=>(a.retry_priority??1)-(b.retry_priority??1)||Number(fs.existsSync(b.isolated_path!))-Number(fs.existsSync(a.isolated_path!))).slice(0,max)){
    if(!attempt(`${row.kind}:${row.subject_id}:${row.generation}`))break;let lock:string|undefined;
    try{
      if(!host.db.prepare(`SELECT 1 FROM storage_backup_legacy_refs r JOIN storage_backup_points b ON b.id=r.point_id
        WHERE r.remote_drive=? AND r.remote_path=? AND r.archive_sha256=? AND b.state='verified'`).get(row.remote_drive,row.remote_path,row.archive_sha256))await verifyPortableLegacy(host,row);
      lock=acquireColdStorageLock(host.legacyRoots,row.kind==='conversation'?row.subject_id:`${row.kind}-${row.subject_id}`);
      // Previously verified, content-addressed immutable packages need only
      // a metadata presence check; do not download successful old packages again.
      if(!path.posix.basename(row.remote_path).includes(row.archive_sha256))throw new Error('storage_legacy_remote_not_content_addressed');
      await host.reader.assertPresent(row.remote_path,row.archive_bytes);
      requireAvailable();
      for(const member of host.db.prepare('SELECT DISTINCT item_id FROM storage_legacy_members WHERE kind=? AND subject_id=? AND generation=? AND user_id=?').all(row.kind,row.subject_id,row.generation,row.user_id)){
       if(host.catalog.activeLeases(row.user_id,String(member.item_id),reconcileStorageProcess).length)throw new Error('storage_active_object_lease');
      }
      const roots=host.legacyRoots as typeof host.legacyRoots&{readerIsolationRoot:string};
      const root=row.kind==='conversation'?roots.isolationRoot:row.kind==='voice'?roots.voiceIsolationRoot:roots.readerIsolationRoot;
      result.releasedBytes+=purgeLegacyGeneration(host.db,row,{isolationRoot:root,remoteVerified:true}).releasedBytes;host.catalog.resolveIssue('legacy-purge',`${row.kind}:${row.subject_id}:${row.generation}`);
    }catch(e){blocked('legacy-purge',`${row.kind}:${row.subject_id}:${row.generation}`,row.user_id,e);}
    finally{if(lock)removeColdStorageLock(lock);}
  }
   }},
   {name:'archive',run:async()=>{
  // The early queue owns retries for first uploads. A missed cloud receipt
  // must not trigger a second transfer in the ordinary archive phase.
  // If this pass already ran a batch, leave untouched early work for the
  // next batch too. Archiving it one by one republishes a catalogue per
  // file. Single-slot archive turns and legacy recovery still make progress.
  const separate=host.catalog.immediate&&!options.conservative?`
    AND NOT EXISTS(SELECT 1 FROM storage_file_work w WHERE w.kind='item' AND w.subject_id=i.id
      AND w.user_id=i.user_id AND (w.next_attempt_at>0 OR ${result.early?1:0})
      AND COALESCE(w.error,'')!='storage_early_original_not_local')
    AND NOT EXISTS(SELECT 1 FROM storage_final_queue q JOIN storage_versions v ON v.id=q.subject_id
      WHERE q.kind='file' AND q.subject_id=i.current_version AND q.user_id=i.user_id AND q.state='pending'
        AND v.early_uploaded_at IS NOT NULL)`:'';
  const due=host.db.prepare(`SELECT * FROM storage_items i WHERE kind!='native-history' AND scope!='backup-material'
    ${separate}
    AND MAX(last_used_at+retention_days*86400000,next_attempt_at,usage_not_before)<=?
    AND NOT EXISTS(SELECT 1 FROM storage_versions v WHERE v.id=i.current_version AND v.user_id=i.user_id AND v.state='cold')
    ORDER BY MAX(last_used_at+retention_days*86400000,next_attempt_at,usage_not_before),last_used_at,id LIMIT ?`).all(host.catalog.now(),max) as StorageItem[];
  for(const item of due){
    if(!attempt(item.id))break;let nativeUnlock:(()=>void)|undefined;
    try{
      const source=host.source(item);
      if(item.kind==='unmapped' && JSON.parse(item.locator_json).root==='native'){
       const home=storageRoot(host.catalog,host.roots,item.user_id,'native');
       nativeUnlock=acquireCodexLifecycleLock(home);assertNoUnmanagedCodexRuntime(home,[source]);
      }
      if(!fs.existsSync(source)){
        if(item.current_version && host.catalog.version(item.user_id,item.current_version).verified_at){host.db.prepare('UPDATE storage_items SET next_attempt_at=? WHERE id=?').run(Date.now()+STORAGE_DAY,item.id);continue;}
        if(reconcileColdVoice(host,item))continue;
        // A registered original may already be inside its own verified legacy
        // package. Convert that package under this pass's existing one-object
        // cap, then require the importer to establish the exact locator/hash.
        const legacy=host.db.prepare(`SELECT DISTINCT c.id FROM storage_item_links l JOIN files f ON l.kind='file' AND f.id=l.subject_id
          JOIN conversations c ON c.id=f.conversation_id JOIN conversation_storage s ON s.conversation_id=c.id
          WHERE l.item_id=? AND l.user_id=? AND c.user_id=? AND c.deleted_at IS NULL AND c.deletion_state='active'
            AND s.verified_at IS NOT NULL AND s.manifest_json IS NOT NULL`).get(item.id,item.user_id,item.user_id);
        if(legacy){
          await backgroundTransfer(()=>host.importConversation(String(legacy.id)));result.legacyImported++;
          const mapped=host.catalog.item(item.user_id,item.id);
          if(mapped.current_version && host.catalog.version(item.user_id,mapped.current_version).verified_at){
            host.db.prepare('UPDATE storage_items SET blocked_reason=NULL,failures=0,next_attempt_at=? WHERE id=?').run(Date.now()+STORAGE_DAY,item.id);
            host.catalog.resolveIssue('archive',item.id);continue;
          }
        }
        throw new Error('storage_original_missing_archive_mapping_required');
      }
      if(JSON.parse(item.locator_json).root.startsWith('agy:'))await backgroundTransfer(()=>host.agy.archiveLog(item));else await backgroundTransfer(()=>host.files.archive(item.user_id,item.id));result.filesIsolated++;
      for(const link of host.db.prepare("SELECT subject_id FROM storage_item_links WHERE item_id=? AND kind='checkpoint'").all(item.id))host.catalog.reference(item.user_id,host.catalog.item(item.user_id,item.id).current_version!,'checkpoint',String(link.subject_id));
      host.writeIndex(item.user_id,JSON.parse(item.locator_json).root);
      const batch=item.kind==='events'?host.db.prepare('SELECT id FROM storage_event_batches WHERE item_id=? AND deleted_at IS NULL').get(item.id):null;
      await finish(batch?'events':'file',item.user_id,batch?String(batch.id):host.catalog.item(item.user_id,item.id).current_version!);
      host.db.prepare('UPDATE storage_items SET blocked_reason=NULL,failures=0,next_attempt_at=? WHERE id=?').run(Date.now()+STORAGE_DAY,item.id);host.catalog.resolveIssue('archive',item.id);
    }catch(e){host.catalog.block(item.user_id,item.id,e instanceof Error?e.message:'storage_archive_failed');blocked('archive',item.id,item.user_id,e);}
    finally{nativeUnlock?.();}
  }
   }},
   {name:'native',run:async()=>{
  const pending:Array<{user:string;executor:string;threadId:string;conversations:Set<string>;orphan:boolean;inventory:ReturnType<typeof readLineageInventory>;lastAttempt:number;retryDue:boolean}>=[];
  // The lineage graph is an integrity boundary: always rebuild it before
  // an actual native action. Rotate the oldest account with due work or a
  // daily review, rather than opening every native home at every tick.
  const now=host.catalog.now();
  const accounts=options.conservative?[]:host.db.prepare(`SELECT u.id,s.value_json FROM users u
    LEFT JOIN storage_scan_state s ON s.name='native-inventory:'||u.id
    WHERE s.updated_at IS NULL OR s.updated_at<=? OR json_extract(s.value_json,'$.more')=1
    OR (s.updated_at<=? AND EXISTS(SELECT 1 FROM storage_items i WHERE i.user_id=u.id
      AND i.kind='native-history' AND i.scope='native-rollout'
      AND MAX(last_used_at+retention_days*86400000,next_attempt_at,usage_not_before)<=?
      AND NOT EXISTS(SELECT 1 FROM storage_versions v WHERE v.id=i.current_version AND v.state='cold')))
    ORDER BY COALESCE(s.updated_at,0),u.id LIMIT 1`).all(now-STORAGE_DAY,now-5*60_000,now);
  const mark=(user:string,more:boolean,after?:string)=>host.db.prepare(`INSERT INTO storage_scan_state VALUES(?,?,?)
    ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`)
    .run('native-inventory:'+user,JSON.stringify({more,after}),host.catalog.now());
  for(const account of accounts){
    if(!within())break;
    const user=String(account.id),executor=user===host.roots.hostUserId?'local-host':'tenant-local';
    let after:string|undefined=account.value_json?JSON.parse(String(account.value_json)).after:undefined;
    try{
      const home=storageRoot(host.catalog,host.roots,user,'native');if(!fs.existsSync(home)){mark(user,false);continue;}
      const inventory=readLineageInventory(home,available),ownership=nativeOwnership(host.db,user,executor,inventory);
      const sorted=inventory.rollouts.filter(r=>!after||r.relativePath>after)
        .sort((a,b)=>a.relativePath<b.relativePath?-1:a.relativePath>b.relativePath?1:0);
      for(let index=0;index<sorted.length;index+=32){
        if(!within()){mark(user,true,after);return;}
        const page=sorted.slice(index,index+32);
        enrollNativeRollouts(host.catalog,user,{...inventory,rollouts:page},ownership);
        after=page.at(-1)!.relativePath;
        if(index%256===224)mark(user,true,after);
      }
      const mapped=new Set(inventory.rollouts.map(r=>r.id));
      const due=new Set(host.db.prepare(`SELECT source_key FROM storage_items i
        WHERE user_id=? AND kind='native-history' AND scope='native-rollout'
        AND MAX(last_used_at+retention_days*86400000,next_attempt_at,usage_not_before)<=?
        AND NOT EXISTS(SELECT 1 FROM storage_versions v WHERE v.id=i.current_version AND v.state='cold')`)
        .all(user,now).map(r=>String(r.source_key)));
      const ready=new Set(inventory.rollouts.filter(r=>due.has(r.relativePath)).map(r=>r.id));
      for(const entry of inventory.unclassified){
       if(!within()){mark(user,true,after);return;}
       // Account ownership is known even when a damaged session header cannot
       // establish a thread. Preserve its bytes under a finite recovery window
       // and an explicit path-restore entry; never invent a parent/thread ID.
       const item=host.catalog.enroll({userId:user,scope:'native-unclassified',sourceKey:entry.relativePath,kind:'unmapped',
        locator:{root:'native',path:entry.relativePath},name:path.basename(entry.relativePath),recoveryDependency:true});
       host.catalog.link(user,item.id,'native-unclassified',entry.relativePath);
       blocked('native-unclassified',`${user}:${entry.relativePath}`,user,new Error(`${entry.reason};preserved_as:${item.id}`));
      }
      const candidates=[...ownership.references].map(([threadId,conversations])=>({threadId,conversations,orphan:false}));
      for(const threadId of ownership.orphanRoots)candidates.push({threadId,conversations:new Set([`orphan:${user}:${threadId}`]),orphan:true});
      for(const {threadId,conversations,orphan} of candidates){
        if(!within()){mark(user,true,after);return;}
        if(mapped.has(threadId)&&!ready.has(threadId))continue;
        if(host.db.prepare(`SELECT 1 FROM storage_native_units WHERE user_id=? AND state IN ('isolated','cold','evicting')
          AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.lineage.threads') t WHERE json_extract(t.value,'$.id')=?)`).get(user,threadId))continue;
        const prior=host.db.prepare('SELECT updated_at FROM storage_scan_state WHERE name=?').get(`native-attempt:${user}:${threadId}`);
        const lastAttempt=Number(prior?.updated_at??0),cid=conversations.size===1?[...conversations][0]:null;
        const issue=cid?host.db.prepare("SELECT last_seen_at FROM storage_issues WHERE scope='native-archive' AND source_key=? AND resolved_at IS NULL")
          .get(`${cid}:${threadId}`):undefined;
        if(!mapped.has(threadId)&&lastAttempt>now-STORAGE_DAY)continue;
        pending.push({user,executor,threadId,conversations,orphan,inventory,lastAttempt,
          retryDue:Boolean(issue && Math.max(Number(issue.last_seen_at),lastAttempt)<Date.now()-STORAGE_DAY)});
      }
      mark(user,pending.length>max-result.operationsAttempted);
    }catch(e){
      if(isSqliteBusy(e))throw e;
      if(e instanceof Error && e.message==='storage_native_inventory_yield'){mark(user,true,after);return;}
      mark(user,false);blocked('native-index',user,user,e);
    }
  }
  // A recently used or failing first thread must not monopolise every pass,
  // including threads belonging to other accounts. This is scan progress,
  // never a change to an object's real last-used time or retention deadline.
  // Give an overdue failure one turn ahead of untouched backlog. The actual
  // attempt timestamp removes that priority even if this process is interrupted.
  for(const {user,executor,threadId,conversations,orphan,inventory} of pending.sort((a,b)=>Number(b.retryDue)-Number(a.retryDue)||a.lastAttempt-b.lastAttempt)){
    if(!attempt(threadId))break;
    host.db.prepare("INSERT INTO storage_scan_state VALUES(?,'{}',?) ON CONFLICT(name) DO UPDATE SET updated_at=excluded.updated_at")
      .run(`native-attempt:${user}:${threadId}`,Date.now());
    if(conversations.size!==1){blocked('native-owner',threadId,user,new Error('storage_native_multiple_conversation_owners'));continue;}
    const cid=[...conversations][0];
    try{const id=await backgroundTransfer(()=>host.native.archive(cid,process.env.STORAGE_ENGINE_VERSION||'unknown',threadId,orphan?{userId:user,executor}:undefined,inventory));
      if(id){result.nativeUnits++;host.writeIndex(user,'native');await finish('native',user,id);}host.catalog.resolveIssue('native-archive',`${cid}:${threadId}`);}
    catch(e){
      if(e instanceof Error && e.message==='legacy_native_import_required' && available()){
        try{
          await backgroundTransfer(()=>host.importConversation(cid));result.legacyImported++;
          host.catalog.resolveIssue('legacy-import',cid);
          // Only the prerequisite was handled. Native consistency is checked
          // again by a later ordinary pass; do not claim a native unit here.
        }catch(error){blocked('legacy-import',cid,user,error);}
      }else blocked('native-archive',`${cid}:${threadId}`,user,e);
    }
  }
   }},
   {name:'agy-native',run:async()=>{
    if(!options.conservative)for(const candidate of host.agy.candidates()){
      if(!attempt(`${candidate.account}:${candidate.nativeId}`))break;
      try{const id=await backgroundTransfer(()=>host.agy.archive(candidate.account,candidate.nativeId));
        if(id){result.nativeUnits++;await finish('native',host.roots.hostUserId,id);}host.catalog.resolveIssue('agy-archive',`${candidate.account}:${candidate.nativeId}`);}
      catch(e){blocked('agy-archive',`${candidate.account}:${candidate.nativeId}`,host.roots.hostUserId,e);}
    }
   }},
   {name:'native-purge',run:async()=>{
  for(const raw of (options.conservative||host.catalog.local24h)?[]:host.db.prepare(`SELECT * FROM storage_native_units n WHERE state IN ('isolated','evicting') AND isolated_at<=?
    ORDER BY COALESCE((SELECT last_seen_at FROM storage_issues WHERE scope='native-purge' AND source_key=n.id AND resolved_at IS NULL),0),isolated_at LIMIT ?`).all(Date.now()-host.policy.graceMs,max)){
    if(!attempt(String(raw.id)))break;
    try{
      if(JSON.parse(String(raw.manifest_json)).format==='pp-agy-native-unit-v1'){result.releasedBytes+=await host.agy.purge(String(raw.id),requireAvailable);host.catalog.resolveIssue('native-purge',String(raw.id));continue;}
      await verifyPortableNative(host,String(raw.id),String(raw.user_id),String(raw.manifest_sha256));
      const m=JSON.parse(String(raw.manifest_json));for(const part of [...m.parts,...m.rollouts])await verifyVersionPresent(host,String(raw.user_id),part.versionId);
      requireAvailable();host.native.purgeHistory(raw as unknown as Parameters<typeof host.native.purgeHistory>[0]);host.catalog.resolveIssue('native-purge',String(raw.id));
    }catch(e){blocked('native-purge',String(raw.id),String(raw.user_id),e);}
  }
   }},
   {name:'replica-purge',run:async()=>{
  for(const replica of (options.conservative||host.catalog.local24h)?[]:host.db.prepare(`SELECT * FROM storage_replicas r WHERE state IN ('planned','present','releasing','blocked') AND released_at IS NULL AND isolated_at<=?
    ORDER BY CASE WHEN EXISTS(SELECT 1 FROM storage_issues WHERE scope='replica-purge' AND source_key=r.id AND resolved_at IS NULL AND last_seen_at<?) THEN 0 ELSE 1 END,
      COALESCE((SELECT last_seen_at FROM storage_issues WHERE scope='replica-purge' AND source_key=r.id AND resolved_at IS NULL),0),isolated_at LIMIT ?`).all(Date.now()-host.policy.graceMs,Date.now()-STORAGE_DAY,max) as StorageReplica[]){
    if(!attempt(replica.id))break;
    try{await verifyVersionPresent(host,replica.user_id,replica.version_id);const version=host.catalog.version(replica.user_id,replica.version_id),item=host.catalog.item(replica.user_id,version.item_id);
      requireAvailable();
      if(JSON.parse(item.locator_json).root.startsWith('agy:'))result.releasedBytes+=await host.agy.purgeReplica(replica,requireAvailable);
      else result.releasedBytes+=(item.kind==='native-history'?host.native.files:host.files).purge(replica);host.catalog.resolveIssue('replica-purge',replica.id);
    }catch(e){blocked('replica-purge',replica.id,replica.user_id,e);}
  }
   }},
   {name:'events',run:async()=>{
  for(const job of options.conservative?[]:eventArchiveCandidates(host.catalog,max)){
    if(!attempt(String(job.id)))break;
    host.db.prepare("INSERT INTO storage_scan_state VALUES(?,'{}',?) ON CONFLICT(name) DO UPDATE SET updated_at=excluded.updated_at")
      .run(`events-attempt:${job.id}`,Date.now());
    try{const batch=prepareEventBatch(host.catalog,String(job.id),storageRoot(host.catalog,host.roots,String(job.user_id),'events'));
      if(batch){
        const pruned=await backgroundTransfer(()=>archiveEventBatch(host.files,batch,{verifyExisting:(user,id)=>verifyVersionPresent(host,user,id),beforePrune:requireAvailable}));
        await finish('events',batch.user_id,batch.id);
        result.eventRowsArchived+=pruned || (host.catalog.immediate?batch.event_count:0);
      }
      host.catalog.resolveIssue('events',String(job.id));
    }catch(e){blocked('events',String(job.id),String(job.user_id),e);}
  }
   }},
   {name:'local-gc',run:async()=>{
  if(!options.conservative && within()){
   result.releasedBytes+=collectNativeRebuildable(host,max-result.operationsAttempted,attempt).releasedBytes;
  }
   }},
   {name:'cache',run:async()=>{
  if(!options.conservative && within()){
   const cache=await enforceWarmCacheBudget(host,max-result.operationsAttempted,attempt);host.catalog.audit('__shared__',null,null,'warm_cache_budget',0,cache);
   for(const issue of cache.blocked){result.blockedCount++;if(result.blocked.length<256)result.blocked.push({scope:'cache',id:issue.itemId,reason:issue.reason});}
  }
   }},
   {name:'cloud-gc',run:async()=>{
  if(!options.conservative && within()){
   reconcileEventReferences(host.catalog);
   const gc=await collectStorageCloud(host.catalog,host.reader,max-result.operationsAttempted,attempt);
   host.catalog.audit('__shared__',null,null,'cloud_retention_pass',gc.cipherBytesRemoved,gc);
  }
   }},
  ];
  // Resume after the phase that consumed the last operation. A backlog of
  // old imports cannot indefinitely starve eligible isolation reclamation.
  const cursor=host.db.prepare("SELECT value_json FROM storage_scan_state WHERE name='maintenance-phase'").get();
  const after=cursor?JSON.parse(String(cursor.value_json)).next:undefined;
  const begin=options.conservative?0:Math.max(0,phases.findIndex(p=>p.name===after));
  for(let offset=0;offset<phases.length&&within();offset++){
   const index=(begin+offset)%phases.length,phase=phases[index],prior=result.operationsAttempted;
   activePhase=phase.name;nextPhase=phases[(index+1)%phases.length].name;subject=null;checkpoint('running');
   let failed=false;
   if(!['final-verification','rewarm-preparation','early-upload'].includes(phase.name)&&!inventoried){
    ensureInventory();if(!within())break;
    activePhase=phase.name;checkpoint('running');
   }
   try{await phase.run();host.catalog.resolveIssue('maintenance-phase',phase.name);}
   catch(error){
    // Preserve infrastructure failures as failures. A diagnosable phase-local
    // fault consumes at most the remaining operation and advances the cursor,
    // so it cannot permanently monopolise the maintenance entry.
    if(isSqliteBusy(error))throw error;
    blocked('maintenance-phase',phase.name,null,error);failed=true;
    if(result.operationsAttempted===prior)result.operationsAttempted++;
   }
   if(failed || result.operationsAttempted>prior)host.db.prepare("INSERT INTO storage_scan_state VALUES('maintenance-phase',?,?) ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at")
    .run(JSON.stringify({next:phases[(index+1)%phases.length].name}),Date.now());
  }
  // Reuse any capacity left after ordinary phases for due copies. The
  // discovery snapshot was already taken under this pass's lock.
  if(reservedRelease && finalAttempted){
    activePhase='final-verification';nextPhase=undefined;
    while(finalAttempted && within())await finalLane('release');
  }
  completed=true;return result;
 }catch(error){
  if(isSqliteBusy(error)){defer(activePhase);return result;}
  result.outcome='failed';result.failurePhase=activePhase;
  // Do not replace the original error with a failed final audit.
  throw error;
 }finally{
  try{
   result.finishedAt=Date.now();result.outcome??=completed?'completed':'failed';
   try{await metadata('receipt',()=>host.catalog.audit('__shared__',null,null,result.outcome==='completed'?'maintenance_pass':`maintenance_${result.outcome}`,result.releasedBytes,{...result,blocked:result.blocked.slice(0,16)}));}
   catch(error){
    result.auditPending=true;
    console.error(JSON.stringify({event:'storage_maintenance_receipt_failed',phase:activePhase,code:isSqliteBusy(error)?'SQLITE_BUSY':'OPERATION_FAILED',startedAt:started}));
    if(result.outcome==='completed'){
     if(isSqliteBusy(error))defer('receipt');
     else{result.outcome='failed';throw error;}
    }
   }finally{
    // SQLite may be unavailable. Persist the honest outcome independently,
    // including completed side effects, before releasing the process lock.
    const file=path.join(host.roots.lifecycleRoot!,'last-maintenance.json'),tmp=file+'.'+crypto.randomUUID()+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,file);
    checkpoint(result.outcome==='completed'?'finished':result.outcome!);
   }
  }finally{release();}
 }
}
