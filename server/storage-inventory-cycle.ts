import fs from 'node:fs';
import type {SQLOutputValue} from 'node:sqlite';
import type {StorageHost} from './storage-host.js';
import type {StorageItem} from './storage-catalog.js';
import {fileFingerprint} from './storage-chunks.js';
import {safeStorageMember} from './storage-file-lifecycle.js';
import {enrollRegisteredFiles,enrollVoiceFiles,enrollRecoveryDependencies,newTreeCursor,walkStorageTree,storageRoot,
  type InventoryTree,type TreeCursor} from './storage-inventory.js';
import {drainStorageRegistrations,queuePersistentFile,wakeMissingFile} from './storage-early-upload.js';
import {verifiedColdVoice} from './storage-legacy-voice.js';
import {importLegacyIsolation} from './storage-legacy-isolation.js';
import {agyAccounts} from './storage-antigravity-paths.js';
import {isSqliteBusy} from './sqlite-contention.js';
import {persistentStorageFile,STORAGE_DAY} from './storage-lifecycle-policy.js';

const key='inventory-v2';
const stages={
  checkpoints:['job_recovery_checkpoints','job_id id'],
  files:['files','id'],
  voice:['voice_transcriptions','id,audio_relative_path'],
  conversationAudit:['conversation_storage_audit','conversation_id id,action,generation'],
  readerAudit:['reading_storage_audit','version_id id,action,generation'],
  voiceAudit:['voice_recording_storage_audit','transcription_id id,action,generation'],
  roots:['storage_items','*'],
  library:['users','id'],
  images:['users','id'],
  workspaces:['conversations','id,user_id,last_active_at,deleted_at,deletion_state'],
  readers:['reading_source_versions','id,user_id,last_accessed_at,normalized_root,status'],
} as const;
type Stage=keyof typeof stages;
const phases=Object.keys(stages) as Stage[];
type Row=Record<string,SQLOutputValue>;
type Walk={input:InventoryTree;cursor:TreeCursor};
type Cycle={number:number;startedAt:number;completedAt?:number;nextFullAt?:number;stage:Stage|'agy'|'done';
  after:number;through?:number;walk?:Walk;agyAfter?:string;processed:number};
type Event={seq:number;kind:string;subject:string;user_id:string;revision:number;generation:number;cursor_json:string|null};
export type InventoryControls={available?:()=>boolean;maxRows?:number;maxMs?:number;changesOnly?:boolean;registrations?:boolean;metadataOnly?:boolean};
export type InventoryReceipt={
  files:{items:number;issues:number};voice:number;trees:number;roots:{checked:number;blocked:number};
  agy:{accounts:number;nativeFiles:number;logs:number;blocked:number};
  rows:number;changes:number;registered:number;dependencies:number;legacy:number;issues:number;
  phase:string;cycle:number;cursor:number;pending:boolean;unchanged:boolean;elapsedMs:number;cpuMs:number;nextFullAt?:number;
};

const message=(e:unknown)=>e instanceof Error?e.message:'storage_inventory_error';
const getCycle=(host:StorageHost):Cycle|undefined=>{
  const row=host.db.prepare('SELECT value_json FROM storage_scan_state WHERE name=?').get(key);
  if(!row)return;
  const c=JSON.parse(String(row.value_json)) as Cycle;
  if((!phases.includes(c.stage as Stage)&&c.stage!=='done'&&c.stage!=='agy')||!Number.isSafeInteger(c.after)||c.after<0)
    throw Error('storage_inventory_cursor_invalid');
  return c;
};
/** Metadata registration might outlive one pass. Hold only the affected
 * root while a newer checkpoint could extend its retention to 60 days.
 * A previous version's catalogue is not proof of checkpoint coverage. */
