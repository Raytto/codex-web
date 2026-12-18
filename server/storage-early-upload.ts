import fs from 'node:fs';
import {reconcileColdVoice} from './storage-legacy-voice.js';
import type {StorageHost} from './storage-host.js';
import type {StorageCatalog,StorageItem,StorageVersion} from './storage-catalog.js';
import {enrollRegisteredFiles,enrollVoiceFiles,fileStorageLocator,storageRoot,newTreeCursor,walkStorageTree,type InventoryTree,type TreeCursor} from './storage-inventory.js';
import {persistentStorageFile,STORAGE_DAY} from './storage-lifecycle-policy.js';
import {fileFingerprint} from './storage-chunks.js';
import {isSqliteBusy} from './sqlite-contention.js';
import {releaseItemIdle,storageJobsActive} from './storage-release-scope.js';
import {withStorageTransfer} from './storage-transfer-control.js';

type Work={kind:'item'|'file'|'reader'|'voice';subject_id:string;user_id:string;revision:number;queued_at:number;failures:number;priority:number;error:string|null};
type Callbacks={
  available:()=>boolean; attempt:(id:string)=>boolean; foreground:()=>void;
  blocked:(scope:string,id:string,owner:string,error:unknown)=>void;
  release:(user:string,version:string)=>Promise<number>;
};
export type EarlyReceipt={registered:number;backfilled:number;pendingScan:boolean;committed:number;published:number;reused:number;legacyVoice:number;releasedBytes:number};
const scanKey='persistent-file-backfill-v1';
const page=256;
const status=(catalog:StorageCatalog,key:string)=>catalog.db.prepare('SELECT value_json FROM storage_scan_state WHERE name=?').get(key)?.value_json;
const save=(catalog:StorageCatalog,key:string,value:unknown)=>catalog.db.prepare(`INSERT INTO storage_scan_state VALUES(?,?,?)
  ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`).run(key,JSON.stringify(value),catalog.now());
const acknowledge=(catalog:StorageCatalog,w:Work)=>catalog.db.prepare(`DELETE FROM storage_file_work
  WHERE kind=? AND subject_id=? AND revision=? AND user_id=?`).run(w.kind,w.subject_id,w.revision,w.user_id);
// Repeated missing originals and unlinked records need a business event
// or a repair scan, not a cloud retry every fifteen minutes.
const missingEvidence=new Set(['storage_early_original_not_local','storage_early_file_owner','storage_early_voice_owner',
  'storage_early_conversation_owner','storage_early_reader_owner','storage_deliverable_owner','storage_reader_owner',
  'storage_conversation_owner','storage_persistent_registration_failed','storage_item_not_found']);
export function wakeMissingFile(catalog:StorageCatalog,item:StorageItem,observed=false):void {
  const work=catalog.db.prepare(`SELECT error,revision FROM storage_file_work
    WHERE kind='item' AND subject_id=? AND user_id=? AND next_attempt_at>?`).get(item.id,item.user_id,catalog.now());
  if(!work?.error || !missingEvidence.has(String(work.error)) || (observed && work.error!=='storage_early_original_not_local'))return;
  catalog.db.prepare(`UPDATE storage_file_work SET next_attempt_at=0,error=NULL,failures=0,revision=revision+1
    WHERE kind='item' AND subject_id=? AND user_id=? AND revision=? AND error=?`)
    .run(item.id,item.user_id,work.revision,work.error);
}
function defer(catalog:StorageCatalog,w:Work,error:unknown):void {
  if(isSqliteBusy(error))throw error;
  const reason=error instanceof Error?error.message:'storage_early_failed';
  const prolonged=missingEvidence.has(reason) && w.error===reason;
  const retry=catalog.now()+Math.min(prolonged?STORAGE_DAY:900_000,60_000*2**Math.min(w.failures,11));
  catalog.db.prepare(`UPDATE storage_file_work SET failures=failures+1,error=?,next_attempt_at=?
    WHERE kind=? AND subject_id=? AND revision=? AND user_id=?`)
    .run(reason,retry,w.kind,w.subject_id,w.revision,w.user_id);
}

/** May be called by an inventory page after observing a changed path. A scan
 * is never usage and never updates an existing retry or a successful receipt. */
