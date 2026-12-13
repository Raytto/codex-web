import {migrateObservationWindows} from './storage-protection-policy.js';
import {runFinalVerification} from './storage-final-queue.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {reconcileStorageProcess,type StorageHost} from './storage-host.js';
import type {StorageChunk,StorageItem,StorageReplica} from './storage-catalog.js';
import {acquireColdStorageLock,removeColdStorageLock} from './conversation-cold-storage.js';
import {readLineageInventory} from './conversation-lineage.js';
import {nativeOwnership,enrollNativeRollouts} from './storage-native-ownership.js';
import {importLegacyIsolation,legacyIsolationDue,purgeLegacyGeneration} from './storage-legacy-isolation.js';
import {eventArchiveCandidates,prepareEventBatch,archiveEventBatch,reconcileEventReferences} from './storage-events.js';
import {storageRoot} from './storage-inventory.js';
import {STORAGE_DAY} from './storage-lifecycle-policy.js';
import {collectStorageCloud} from './storage-cloud-gc.js';
import {verifyPortableVersion,verifyPortableLegacy,verifyPortableNative,resetPortableRecoveryProof} from './storage-recovery-proof.js';
import {enforceWarmCacheBudget} from './storage-cache.js';
import {collectNativeRebuildable} from './storage-local-gc.js';
import {acquireCodexLifecycleLock,assertNoUnmanagedCodexRuntime} from './codex-lifecycle-lock.js';
import {isSqliteBusy,retrySqliteBusy,shortSqliteAttempt} from './sqlite-contention.js';

export type MaintenanceReceipt={startedAt:number;finishedAt:number;inventory:unknown;legacyImported:number;filesIsolated:number;nativeUnits:number;blockedCount:number;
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
  for(const chunk of chunks){if(chunk.user_id!==userId)throw new Error('storage_remote_owner');await host.reader.assertPresent(chunk.remote_path,chunk.ciphertext_bytes,chunk.remote_file_id);}
}
/** Incremental maintenance. Every pass has bounded work; all
 * intentions and errors survive in the catalogue, including unknown owners. */