export function assertCheckpointCoverage(host:StorageHost,user:string,root:string):void {
  if(root!=='library'&&!root.startsWith('conversation:'))return;
  const cid=root==='library'?null:root.slice('conversation:'.length);
  if(host.db.prepare(`SELECT 1 FROM storage_inventory_changes e JOIN jobs j ON j.id=e.subject
    WHERE e.kind='checkpoint' AND e.user_id=? AND (? IS NULL OR j.conversation_id=?) LIMIT 1`).get(user,cid,cid))
    throw Error('storage_checkpoint_registration_pending');
  const cycle=getCycle(host);
  if(!cycle || cycle.number===1 && cycle.stage==='checkpoints'){
    if(host.db.prepare(`SELECT 1 FROM job_recovery_checkpoints cp JOIN jobs j ON j.id=cp.job_id
      JOIN conversations c ON c.id=j.conversation_id JOIN projects p ON p.id=c.project_id AND p.user_id=c.user_id
      WHERE cp.rowid>? AND c.user_id=? AND (? IS NULL OR c.id=?) AND p.executor_id IN ('tenant-local','local-host') LIMIT 1`)
      .get(cycle?.after??0,user,cid,cid))throw Error('storage_checkpoint_registration_pending');
  }
}

export function inventoryStatus(host:StorageHost){
  const c=getCycle(host);
  return {cycle:c&&{...c,walk:c.walk?{depth:c.walk.cursor.stack.length}:undefined,agyAfter:undefined},
    changes:host.db.prepare('SELECT kind,count(*) count,min(ready_at) readyAt FROM storage_inventory_changes GROUP BY kind').all()};
}

function legacy(host:StorageHost,receipt:InventoryReceipt,kind:string,id:string,generation:number){
  const r=importLegacyIsolation(host.db,{kind,id,generation});receipt.legacy+=r.imported;
  for(const issue of r.issues){host.catalog.issue('legacy-isolation',kind+':'+id,null,issue.reason);receipt.issues++;}
}
function checkRoot(host:StorageHost,user:string,root:string,receipt:InventoryReceipt):string|undefined{
  const {catalog,db}=host,id=user+':'+root;
  receipt.roots.checked++;
  try{
    const base=storageRoot(catalog,host.roots,user,root);
    if(root.startsWith('conversation:')&&!db.prepare("SELECT 1 FROM conversations WHERE id=? AND user_id=? AND deleted_at IS NULL AND deletion_state='active'").get(root.slice(13),user))
      throw Error('storage_conversation_inactive');
    catalog.resolveIssue('inventory-root',id);
    return base;
  }catch(e){
    if(isSqliteBusy(e))throw e;
    receipt.roots.blocked++;catalog.issue('inventory-root',id,user,message(e));return;
  }
}

/** A walk may find a missed observer event. Only a real source timestamp
 * can advance use, and a missing path never authorizes release or recreation. */
function inspectItem(host:StorageHost,item:StorageItem,receipt:InventoryReceipt){
  if(item.scope==='backup-material')return;
  const {root,path:member}=JSON.parse(item.locator_json);
  const base=checkRoot(host,item.user_id,root,receipt);
  if(!base||!persistentStorageFile(item))return;
  const stat=fs.lstatSync(safeStorageMember(base,member),{throwIfNoEntry:false});
  const prior=item.current_version?host.catalog.version(item.user_id,item.current_version):null;
  if(!stat){
    if(!prior?.verified_at && !verifiedColdVoice(host,item)){
      receipt.issues++;
      if(!host.db.prepare("SELECT 1 FROM storage_issues WHERE scope='inventory-path' AND source_key=? AND resolved_at IS NULL").get(item.id))
        host.catalog.issue('inventory-path',item.id,item.user_id,'storage_original_missing_archive_mapping_required');
    }
    return;
  }
  if(!stat.isFile()||stat.nlink!==1)throw Error('storage_source_not_exclusive_regular_file');
  host.catalog.resolveIssue('inventory-path',item.id);
  if(prior?.restored_at || prior?.state==='restoring'||prior?.state==='isolating')return;
  const changed=Boolean(prior && fileFingerprint(stat)!==prior.source_fingerprint);
  if(changed||!prior){
    const observed=Math.floor(changed?Math.max(stat.ctimeMs,stat.mtimeMs):stat.mtimeMs);
    if(observed>item.last_used_at && observed<=host.catalog.now())host.catalog.touch(item.user_id,item.id,'write',observed);
  }
  if((!prior||changed||!prior.early_published_at) && !queuePersistentFile(host.catalog,item,true))
    wakeMissingFile(host.catalog,item,true);
}