export function queuePersistentFile(catalog:StorageCatalog,item:StorageItem,historical=false):boolean {
  if(!persistentStorageFile(item))return false;
  if(catalog.db.prepare("SELECT 1 FROM storage_file_work WHERE kind='item' AND subject_id=? AND user_id=?").get(item.id,item.user_id))return false;
  const priority=item.last_used_at+item.retention_days*STORAGE_DAY<=catalog.now()?0:historical?2:1;
  return Boolean(catalog.db.prepare(`INSERT OR IGNORE INTO storage_file_work(kind,subject_id,user_id,queued_at,priority)
    VALUES('item',?,?,?,?)`).run(item.id,item.user_id,catalog.now(),priority).changes);
}

/** One bounded, crash-safe catch-up over legacy metadata. The rowid fence
 * only bounds work: concurrent inserts/updates are covered by the outbox. */
export function backfillPersistentFiles(catalog:StorageCatalog,available:()=>boolean,pages=4):{added:number;pending:boolean} {
  const db=catalog.db,raw=status(catalog,scanKey);
  const scans=['storage_items','files','voice_transcriptions','reading_source_versions'] as const;
  const cursors:Record<string,number>=raw?JSON.parse(String(raw)):{};
  let added=0;
  const pending=()=>scans.some(name=>cursors[name]!==-1);
  for(let n=0;n<pages && pending() && available();n++){
    for(const table of scans){
      if(cursors[table]===-1||!available())continue;
      const after=cursors[table]??0;
      catalog.transaction(()=>{
        const window=db.prepare(`SELECT MAX(n) last,COUNT(*) total FROM (SELECT rowid n FROM ${table} WHERE rowid>? ORDER BY rowid LIMIT ?)`).get(after,page)!;
        const end=Number(window.last??after);
        if(table==='storage_items'){
          const rows=db.prepare(`SELECT i.* FROM storage_items i LEFT JOIN storage_versions v ON i.current_version=v.id
            WHERE i.rowid>? AND i.rowid<=? AND i.kind IN ('file','image','voice','reader','library') AND i.scope!='agy-log'
              AND (v.id IS NULL OR (v.state IN ('verified','local') AND v.restored_at IS NULL AND v.early_published_at IS NULL))`).all(after,end) as StorageItem[];
          for(const item of rows){
            try{if(queuePersistentFile(catalog,item,true))added++;}
            catch(e){if(!(e instanceof SyntaxError))throw e;catalog.issue('early-upload',item.id,item.user_id,'storage_locator_invalid');}
          }
        }else{
          const sql=table==='files'
            ?`SELECT 'file',f.id,c.user_id,?,2 FROM files f JOIN conversations c ON c.id=f.conversation_id
              WHERE f.rowid>? AND f.rowid<=? AND c.deleted_at IS NULL AND c.deletion_state='active'
              AND NOT EXISTS(SELECT 1 FROM storage_item_links l WHERE l.user_id=c.user_id AND l.kind='file' AND l.subject_id=f.id)`
            :table==='voice_transcriptions'
            ?`SELECT 'voice',v.id,v.user_id,?,2 FROM voice_transcriptions v WHERE v.rowid>? AND v.rowid<=? AND v.audio_relative_path IS NOT NULL
              AND NOT EXISTS(SELECT 1 FROM storage_item_links l WHERE l.user_id=v.user_id AND l.kind='voice' AND l.subject_id=v.id)`
            :`SELECT 'reader',id,user_id,?,2 FROM reading_source_versions WHERE rowid>? AND rowid<=? AND normalized_root IS NOT NULL AND status='ready'`;
          added+=Number(db.prepare(`INSERT OR IGNORE INTO storage_file_work(kind,subject_id,user_id,queued_at,priority) ${sql}`).run(catalog.now(),after,end).changes);
        }
        cursors[table]=Number(window.total)<page?-1:end;save(catalog,scanKey,cursors);
      },'storage_early_backfill_page');
    }
  }
  return {added,pending:pending()};
}

/** Reader ingestion publishes a complete tree by rename. Signal only on
 * status=ready, sharing the bounded directory cursor with reconciliation. */