export async function runStorageMaintenance(host:StorageHost,options:{inventory?:boolean;maxItems?:number;budgetMs?:number;conservative?:boolean}={}):Promise<MaintenanceReceipt>{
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
 const available=()=>{
  if(host.db.prepare("SELECT 1 FROM jobs WHERE status='running' LIMIT 1").get()
    ||host.db.prepare("SELECT 1 FROM storage_restores WHERE state IN ('queued','restoring') AND updated_at>? LIMIT 1").get(Date.now()-150_000)){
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
  if(!within()){completed=true;return result;}
  if(host.catalog.local24h && !options.conservative)
    await metadata('observation_migration',()=>migrateObservationWindows(host.catalog));
  const finalLane=async(lane:'release'|'prepare')=>{
    if(!host.catalog.local24h || options.conservative)return;
    const foreground=()=>{
      if(host.db.prepare("SELECT 1 FROM jobs WHERE status='running' LIMIT 1").get()
        ||host.db.prepare("SELECT 1 FROM storage_restores WHERE state IN ('queued','restoring') AND updated_at>? LIMIT 1").get(Date.now()-150_000)){
        result.yieldedToUser=true;throw new Error('storage_yield_to_user');
      }
    };
    const final=await runFinalVerification(host,attempt,foreground,lane);
    result.releasedBytes+=final.releasedBytes;
    if(final.error){result.blockedCount++;result.blocked.push({scope:'final-verification',id:subject??'',reason:final.error});}
  };
  let inventoried=false;
  const ensureInventory=async()=>{
   if(inventoried)return;
  const scan=await metadata('inventory_state',()=>host.db.prepare("SELECT updated_at FROM storage_scan_state WHERE name='inventory'").get());
  if(options.inventory || !scan || Number(scan.updated_at)<Date.now()-STORAGE_DAY){
   result.inventory=host.inventory(true);
   await metadata('inventory_complete',()=>host.db.prepare("INSERT INTO storage_scan_state VALUES('inventory',?,?) ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").run(JSON.stringify(result.inventory),Date.now()));
  }else result.inventory=host.inventory(false);
  const legacy=importLegacyIsolation(host.db);for(const issue of legacy.issues)blocked('legacy-isolation',`${issue.kind}:${issue.id}`,null,new Error(issue.reason));
   inventoried=true;
  };
  const phases=[
   {name:'final-verification',run:()=>finalLane('release')},
   {name:'rewarm-preparation',run:()=>finalLane('prepare')},
   {name:'legacy-import',run:async()=>{
  for(const old of host.db.prepare(`SELECT s.conversation_id,s.generation,c.user_id FROM (
    SELECT conversation_id,generation,verified_at,manifest_json FROM conversation_storage
    UNION ALL SELECT g.subject_id,g.generation,g.verified_at,g.manifest_json FROM storage_legacy_generations g
      WHERE g.kind='conversation' AND NOT EXISTS(SELECT 1 FROM conversation_storage current
        WHERE current.conversation_id=g.subject_id AND current.generation=g.generation AND current.verified_at IS NOT NULL)
      AND EXISTS(SELECT 1 FROM conversations owner WHERE owner.id=g.subject_id AND owner.user_id=g.user_id)
    ) s JOIN conversations c ON c.id=s.conversation_id
    WHERE c.deleted_at IS NULL AND s.verified_at IS NOT NULL AND s.manifest_json IS NOT NULL AND NOT EXISTS(SELECT 1 FROM storage_legacy_imports i
    WHERE i.kind='conversation' AND i.subject_id=s.conversation_id AND i.generation=s.generation AND i.verified_at IS NOT NULL)
    ORDER BY CASE WHEN EXISTS(SELECT 1 FROM storage_issues WHERE scope='legacy-import' AND source_key=s.conversation_id
      AND resolved_at IS NULL AND last_seen_at<?) THEN 0 ELSE 1 END,
      COALESCE((SELECT last_seen_at FROM storage_issues WHERE scope='legacy-import' AND source_key=s.conversation_id AND resolved_at IS NULL),0),s.verified_at LIMIT ?`).all(Date.now()-STORAGE_DAY,max)){
    if(!within())break;
    if(!attempt(String(old.conversation_id)))break;
    try{await host.importConversation(String(old.conversation_id),Number(old.generation));result.legacyImported++;host.catalog.resolveIssue('legacy-import',String(old.conversation_id));}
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
    try{await host.importResource(resource.kind as 'reader'|'voice',String(resource.id),String(resource.user_id));result.legacyImported++;host.catalog.resolveIssue('legacy-resource',`${resource.kind}:${resource.id}`);}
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
  const due=host.db.prepare(`SELECT * FROM storage_items WHERE kind!='native-history' AND scope!='backup-material'
    AND last_used_at+retention_days*86400000<=? AND next_attempt_at<=? AND usage_not_before<=? ORDER BY last_used_at,id LIMIT ?`).all(Date.now(),Date.now(),Date.now(),max) as StorageItem[];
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
        // A registered original may already be inside its own verified legacy
        // package. Convert that package under this pass's existing one-object
        // cap, then require the importer to establish the exact locator/hash.
        const legacy=host.db.prepare(`SELECT DISTINCT c.id FROM storage_item_links l JOIN files f ON l.kind='file' AND f.id=l.subject_id
          JOIN conversations c ON c.id=f.conversation_id JOIN conversation_storage s ON s.conversation_id=c.id
          WHERE l.item_id=? AND l.user_id=? AND c.user_id=? AND c.deleted_at IS NULL AND c.deletion_state='active'
            AND s.verified_at IS NOT NULL AND s.manifest_json IS NOT NULL`).get(item.id,item.user_id,item.user_id);
        if(legacy){
          await host.importConversation(String(legacy.id));result.legacyImported++;
          const mapped=host.catalog.item(item.user_id,item.id);
          if(mapped.current_version && host.catalog.version(item.user_id,mapped.current_version).verified_at){
            host.db.prepare('UPDATE storage_items SET blocked_reason=NULL,failures=0,next_attempt_at=? WHERE id=?').run(Date.now()+STORAGE_DAY,item.id);
            host.catalog.resolveIssue('archive',item.id);continue;
          }
        }
        throw new Error('storage_original_missing_archive_mapping_required');
      }
      if(JSON.parse(item.locator_json).root.startsWith('agy:'))await host.agy.archiveLog(item);else await host.files.archive(item.user_id,item.id);result.filesIsolated++;
      for(const link of host.db.prepare("SELECT subject_id FROM storage_item_links WHERE item_id=? AND kind='checkpoint'").all(item.id))host.catalog.reference(item.user_id,host.catalog.item(item.user_id,item.id).current_version!,'checkpoint',String(link.subject_id));
      host.writeIndex(item.user_id,JSON.parse(item.locator_json).root);
      host.db.prepare('UPDATE storage_items SET blocked_reason=NULL,failures=0,next_attempt_at=? WHERE id=?').run(Date.now()+STORAGE_DAY,item.id);host.catalog.resolveIssue('archive',item.id);
    }catch(e){host.catalog.block(item.user_id,item.id,e instanceof Error?e.message:'storage_archive_failed');blocked('archive',item.id,item.user_id,e);}
    finally{nativeUnlock?.();}
  }
   }},
   {name:'native',run:async()=>{
  const pending:Array<{user:string;executor:string;threadId:string;conversations:Set<string>;orphan:boolean;inventory:ReturnType<typeof readLineageInventory>;lastAttempt:number;retryDue:boolean}>=[];
  for(const account of options.conservative?[]:host.db.prepare('SELECT id FROM users ORDER BY id').all()){
    if(!within())break;
    const user=String(account.id),executor=user===host.roots.hostUserId?'local-host':'tenant-local';
    try{
      const home=storageRoot(host.catalog,host.roots,user,'native');if(!fs.existsSync(home))continue;
      const inventory=readLineageInventory(home),ownership=nativeOwnership(host.db,user,executor,inventory);
      enrollNativeRollouts(host.catalog,user,inventory,ownership);
      for(const entry of inventory.unclassified){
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
        if(host.db.prepare(`SELECT 1 FROM storage_native_units WHERE user_id=? AND state IN ('isolated','cold','evicting')
          AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.lineage.threads') t WHERE json_extract(t.value,'$.id')=?)`).get(user,threadId))continue;
        const prior=host.db.prepare('SELECT updated_at FROM storage_scan_state WHERE name=?').get(`native-attempt:${user}:${threadId}`);
        const lastAttempt=Number(prior?.updated_at??0),cid=conversations.size===1?[...conversations][0]:null;
        const issue=cid?host.db.prepare("SELECT last_seen_at FROM storage_issues WHERE scope='native-archive' AND source_key=? AND resolved_at IS NULL")
          .get(`${cid}:${threadId}`):undefined;
        pending.push({user,executor,threadId,conversations,orphan,inventory,lastAttempt,
          retryDue:Boolean(issue && Math.max(Number(issue.last_seen_at),lastAttempt)<Date.now()-STORAGE_DAY)});
      }
    }catch(e){blocked('native-index',user,user,e);}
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
    try{const id=await host.native.archive(cid,process.env.STORAGE_ENGINE_VERSION||'unknown',threadId,orphan?{userId:user,executor}:undefined,inventory);
      if(id){result.nativeUnits++;host.writeIndex(user,'native');}host.catalog.resolveIssue('native-archive',`${cid}:${threadId}`);}
    catch(e){
      if(e instanceof Error && e.message==='legacy_native_import_required' && available()){
        try{
          await host.importConversation(cid);result.legacyImported++;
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
      try{if(await host.agy.archive(candidate.account,candidate.nativeId))result.nativeUnits++;host.catalog.resolveIssue('agy-archive',`${candidate.account}:${candidate.nativeId}`);}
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
      if(batch)result.eventRowsArchived+=await archiveEventBatch(host.files,batch,{verifyExisting:(user,id)=>verifyVersionPresent(host,user,id),beforePrune:requireAvailable});host.catalog.resolveIssue('events',String(job.id));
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
   if(!['final-verification','rewarm-preparation'].includes(phase.name)&&!inventoried){
    activePhase='inventory';checkpoint('running');await ensureInventory();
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