function walk(host:StorageHost,entry:Walk,receipt:InventoryReceipt,take:()=>boolean){
  const r=walkStorageTree(host.catalog,host.roots,entry.input,entry.cursor,take);
  receipt.trees+=r.enrolled;receipt.issues+=r.blocked;
  return entry.cursor.stack.length===0;
}
function newWalk(input:InventoryTree):Walk{return {input,cursor:newTreeCursor(input)};}
function repeatWalk(host:StorageHost,entry:Walk){
  if(!entry.cursor.again)return;
  const {input}=entry;
  host.db.prepare(`INSERT INTO storage_inventory_changes(kind,subject,user_id,cursor_json)
    VALUES('tree',?,?,?) ON CONFLICT(kind,subject,user_id,generation)
    DO UPDATE SET revision=revision+1,cursor_json=excluded.cursor_json,ready_at=0`)
    .run(input.root,input.userId,JSON.stringify(newWalk(input)));
}

/** The sequence and revision are both checked. Replacing an event while
 * its page is in progress cannot be acknowledged by the old reader. */
function changes(host:StorageHost,receipt:InventoryReceipt,take:()=>boolean){
  const {db,catalog}=host;
  const now=catalog.now();
  const urgent=db.prepare(`SELECT * FROM storage_inventory_changes WHERE kind='checkpoint'
    AND ready_at<=? ORDER BY ready_at,seq LIMIT 16`).all(now) as Event[];
  const rows=db.prepare(`SELECT * FROM storage_inventory_changes WHERE ready_at<=?
    ORDER BY ready_at,seq LIMIT 64`).all(now) as Event[];
  const selected=new Set(urgent.map(e=>e.seq));
  for(const row of [...urgent,...rows.filter(e=>!selected.has(e.seq))]){
    if(!take())break;
    const {kind,subject:id,user_id:user}=row;
    try{
      if(kind==='checkpoint')receipt.dependencies+=enrollRecoveryDependencies(catalog,host.roots,id);
      else if(kind.startsWith('legacy-'))legacy(host,receipt,kind.slice(7),id,row.generation);
      else if(kind==='root')checkRoot(host,user,id,receipt);
      else if(kind==='file-delete'||kind==='voice-delete'){
        const family=kind.split('-')[0];
        const present=family==='file'
          ?'SELECT 1 FROM files f JOIN conversations c ON c.id=f.conversation_id WHERE f.id=? AND c.user_id=?'
          :'SELECT 1 FROM voice_transcriptions WHERE id=? AND user_id=? AND audio_relative_path IS NOT NULL';
        if(!db.prepare(present).get(id,user)){
          const clear=db.prepare(`DELETE FROM storage_file_work WHERE kind=? AND subject_id=? AND user_id=?
            AND NOT EXISTS(${present})`);
          clear.run(family,id,user,id,user);
          for(const item of catalog.linked(user,family,id)){
            // Retain immutable versions and recovery mappings when the
            // business record has gone. A live alias keeps its own work.
            catalog.issue('inventory-deleted',item.id,user,'storage_business_record_removed');
            if(!db.prepare(`SELECT 1 FROM storage_item_links INDEXED BY storage_links_item WHERE item_id=? AND user_id=?
              AND kind=? AND subject_id!=? LIMIT 1`).get(item.id,user,family,id))
              clear.run('item',item.id,user,id,user);
          }
        }
      }else if(kind==='workspace'||kind==='tree'){
        const c=kind==='workspace'?db.prepare(`SELECT last_active_at FROM conversations WHERE id=? AND user_id=?
          AND deleted_at IS NULL AND deletion_state='active'`).get(id,user):undefined;
        if(c||kind==='tree'){
          const state:Walk=row.cursor_json?JSON.parse(row.cursor_json):
            newWalk({root:'conversation:'+id,userId:user,conversationId:id,kind:'file',directory:'outputs',knownUpperBound:Date.parse(String(c?.last_active_at))});
          let limit=64,first=true;
          if(!walk(host,state,receipt,()=>{if(first){first=false;return true;}return --limit>0&&take();})){
            db.prepare('UPDATE storage_inventory_changes SET cursor_json=?,ready_at=? WHERE seq=? AND revision=?')
              .run(JSON.stringify(state),catalog.now(),row.seq,row.revision);continue;
          }
          repeatWalk(host,state);
        }
      }else throw Error('storage_inventory_event_invalid');
      const acknowledged=db.prepare('DELETE FROM storage_inventory_changes WHERE seq=? AND revision=?').run(row.seq,row.revision);
      if(acknowledged.changes){catalog.resolveIssue('inventory-event',kind+':'+id);receipt.changes++;}
    }catch(e){
      if(isSqliteBusy(e))throw e;
      catalog.issue('inventory-event',kind+':'+id,user||null,message(e));receipt.issues++;
      db.prepare('UPDATE storage_inventory_changes SET ready_at=? WHERE seq=? AND revision=?').run(catalog.now()+300_000,row.seq,row.revision);
    }
  }
}