function registerReader(host:StorageHost,w:Work,available:()=>boolean,take:()=>boolean):boolean {
  const {db,catalog}=host,key='persistent-reader:'+w.subject_id;
  const row=db.prepare("SELECT last_accessed_at,storage_state FROM reading_source_versions WHERE id=? AND user_id=? AND status='ready' AND normalized_root IS NOT NULL").get(w.subject_id,w.user_id);
  if(!row)return true;
  const input:InventoryTree={userId:w.user_id,root:'reader:'+w.subject_id,kind:'reader',
    knownUpperBound:Date.parse(String(row.last_accessed_at)),includeNavigation:true};
  if(row.storage_state==='local' && !fs.existsSync(storageRoot(catalog,host.roots,w.user_id,input.root)))
    throw Error('storage_reader_registration_missing');
  const raw=status(catalog,key),old=raw?JSON.parse(String(raw)):null;
  const cursor:TreeCursor=old?.revision===w.revision&&old.cursor?old.cursor:newTreeCursor(input);
  // The registration row already consumed the first admission.
  let left=63,first=true;
  walkStorageTree(catalog,host.roots,input,cursor,()=>{
    if(first){first=false;return true;}
    return left-->0 && available() && take();
  });
  if(cursor.stack.length || cursor.again){
    save(catalog,key,{revision:w.revision,cursor:cursor.stack.length?cursor:newTreeCursor(input)});return false;
  }
  db.prepare('DELETE FROM storage_scan_state WHERE name=?').run(key);return true;
}

export function drainStorageRegistrations(host:StorageHost,available:()=>boolean,blocked:Callbacks['blocked'],take:()=>boolean=()=>true):number {
  const {catalog,db}=host;
  let registered=0;
  for(const kind of ['file','voice','reader']){
    if(!available())break;
    const rows=db.prepare(`SELECT * FROM storage_file_work WHERE kind=? AND next_attempt_at<=?
      ORDER BY priority,next_attempt_at,queued_at LIMIT ?`).all(kind,catalog.now(),kind==='reader'?2:64) as Work[];
    for(const w of rows){
      if(!available()||!take())return registered;
      try{
        if(kind==='reader'){
          if(!registerReader(host,w,available,take))continue;
        }else{
          const owned=kind==='file'?db.prepare(`SELECT 1 FROM files f JOIN conversations c ON c.id=f.conversation_id
            WHERE f.id=? AND c.user_id=? AND c.deleted_at IS NULL AND c.deletion_state='active'`).get(w.subject_id,w.user_id)
            :db.prepare('SELECT 1 FROM voice_transcriptions WHERE id=? AND user_id=? AND audio_relative_path IS NOT NULL').get(w.subject_id,w.user_id);
          if(owned){
            const count=kind==='file'?enrollRegisteredFiles(catalog,host.roots,w.subject_id).items:enrollVoiceFiles(catalog,w.subject_id);
            const linked=catalog.linked(w.user_id,kind,w.subject_id);
            if(!count||!linked.length)throw new Error('storage_persistent_registration_failed');
            for(const item of linked){
              if(!queuePersistentFile(catalog,item,w.priority===2) && w.priority===1)wakeMissingFile(catalog,item);
            }
          }
        }
        acknowledge(catalog,w);catalog.resolveIssue('early-registration',kind+':'+w.subject_id);registered++;
      }catch(e){defer(catalog,w,e);blocked('early-registration',kind+':'+w.subject_id,w.user_id,e);}
    }
  }
  return registered;
}

/** Re-resolve the user and exact business path on both sides of cloud I/O.
 * A deleted row, changed object or unowned path never inherits a receipt. */