function beginRow(host:StorageHost,stage:Stage,row:Row,r:InventoryReceipt):Walk|undefined{
  const {catalog,roots}=host,id=String(row.id),owner=String(row.user_id);
  switch(stage){
    case 'checkpoints':
      try{r.dependencies+=enrollRecoveryDependencies(catalog,roots,id);}
      catch(e){
        if(isSqliteBusy(e))throw e;
        // A malformed historical dependency is isolated. Continue the scan
        // and keep release for its own scope gated until a successful retry.
        host.db.prepare(`INSERT OR IGNORE INTO storage_inventory_changes(kind,subject,user_id,ready_at)
          SELECT 'checkpoint',j.id,c.user_id,? FROM jobs j JOIN conversations c ON c.id=j.conversation_id WHERE j.id=?`)
          .run(catalog.now()+300_000,id);
        r.issues++;
      }
      break;
    case 'files':{
      const enrolled=enrollRegisteredFiles(catalog,roots,id);
      r.files.items+=enrolled.items;r.files.issues+=enrolled.issues;r.issues+=enrolled.issues;break;
    }
    case 'voice':if(row.audio_relative_path)r.voice+=enrollVoiceFiles(catalog,id);break;
    case 'conversationAudit':case 'readerAudit':case 'voiceAudit':
      if(row.action===(stage==='voiceAudit'?'archive_remote_verified':'remote_verify'))
        legacy(host,r,stage.slice(0,-5),id,Number(row.generation));
      break;
    case 'roots':inspectItem(host,row as StorageItem,r);break;
    case 'library':return newWalk({root:'library',kind:'library',userId:id});
    case 'images':return newWalk({root:'native-images',kind:'image',userId:id});
    case 'workspaces':
      if(!row.deleted_at&&row.deletion_state==='active')return newWalk({root:'conversation:'+id,kind:'file',userId:owner,
        conversationId:id,knownUpperBound:Date.parse(String(row.last_active_at))});
      break;
    case 'readers':
      if(row.normalized_root&&row.status==='ready')return newWalk({root:'reader:'+id,kind:'reader',userId:owner,
        includeNavigation:true,knownUpperBound:Date.parse(String(row.last_accessed_at))});
      break;
  }
}