export function assertPersistentOwner(host:StorageHost,item:StorageItem):void{
  const {root,path:member}=JSON.parse(item.locator_json);
  const {db}=host;
  if(item.scope==='file' || root.startsWith('deliverable:')){
    const id=item.scope==='file'?item.source_key:root.slice('deliverable:'.length);
    const file=db.prepare(`SELECT f.* FROM files f JOIN conversations c ON c.id=f.conversation_id
      WHERE f.id=? AND c.user_id=? AND c.deleted_at IS NULL AND c.deletion_state='active'`).get(id,item.user_id);
    if(!file || JSON.stringify(fileStorageLocator(file as Parameters<typeof fileStorageLocator>[0]))!==item.locator_json)throw Error('storage_early_file_owner');
  }else if(root.startsWith('conversation:')){
    const cid=root.slice('conversation:'.length);
    if(!db.prepare("SELECT 1 FROM conversations WHERE id=? AND user_id=? AND deleted_at IS NULL AND deletion_state='active'")
      .get(cid,item.user_id))throw Error('storage_early_conversation_owner');
    // The ordinary multipart writer streams into uploads/ under its final
    // name. Tree discovery alone cannot distinguish it from an accepted file.
    if(member.startsWith('uploads/')&&!db.prepare("SELECT 1 FROM files WHERE conversation_id=? AND relative_path=? AND kind='upload'")
      .get(cid,member))throw Error('storage_early_upload_not_committed');
  }else if(root==='voice'){
    if(!db.prepare('SELECT 1 FROM voice_transcriptions WHERE id=? AND user_id=? AND audio_relative_path=?')
      .get(item.source_key,item.user_id,`voice-recordings/${item.user_id}/${member}`))throw Error('storage_early_voice_owner');
  }else if(root.startsWith('reader:')){
    if(!db.prepare("SELECT 1 FROM reading_source_versions WHERE id=? AND user_id=? AND status='ready'").get(root.slice(7),item.user_id))
      throw Error('storage_early_reader_owner');
  }
}

/** Stage an admitted batch, then publish the changed recovery catalogue once.
 * The existing publisher reuses its immutable snapshot for the other members.
 * All release operations still take the ordinary committed-v1 path. */
export async function runEarlyUploads(host:StorageHost,slots:number,cb:Callbacks,seedPages=4):Promise<EarlyReceipt>{
  const {db,catalog}=host;
  const result:EarlyReceipt={registered:0,backfilled:0,pendingScan:false,committed:0,published:0,reused:0,legacyVoice:0,releasedBytes:0};
  if(!catalog.immediate || !cb.available())return result;
  result.registered=drainStorageRegistrations(host,cb.available,cb.blocked);
  const seed=backfillPersistentFiles(catalog,cb.available,seedPages);
  result.backfilled=seed.added;result.pendingScan=seed.pending;
  if(!slots || !cb.available())return result;
  // Reserve one fresh event per batch so a long historical migration cannot
  // starve a just-finished report. Other slots prefer overdue local copies.
  const select=db.prepare(`SELECT * FROM storage_file_work WHERE kind='item' AND priority=? AND next_attempt_at<=?
    ORDER BY next_attempt_at,queued_at LIMIT ?`);
  const group=(priority:number)=>select.all(priority,catalog.now(),Math.max(slots*2,32)) as Work[];
  // An interrupted batch leaves positive claim times. Once eligible they
  // would sort after every untouched (time zero) file. Look only in the
  // indexed retry ranges and require the current, owned, committed version.
  const mappings=db.prepare(`SELECT w.* FROM storage_file_work w INDEXED BY storage_file_work_due
    CROSS JOIN storage_items i ON i.id=w.subject_id AND i.user_id=w.user_id
    CROSS JOIN storage_versions v ON v.id=i.current_version AND v.user_id=w.user_id AND v.item_id=i.id
    WHERE w.kind='item' AND w.priority IN (0,1,2) AND w.next_attempt_at>0 AND w.next_attempt_at<=?
      AND v.verified_at IS NOT NULL AND v.early_uploaded_at IS NOT NULL AND v.early_published_at IS NULL
      AND v.restored_at IS NULL AND v.state='verified'
    ORDER BY w.priority,w.next_attempt_at,w.queued_at LIMIT ?`).all(catalog.now(),Math.max(slots*2,32)) as Work[];
  const resumed=new Set(mappings.map(w=>w.subject_id));
  const remaining=(priority:number)=>group(priority).filter(w=>!resumed.has(w.subject_id));
  const fresh=remaining(1);
  const reserve=slots>1||!mappings.length?1:0;
  const candidates=[...fresh.splice(0,reserve),...mappings,...remaining(0),...fresh,...remaining(2)];
  const staged:Array<{w:Work;item:StorageItem;version:StorageVersion}>=[];
  let admitted=0;
  for(const w of candidates){
    if(admitted>=slots||!cb.available())break;
    try{
      const item=catalog.item(w.user_id,w.subject_id);
      if(!persistentStorageFile(item)){acknowledge(catalog,w);continue;}
      const prior=item.current_version?catalog.version(item.user_id,item.current_version):undefined;
      // Rewarms, interrupted isolation and cold files have separate evidence
      // and are already covered by the release path.
      if(prior?.restored_at || (prior && ['restoring','isolating'].includes(prior.state))){
        acknowledge(catalog,w);continue;
      }
      assertPersistentOwner(host,item);
      const stat=fs.lstatSync(host.source(item),{throwIfNoEntry:false});
      if(!stat){
        if(!prior){
          const legacy=reconcileColdVoice(host,item,w);
          if(legacy){if(legacy===true)result.legacyVoice++;continue;}
        }
        // A chunk receipt alone cannot complete an interrupted mapping.
        // Keep the missing source visible and retry without fabricating proof.
        if(prior?.verified_at && (!prior.early_uploaded_at || prior.early_published_at)){acknowledge(catalog,w);continue;}
        throw Error('storage_early_original_not_local');
      }
      if(prior?.early_published_at && prior.source_fingerprint===fileFingerprint(stat)){
        result.reused++;acknowledge(catalog,w);catalog.resolveIssue('early-upload',item.id);continue;
      }
      const idle=()=>!storageJobsActive(db)||releaseItemIdle(db,item);
      if(!idle()){
        // Rotate protected work without consuming a cloud slot. Otherwise
        // a long-running job could starve unrelated users behind its files.
        db.prepare(`UPDATE storage_file_work SET next_attempt_at=?,error='storage_release_scope_busy'
          WHERE kind='item' AND subject_id=? AND user_id=? AND revision=?`).run(catalog.now()+60_000,item.id,item.user_id,w.revision);
        continue;
      }
      if(!cb.attempt('early:'+item.id))break;
      admitted++;
      const claimed=db.prepare(`UPDATE storage_file_work SET next_attempt_at=? WHERE kind='item' AND subject_id=? AND user_id=? AND revision=?`)
        .run(catalog.now()+60_000,item.id,item.user_id,w.revision);
      if(!claimed.changes)continue;
      const check=()=>{
        cb.foreground();assertPersistentOwner(host,item);
        if(!idle())throw Error('storage_release_scope_busy');
      };
      const version=await withStorageTransfer(()=>host.files.preparePersistent(item.user_id,item.id,check),300_000,check);
      if(prior?.id===version.id)result.reused++;
      else result.committed++;
      staged.push({w,item,version});
    }catch(e){
      if(['storage_sqlite_requires_snapshot','storage_early_upload_not_committed'].includes((e as Error).message)){
        // SQLite keeps the checked WAL path. An accepted multipart file
        // always gets a new business event after the writer commits.
        acknowledge(catalog,w);continue;
      }
      defer(catalog,w,e);cb.blocked('early-upload',w.subject_id,w.user_id,e);
      if(['storage_cloud_api_network','storage_cloud_upload_network','storage_cloud_api_http_429','storage_yield_to_user','storage_transfer_idle_timeout'].includes((e as Error).message))break;
    }
  }
  const releases:Array<{item:StorageItem;version:StorageVersion}>=[];
  for(const {w,item,version} of staged){
    try{
      const check=()=>{
        cb.foreground();assertPersistentOwner(host,item);
        if(storageJobsActive(db)&&!releaseItemIdle(db,item))throw Error('storage_release_scope_busy');
      };
      check();
      if(!host.files.beforeIsolation)throw Error('storage_version_recovery_manifest_pending');
      await withStorageTransfer(()=>host.files.beforeIsolation!(item.user_id,version.id),300_000,check);
      check();
      const deadline=catalog.transaction(()=>{
        assertPersistentOwner(host,item);
        const latest=catalog.item(item.user_id,item.id);
        if(latest.current_version!==version.id || fileFingerprint(fs.lstatSync(host.source(latest)))!==version.source_fingerprint)
          throw Error('storage_source_or_usage_changed');
        const due=catalog.usageDeadline(latest);
        const now=catalog.now();
        db.prepare('UPDATE storage_versions SET early_published_at=COALESCE(early_published_at,?) WHERE id=? AND user_id=?')
          .run(now,version.id,item.user_id);
        const scheduled=db.prepare(`INSERT INTO storage_final_queue(kind,subject_id,user_id,queued_at,next_attempt_at)
          VALUES('file',?,?,?,?) ON CONFLICT(kind,subject_id) DO UPDATE SET state='pending',completed_at=NULL,
          next_attempt_at=excluded.next_attempt_at WHERE storage_final_queue.user_id=excluded.user_id`)
          .run(version.id,item.user_id,now,due);
        if(!scheduled.changes)throw Error('storage_final_queue_owner');
        for(const row of db.prepare("SELECT subject_id FROM storage_item_links INDEXED BY storage_links_item WHERE item_id=? AND user_id=? AND kind='checkpoint'").all(item.id,item.user_id))
          catalog.reference(item.user_id,version.id,'checkpoint',String(row.subject_id));
        acknowledge(catalog,w);catalog.resolveIssue('early-upload',item.id);
        catalog.audit(item.user_id,item.id,version.id,'early_file_published',0,{notBefore:due});
        return due;
      },'storage_early_publish');
      result.published++;
      if(deadline<=catalog.now())releases.push({item,version});
    }catch(e){
      defer(catalog,w,e);cb.blocked('early-upload',w.subject_id,w.user_id,e);
      if(['storage_cloud_api_network','storage_cloud_upload_network','storage_cloud_api_http_429','storage_yield_to_user','storage_transfer_idle_timeout'].includes((e as Error).message))break;
    }
  }
  // Each checked mapping and its final work are now durable. A foreground
  // arrival during a slow per-object release leaves the rest immediately
  // eligible in the ordinary final queue. Never retry the publication.
  for(const {item,version} of releases){
    try{cb.foreground();}catch(e){
      if((e as Error).message==='storage_yield_to_user')break;
      throw e;
    }
    const auditStart=Number(db.prepare('SELECT COALESCE(MAX(id),0) id FROM storage_audit').get()!.id);
    let released=false;
    try{
      result.releasedBytes+=await cb.release(item.user_id,version.id);
      released=true;
      db.prepare(`UPDATE storage_final_queue SET state='completed',completed_at=?,error=NULL
        WHERE kind='file' AND subject_id=? AND user_id=?`).run(catalog.now(),version.id,item.user_id);
    }catch(e){
      if(isSqliteBusy(e))throw e;
      if(!released)result.releasedBytes+=Number(db.prepare(`SELECT COALESCE(SUM(bytes),0) n FROM storage_audit
        WHERE id>? AND user_id=? AND version_id=? AND action='physically_released'`).get(auditStart,item.user_id,version.id)!.n);
      // Publication has succeeded. Only the ordinary final lane retries.
      db.prepare(`UPDATE storage_final_queue SET failures=failures+1,attempt_at=?,next_attempt_at=?,error=?
        WHERE kind='file' AND subject_id=? AND user_id=?`)
        .run(catalog.now(),catalog.now()+60_000,(e as Error).message,version.id,item.user_id);
      cb.blocked('final-verification','file:'+version.id,item.user_id,e);
    }
  }
  return result;
}