function agySlice(host:StorageHost,c:Cycle,r:InventoryReceipt,take:()=>boolean,metadataOnly=false):boolean{
  const user=host.roots.hostUserId;
  let accounts:string[];
  try{accounts=agyAccounts(host.roots).sort();}
  catch(e){
    if(isSqliteBusy(e))throw e;
    host.catalog.issue('agy-account','registry',user,message(e));r.agy.blocked++;r.issues++;return true;
  }
  for(const account of accounts){
    if(c.agyAfter && account<c.agyAfter.slice(0,account.length))continue;
    r.agy.accounts++;
    for(const folder of ['conversations','log'] as const){
      const prefix=account+'/'+folder+'/';
      if(c.agyAfter && prefix<c.agyAfter && !c.agyAfter.startsWith(prefix))continue;
      let names:string[];
      try{
        const root=storageRoot(host.catalog,host.roots,user,'agy:'+account),dir=safeStorageMember(root,folder);
        names=fs.existsSync(dir)?fs.readdirSync(dir).sort():[];
      }catch(e){
        if(isSqliteBusy(e))throw e;
        host.catalog.issue('agy-account',account,user,message(e));r.agy.blocked++;continue;
      }
      for(const name of names){
        const identity=prefix+name;
        if(c.agyAfter && identity<=c.agyAfter)continue;
        // Native inspection performs a whole SQLite quick_check. Leave that
        // cursor pending for an idle window, even if the profile is tiny.
        if(metadataOnly||!take())return false;
        const result=host.agy.inventory({account,folder,name});
        r.agy.nativeFiles+=result.nativeFiles;r.agy.logs+=result.logs;r.agy.blocked+=result.blocked;
        c.agyAfter=identity;
      }
    }
  }
  return true;
}

function reconcile(host:StorageHost,c:Cycle,r:InventoryReceipt,take:()=>boolean,ready:()=>boolean,save:()=>void,metadataOnly=false){
  const {db,catalog}=host;
  while(ready() && c.stage!=='done'){
    if(c.stage==='agy'){
      // A pending native inspection cannot block tomorrow's metadata sweep.
      // Do not claim a complete cycle until an idle pass has inspected it.
      if(metadataOnly&&c.nextFullAt!==undefined)break;
      if(!agySlice(host,c,r,take,metadataOnly)){
        if(metadataOnly)c.nextFullAt??=catalog.now()+STORAGE_DAY;
        break;
      }
      c.stage='done';c.completedAt=catalog.now();c.nextFullAt=c.completedAt+STORAGE_DAY;
      delete c.agyAfter;break;
    }
    const stage=c.stage,[table,columns]=stages[stage];
    if(c.through===undefined)c.through=Number(db.prepare('SELECT COALESCE(MAX(rowid),0) n FROM '+table).get()!.n);
    const filter=stage.endsWith('Audit')?" AND action='"+(stage==='voiceAudit'?'archive_remote_verified':'remote_verify')+"'":'';
    const rows=db.prepare(`SELECT rowid storage_row,${columns} FROM ${table}
      WHERE rowid>? AND rowid<=? ${filter} ORDER BY rowid LIMIT 32`).all(c.after,c.through);
    if(!rows.length){
      c.after=0;delete c.through;delete c.walk;c.stage=phases[phases.indexOf(stage)+1]??'agy';
      continue;
    }
    for(const row of rows){
      if(!take())return;
      const rowid=Number(row.storage_row);
      try{
        const initial=beginRow(host,stage,row,r);
        if(initial){
          // A deleted or reused row cannot inherit another owner's cursor.
          const entry=c.walk?.input.root===initial.input.root && c.walk.input.userId===initial.input.userId
            ?c.walk:initial;
          let first=true;
          if(!walk(host,entry,r,()=>{if(first){first=false;return true;}return take();})){
            c.walk=entry;return;
          }
          repeatWalk(host,entry);
        }
      }catch(e){
        if(isSqliteBusy(e))throw e;
        catalog.issue('inventory-check',stage+':'+String(row.id),row.user_id?String(row.user_id):null,message(e));r.issues++;
      }
      delete c.walk;c.after=rowid;
    }
    save();
  }
}