/** Metadata counts only. Neither logical bytes nor a reached deadline are
 * evidence that a particular physical copy was released. */
export function persistentFileStatus(catalog:StorageCatalog){
  const {db}=catalog,now=catalog.now(),raw=status(catalog,scanKey);
  const queue=db.prepare(`SELECT kind,COALESCE(error,'waiting') reason,COUNT(*) items,SUM(next_attempt_at<=?) ready,
      MIN(next_attempt_at) nextAttemptAt FROM storage_file_work GROUP BY kind,error ORDER BY kind,reason`).all(now);
  const versions=db.prepare(`SELECT
    CASE WHEN v.early_published_at IS NULL THEN 'awaiting_mapping' WHEN v.state='cold' THEN 'cold'
      WHEN v.restored_at IS NOT NULL THEN 'restored'
      WHEN i.last_used_at+i.retention_days*86400000>? THEN 'within_retention'
      WHEN i.usage_not_before>? THEN 'observation_hold' ELSE 'requires_final_checks' END category,
    COUNT(*) items,SUM(v.logical_bytes) logicalBytes
    FROM storage_versions v JOIN storage_items i ON i.id=v.item_id AND i.user_id=v.user_id AND i.current_version=v.id
    WHERE v.early_uploaded_at IS NOT NULL GROUP BY category ORDER BY category`).all(now,now);
  return {immediate:catalog.immediate,backfill:raw?JSON.parse(String(raw)):null,queue,versions};
}