/** Daily bounded repair and event-driven registration share one deadline.
 * No full pass runs inside Web requests. Each phase has a fixed rowid fence.
 * Metadata readers are closed before any enrollment requests a writer. */
export function runInventory(host:StorageHost,force=false,options:InventoryControls={}):InventoryReceipt{
  const {db,catalog}=host,start=performance.now(),cpu=process.cpuUsage();
  const limit=options.maxRows??1024,ms=options.maxMs??(force?15_000:1500);
  if(!Number.isSafeInteger(limit)||limit<1||limit>8192||!Number.isFinite(ms)||ms<0||ms>30_000)
    throw Error('storage_inventory_budget_invalid');
  const out:InventoryReceipt={files:{items:0,issues:0},voice:0,trees:0,roots:{checked:0,blocked:0},
    agy:{accounts:0,nativeFiles:0,logs:0,blocked:0},rows:0,changes:0,registered:0,dependencies:0,legacy:0,
    issues:0,phase:'idle',cycle:0,cursor:0,pending:false,unchanged:false,elapsedMs:0,cpuMs:0};
  let interrupted=false;
  const ready=()=>!interrupted && out.rows<limit && performance.now()-start<ms &&
    !(interrupted=options.available?!options.available():false);
  const take=()=>{if(!ready())return false;out.rows++;return true;};
  const now=catalog.now();
  let c=getCycle(host);
  if(ready()){
    // A surge of business writes gets its own bound, leaving part of a
    // normal slice available to repair older omissions.
    const reserve=Math.max(1,Math.floor(limit/2));
    const admit=()=>(options.changesOnly || out.rows<reserve && performance.now()-start<ms/2) && take();
    changes(host,out,admit);
    if((options.registrations??!force) && ready()){
      out.registered=drainStorageRegistrations(host,ready,(scope,id,user,e)=>{
        catalog.issue(scope,id,user,message(e));out.issues++;
      },admit);
    }
  }
  const nativeWaiting=options.metadataOnly&&c?.stage==='agy'&&c.nextFullAt!==undefined&&c.nextFullAt<=now;
  if(!options.changesOnly && ready() && (!c || nativeWaiting || c.stage==='done' && (force || (c.nextFullAt??0)<=now))){
    c={number:(c?.number??0)+1,startedAt:now,stage:phases[0],after:0,processed:0,
      ...(nativeWaiting&&c?.agyAfter?{agyAfter:c.agyAfter}:{})};
  }
  if(c && c.stage!=='done'&&!options.changesOnly&&ready()){
    const cycle=c;
    let saved=out.rows,last='';
    const save=()=>{
      cycle.processed+=out.rows-saved;saved=out.rows;
      const value=JSON.stringify(cycle);if(last===value)return;
      db.prepare(`INSERT INTO storage_scan_state VALUES(?,?,?) ON CONFLICT(name) DO UPDATE
        SET value_json=excluded.value_json,updated_at=excluded.updated_at`).run(key,value,catalog.now());
      last=value;
    };
    reconcile(host,cycle,out,take,ready,save,options.metadataOnly);save();
  }
  out.phase=c?.stage??'waiting';out.cycle=c?.number??0;out.cursor=c?.after??0;out.nextFullAt=c?.nextFullAt;
  out.pending=c?.stage!=='done'||Boolean(db.prepare('SELECT 1 FROM storage_inventory_changes LIMIT 1').get())||
    Boolean(db.prepare("SELECT 1 FROM storage_file_work WHERE kind IN ('file','voice','reader') LIMIT 1").get());
  out.unchanged=!out.pending&&out.rows===0;
  out.elapsedMs=Math.round((performance.now()-start)*1000)/1000;
  const cost=process.cpuUsage(cpu);out.cpuMs=(cost.user+cost.system)/1000;
  return out;
}
