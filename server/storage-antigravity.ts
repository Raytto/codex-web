import {isSqliteBusy} from './sqlite-contention.js';
import {assertFinalProof} from './storage-final-proof.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StorageHost } from './storage-host.js';
import { StorageFileLifecycle, safeStorageMember, settleStandaloneSqlite, type FileManifest } from './storage-file-lifecycle.js';
import { sha256Path } from './storage-chunks.js';
import { AGY_UUID, agyAccounts, agyRoot, lockAgyProfile, assertAgyIdle } from './storage-antigravity-paths.js';
import type { StorageItem, StorageReplica } from './storage-catalog.js';
import { STORAGE_DAY } from './storage-lifecycle-policy.js';
import { verifyPortableNative, verifyPortableVersion } from './storage-recovery-proof.js';
import { verifyVersionPresent } from './storage-maintenance.js';
import { storageRoot } from './storage-inventory.js';

type Member = { itemId:string; versionId:string };
export type AgyManifest = { format:'pp-agy-native-unit-v1'; engine:'antigravity'; instanceId:string; userId:string; executorId:'local-host'; accountId:string;
  nativeIds:string[]; conversationIds:string[]; unitId:string; parts:Member[]; rollouts:Member[]; paths:string[]; complete:boolean; cachePressure?:boolean };
const hash = (s:string) => crypto.createHash('sha256').update(s).digest('hex');
const encode = (value:unknown) => JSON.stringify(value,(_k,v) => v instanceof Uint8Array ? {$blob:Buffer.from(v).toString('base64')} : v);
const decode = (s:string) => JSON.parse(s,(_k,v) => v && typeof v.$blob === 'string' ? Buffer.from(v.$blob,'base64') : v);
const TABLES = ['battle_mode_infos','executor_metadata','gen_metadata','parent_references','steps','trajectory_meta','trajectory_metadata_blob'];
/** Read schema and identity, never infer a native ID from a platform Codex field. */
export function inspectAgyDatabase(file:string, nativeId:string): void {
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('storage_agy_integrity');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
    if (JSON.stringify(tables) !== JSON.stringify(TABLES)) throw new Error('storage_agy_schema_unsupported');
    const rows = db.prepare('SELECT cascade_id FROM trajectory_meta').all();
    if (rows.length !== 1 || rows[0].cascade_id !== nativeId) throw new Error('storage_agy_native_identity');
  } finally { db.close(); }
}
export class StorageAntigravityLifecycle {
  readonly files: StorageFileLifecycle;
  constructor(readonly host:StorageHost) {
    this.files = new StorageFileLifecycle(host.catalog,host.chunks,path.join(host.roots.lifecycleRoot!,'isolated'),
      (u,r) => storageRoot(host.catalog,host.roots,u,r),(item,file) => this.guard(item,file));
  }
  warmCopies(){
    const h=this.host,seen=new Set<string>(),entries:Array<{id:string;userId:string;conversationId:string;threadId:string;lastUsedAt:number;fileBytes:number;historyLogicalBytes:number;versions:string[];accountId:string}>=[];
    for(const row of h.db.prepare("SELECT * FROM storage_native_units WHERE verified_at IS NOT NULL AND json_extract(manifest_json,'$.format')='pp-agy-native-unit-v1' ORDER BY rowid DESC").all()){
      const m=this.manifest(String(row.id)),keys=m.nativeIds.map(id=>`${m.accountId}:${id}`),newer=keys.some(k=>seen.has(k));keys.forEach(k=>seen.add(k));
      if(newer||row.state!=='restored')continue;
      let fileBytes=0,lastUsedAt=Number(row.restored_at);
      for(const member of m.rollouts){const item=h.catalog.item(m.userId,member.itemId),file=h.source(item);lastUsedAt=Math.max(lastUsedAt,item.last_used_at);if(fs.existsSync(file))fileBytes+=fs.statSync(file).blocks*512;}
      entries.push({id:m.unitId,userId:m.userId,conversationId:String(row.conversation_id),threadId:m.nativeIds[0],lastUsedAt,fileBytes,historyLogicalBytes:0,versions:[...m.parts,...m.rollouts].map(p=>p.versionId),accountId:m.accountId});
    }return entries;
  }
  validateLocal(user:string,unitId:string):void {
    const m=this.manifest(unitId,user),root=this.root(m.accountId);
    if(!m.complete||!m.paths.every(p=>fs.existsSync(safeStorageMember(root,p))))throw new Error('storage_agy_local_material_missing');
    for(const id of m.nativeIds)inspectAgyDatabase(safeStorageMember(root,`conversations/${id}.db`),id);
  }
  async archiveLog(item:StorageItem):Promise<void> {
    if(item.scope!=='agy-log')throw new Error('storage_agy_log_scope');
    const h=this.host,locator=JSON.parse(item.locator_json),account=locator.root.slice(4),root=this.root(account);
    let release=lockAgyProfile(root);
    try {
      if(h.catalog.immediate){
        this.files.beforeIsolation=(user,id)=>verifyPortableVersion(h,user,id);
        await this.files.archive(item.user_id,item.id);
        return;
      }
      item=h.catalog.item(item.user_id,item.id);if(!h.catalog.due(item))throw new Error('storage_not_due');
      const file=h.source(item);this.guard(item,file);const stat=fs.statSync(file),revision=item.revision;
      release();release=()=>{};
      const data=await h.chunks.archiveFile(item.user_id,file,{firstSeenAt:item.enrolled_at});
      release=lockAgyProfile(root);this.guard(item,file);
      if(h.catalog.item(item.user_id,item.id).revision!==revision)throw new Error('storage_agy_used_during_archive');
      const version=h.catalog.registerVersion(item.user_id,item.id,data);
      const manifest:FileManifest={format:'pp-storage-file-v1',userId:item.user_id,itemId:item.id,versionId:version.id,name:item.display_name,locator,
        sha256:data.sha256,bytes:data.bytes,mode:stat.mode&0o777,uid:stat.uid,gid:stat.gid,chunks:data.chunks.map(c=>c.id)};
      h.catalog.verifyVersion(item.user_id,version.id,manifest,data.chunks);
      await verifyPortableVersion(h,item.user_id,version.id);
      await this.files.archive(item.user_id,item.id,{expectedVersion:version.id});
    }finally{release();}
  }
  async purgeReplica(replica:StorageReplica,beforeRelease:()=>void=()=>{}):Promise<number> {
    const h=this.host,item=h.catalog.item(replica.user_id,h.catalog.version(replica.user_id,replica.version_id).item_id);
    if(item.kind==='native-history'){
      const unit=h.db.prepare("SELECT ref_id FROM storage_references WHERE version_id=? AND kind='native-unit' ORDER BY rowid DESC LIMIT 1").get(replica.version_id);
      if(!unit)throw new Error('storage_agy_unit_missing');return this.purge(String(unit.ref_id),beforeRelease);
    }
    const account=JSON.parse(item.locator_json).root.slice(4),release=lockAgyProfile(this.root(account));
    try{beforeRelease();return this.files.purge(replica);}finally{release();}
  }
  private root(account:string) { return agyRoot(this.host.catalog,this.host.roots,this.host.roots.hostUserId,account); }
  private guard(item:StorageItem,file:string) {
    const loc=JSON.parse(item.locator_json);
    const account=loc.root.startsWith('agy:')?loc.root.slice(4):null;
    if(account) {
      const root=this.root(account);this.assertJobs(account);assertAgyIdle(root,[file]);
    }
    this.host.guardObject(item,file);
  }
  private assertJobs(account:string) {
    if (this.host.db.prepare(`SELECT 1 FROM agent_engine_sessions s JOIN agent_job_sessions a ON a.session_id=s.id JOIN jobs j ON j.id=a.job_id
      WHERE s.engine_id='antigravity' AND s.account_id=? AND s.executor_id='local-host' AND j.status IN ('running','queued') LIMIT 1`).get(account)
      || this.host.db.prepare(`SELECT 1 FROM agent_engine_sessions s JOIN jobs j ON j.conversation_id=s.conversation_id
        WHERE s.engine_id='antigravity' AND s.account_id=? AND s.executor_id='local-host' AND j.status='queued' AND j.agent_model LIKE 'antigravity:%' LIMIT 1`).get(account)
      || this.host.db.prepare("SELECT 1 FROM jobs WHERE status='running' AND agent_model LIKE 'antigravity:%' LIMIT 1").get()) throw new Error('storage_agy_job_active');
  }
  private summary(root:string): Record<string,unknown>[] {
    const file=safeStorageMember(root,'conversation_summaries.db');
    if(!fs.existsSync(file)) throw new Error('storage_agy_summary_missing');
    const db=new DatabaseSync(file,{readOnly:true});
    try { return db.prepare('SELECT * FROM conversation_summaries').all(); } finally { db.close(); }
  }
  family(account:string,id:string): string[] {
    if(!AGY_UUID.test(id))throw new Error('storage_agy_invalid_id');
    const rows=this.summary(this.root(account)), ids=new Set([id]);let changed=true;
    if(!rows.some(row=>row.conversation_id===id))throw new Error('storage_agy_summary_identity_missing');
    while(changed){changed=false;for(const row of rows)for(const key of ['parent_conversation_id','winning_conversation_id']){
      const a=String(row.conversation_id),b=String(row[key]??'');if(!b)continue;
      if((ids.has(a)||ids.has(b))&&(!ids.has(a)||!ids.has(b))){if(!AGY_UUID.test(a)||!AGY_UUID.test(b))throw new Error('storage_agy_family_invalid');ids.add(a);ids.add(b);changed=true;}
    }}
    return [...ids].sort();
  }
  private paths(root:string,ids:string[]):string[] {
    const entries:string[]=[];
    const walk=(relative:string) => {
      const file=safeStorageMember(root,relative);if(!fs.existsSync(file))return;
      const st=fs.lstatSync(file);
      if(st.isDirectory())for(const name of fs.readdirSync(file))walk(`${relative}/${name}`);
      else if(st.isFile()&&st.nlink===1)entries.push(relative);else throw new Error('storage_agy_unsafe_member');
      if(entries.length>10000)throw new Error('storage_agy_member_budget');
    };
    for(const id of ids){entries.push(`conversations/${id}.db`);walk(`brain/${id}`);walk(`annotations/${id}.pbtxt`);}
    return entries.sort();
  }
  private owners(account:string,ids:string[]):string[] {
    return [...new Set(this.host.db.prepare(`SELECT DISTINCT s.conversation_id FROM agent_engine_sessions s JOIN conversations c ON c.id=s.conversation_id
      WHERE c.user_id=? AND c.deleted_at IS NULL AND s.engine_id='antigravity' AND s.executor_id='local-host' AND s.account_id=? AND s.native_id IN (${ids.map(()=>'?').join(',')})`)
      .all(this.host.roots.hostUserId,account,...ids).map(r=>String(r.conversation_id)))].sort();
  }
  inventory(only?:{account:string;folder:'conversations'|'log';name:string}): {accounts:number;nativeFiles:number;logs:number;blocked:number} {
    const result={accounts:0,nativeFiles:0,logs:0,blocked:0},h=this.host,user=h.roots.hostUserId;
    for(const account of only?[only.account]:agyAccounts(h.roots)){
      const root=this.root(account);result.accounts++;
      try {
        const directory=safeStorageMember(root,'conversations');if(!fs.existsSync(directory))continue;
        const ids=(only?only.folder==='conversations'?[only.name]:[]:fs.readdirSync(directory)).filter(n=>n.endsWith('.db')).map(n=>n.slice(0,-3));
        for(const id of ids) {
          try {
            if(!AGY_UUID.test(id))throw new Error('storage_agy_unclassified_filename');
            inspectAgyDatabase(safeStorageMember(root,`conversations/${id}.db`),id);
            const owners=this.owners(account,[id]);
            const recovery=owners.length===0||owners.some(cid=>Boolean(h.db.prepare('SELECT 1 FROM job_recovery_checkpoints cp JOIN jobs j ON j.id=cp.job_id WHERE j.conversation_id=? LIMIT 1').get(cid)));
            // Known business/write upper bound is recorded once; rescans never touch it.
            const times=owners.map(cid=>Date.parse(String(h.db.prepare('SELECT last_active_at FROM conversations WHERE id=?').get(cid)?.last_active_at))).filter(Number.isFinite);
            for(const relative of this.paths(root,[id])){
              const file=safeStorageMember(root,relative);if(!fs.existsSync(file))throw new Error('storage_agy_member_missing');
              const st=fs.statSync(file),wal=fs.existsSync(file+'-wal')?fs.statSync(file+'-wal').mtimeMs:0;
              const item=h.catalog.enroll({userId:user,scope:'agy-native',sourceKey:`${account}:${relative}`,kind:'native-history',locator:{root:`agy:${account}`,path:relative},name:path.basename(relative),
                trustedUsedAt:Math.floor(Math.max(st.mtimeMs,wal,...times)),timeBasis:'agy-business-write-upper-bound',recoveryDependency:recovery});
              h.catalog.link(user,item.id,'agy-native',`${account}:${id}`);for(const cid of owners)h.catalog.link(user,item.id,'native-conversation',cid);result.nativeFiles++;
            }
            h.catalog.resolveIssue('agy-inventory',`${account}:${id}`);
          }catch(e){if(isSqliteBusy(e))throw e;h.catalog.issue('agy-inventory',`${account}:${id}`,user,e instanceof Error?e.message:'storage_agy_inventory_failed');result.blocked++;}
        }
        const logs=safeStorageMember(root,'log');
        for(const name of only?only.folder==='log'?[only.name]:[]:fs.existsSync(logs)?fs.readdirSync(logs):[]) {
          if(!/^cli-[0-9_]+\.log$/.test(name))continue;
          const file=safeStorageMember(root,`log/${name}`),st=fs.lstatSync(file);if(!st.isFile()||st.nlink!==1)continue;
          h.catalog.enroll({userId:user,scope:'agy-log',sourceKey:`${account}:${name}`,kind:'file',locator:{root:`agy:${account}`,path:`log/${name}`},name,
            trustedUsedAt:Math.floor(st.mtimeMs),timeBasis:'agy-log-write-upper-bound'});
          // Keep original engine logs for 30 days; no debug-level inference.
          h.db.prepare("UPDATE storage_items SET retention_days=30 WHERE user_id=? AND scope='agy-log' AND source_key=? AND retention_days<30").run(user,`${account}:${name}`);result.logs++;
        }
      }catch(e){if(isSqliteBusy(e))throw e;h.catalog.issue('agy-account',account,user,e instanceof Error?e.message:'storage_agy_inventory_failed');result.blocked++;}
    }
    return result;
  }
  private save(m:AgyManifest) {const text=JSON.stringify(m);this.host.db.prepare('UPDATE storage_native_units SET manifest_json=?,manifest_sha256=? WHERE id=?').run(text,hash(text),m.unitId);}
  manifest(id:string,user=this.host.roots.hostUserId):AgyManifest {
    const row=this.host.db.prepare('SELECT * FROM storage_native_units WHERE id=? AND user_id=?').get(id,user);
    if(!row?.manifest_json||hash(String(row.manifest_json))!==row.manifest_sha256)throw new Error('storage_agy_manifest_invalid');
    const m=JSON.parse(String(row.manifest_json)) as AgyManifest;
    if(m.format!=='pp-agy-native-unit-v1'||m.userId!==user||m.instanceId!==this.host.policy.instanceId||m.executorId!=='local-host'||m.unitId!==id||m.nativeIds.some(n=>!AGY_UUID.test(n)))throw new Error('storage_agy_manifest_scope');
    this.root(m.accountId);return m;
  }
  candidates():Array<{account:string;nativeId:string;attempt:number}> {
    const h=this.host;
    return h.db.prepare(`SELECT DISTINCT json_extract(locator_json,'$.root') AS root,subject_id FROM storage_item_links l JOIN storage_items i ON i.id=l.item_id
      WHERE l.user_id=? AND i.user_id=l.user_id AND l.kind='agy-native'
      AND MAX(i.last_used_at+i.retention_days*86400000,i.usage_not_before,i.next_attempt_at)<=?`).all(h.roots.hostUserId,h.catalog.now()).map(r=>{
        const [account,nativeId]=String(r.subject_id).split(':');return {account,nativeId,attempt:Number(h.db.prepare('SELECT updated_at FROM storage_scan_state WHERE name=?').get(`agy-attempt:${account}:${nativeId}`)?.updated_at??0)};
      }).filter(c=>!h.db.prepare(`SELECT 1 FROM storage_native_units WHERE user_id=? AND state IN ('isolated','cold')
        AND json_extract(manifest_json,'$.accountId')=? AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.nativeIds') WHERE value=?)`).get(h.roots.hostUserId,c.account,c.nativeId)).sort((a,b)=>a.attempt-b.attempt);
  }
  async archive(account:string,nativeId:string,options:{cachePressure?:boolean;prepareOnly?:boolean}={}):Promise<string|null> {
    const h=this.host,root=this.root(account),user=h.roots.hostUserId;let release=lockAgyProfile(root);
    let m:AgyManifest|undefined;
    try {
      this.assertJobs(account);assertAgyIdle(root);
      h.db.prepare("INSERT INTO storage_scan_state VALUES(?,'{}',?) ON CONFLICT(name) DO UPDATE SET updated_at=excluded.updated_at").run(`agy-attempt:${account}:${nativeId}`,h.catalog.now());
      let existing=h.db.prepare(`SELECT * FROM storage_native_units WHERE user_id=? AND json_extract(manifest_json,'$.format')='pp-agy-native-unit-v1'
        AND json_extract(manifest_json,'$.accountId')=? AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.nativeIds') WHERE value=?) AND state!='stale' AND (? OR state!='restored') ORDER BY rowid DESC LIMIT 1`).get(user,account,nativeId,h.catalog.local24h?1:0);
      if(existing?.state==='verified'&&h.catalog.local24h){
        const prepared=this.manifest(String(existing.id));
        if(prepared.paths.every(p=>fs.existsSync(safeStorageMember(root,p)))){
          for(const id of prepared.nativeIds)settleStandaloneSqlite(safeStorageMember(root,`conversations/${id}.db`));
          const changed=prepared.rollouts.some(p=>sha256Path(h.source(h.catalog.item(user,p.itemId)))!==h.catalog.version(user,p.versionId).sha256)
            || prepared.parts.some(p=>hash(encode(this.summary(root).filter(r=>prepared.nativeIds.includes(String(r.conversation_id)))))!==h.catalog.version(user,p.versionId).sha256);
          if(changed){
            h.db.prepare("UPDATE storage_native_units SET state='stale',blocked_reason='native_preparation_changed' WHERE id=?").run(existing.id!);
            h.catalog.audit(user,null,null,'native_preparation_superseded',0,{unit:existing.id,originalsRetained:true});
            existing=h.db.prepare(`SELECT * FROM storage_native_units WHERE user_id=? AND state='restored' AND json_extract(manifest_json,'$.accountId')=?
              AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.nativeIds') WHERE value=?) ORDER BY rowid DESC LIMIT 1`).get(user,account,nativeId);
          }
        }
      }
      if(existing && existing.state!=='restored'){m=this.manifest(String(existing.id));if(['isolated','cold'].includes(String(existing.state)))return null;}
      const ids=m?.nativeIds??this.family(account,nativeId),owners=this.owners(account,ids);
      if(!m){
        const paths=this.paths(root,ids),items=paths.map(p=>h.db.prepare('SELECT * FROM storage_items WHERE user_id=? AND locator_json=?').get(user,JSON.stringify({root:`agy:${account}`,path:p})) as StorageItem|undefined);
        if(paths.some(p=>!fs.existsSync(safeStorageMember(root,p))))throw new Error('storage_agy_member_missing');
        if(items.some(item=>!item))throw new Error('storage_agy_inventory_pending');
        const eligible=(item:StorageItem|undefined)=>item&&(h.catalog.due(item)||Boolean(options.prepareOnly&&h.catalog.local24h&&existing?.state==='restored'&&item.current_version&&h.catalog.version(user,item.current_version).restored_at)||Boolean(options.cachePressure&&item.usage_not_before<=h.catalog.now()&&item.last_used_at+(h.catalog.local24h?h.catalog.localHoldMs:15*60_000)<=h.catalog.now()&&item.current_version&&h.catalog.version(user,item.current_version).restored_at));
        if(items.some(i=>!eligible(i)))return null;
        if(options.cachePressure&&!h.catalog.local24h)for(const item of items){if(!item!.current_version||sha256Path(h.source(item!))!==h.catalog.version(user,item!.current_version).sha256)throw new Error('storage_agy_cache_changed');}
        for(const item of items)this.guard(item!,h.source(item!));
        for(const id of ids){const file=safeStorageMember(root,`conversations/${id}.db`);inspectAgyDatabase(file,id);settleStandaloneSqlite(file);}
        const old=existing?.state==='restored'?this.manifest(String(existing.id)):null;
        const unchanged=old && JSON.stringify(old.paths)===JSON.stringify(paths) && JSON.stringify(old.nativeIds)===JSON.stringify(ids)
          && old.rollouts.every(p=>{const item=h.catalog.item(user,p.itemId),v=h.catalog.version(user,p.versionId);return item.current_version===v.id&&sha256Path(h.source(item))===v.sha256;})
          && old.parts.length===1 && hash(encode(this.summary(root).filter(r=>ids.includes(String(r.conversation_id)))))===h.catalog.version(user,old.parts[0].versionId).sha256;
        if(unchanged){
          if(options.prepareOnly)return old.unitId;
          m=old;
          h.db.prepare("UPDATE storage_native_units SET state='verified',last_used_at=?,blocked_reason=NULL WHERE id=?").run(Math.max(Number(existing!.restored_at),...items.map(i=>i!.last_used_at)),m.unitId);
          h.catalog.audit(user,null,null,'native_rewarm_version_reused',0,{unit:m.unitId,engine:'antigravity'});
        }else{
        m={format:'pp-agy-native-unit-v1',engine:'antigravity',instanceId:h.policy.instanceId,userId:user,executorId:'local-host',accountId:account,nativeIds:ids,conversationIds:owners,unitId:crypto.randomUUID(),parts:[],rollouts:[],paths,complete:false,...(options.cachePressure?{cachePressure:true}:{})};
        h.db.prepare("INSERT INTO storage_native_units(id,user_id,conversation_id,created_at,last_used_at,retention_days,state) VALUES(?,?,?,?,?,?,'preparing')")
          .run(m.unitId,user,owners[0]??`orphan:agy:${account}:${ids[0]}`,h.catalog.now(),Math.max(...items.map(i=>i!.last_used_at)),Math.max(...items.map(i=>i!.retention_days)));this.save(m);
        }
      }
      if(!m.complete){
        // Snapshot only these summary rows; the small live shared discovery DB stays local.
        const snapshotRoot=storageRoot(h.catalog,h.roots,user,'native-snapshots'),relative=`${m.unitId}/agy-summary.json`;
        const snapshot=safeStorageMember(snapshotRoot,relative);fs.mkdirSync(path.dirname(snapshot),{recursive:true,mode:0o700});
        if(!fs.existsSync(snapshot))fs.writeFileSync(snapshot,encode(this.summary(root).filter(r=>ids.includes(String(r.conversation_id)))),{flag:'wx',mode:0o600});
        const all=[...m.paths.map(p=>({root:`agy:${account}`,path:p})),{root:'native-snapshots',path:relative}];
        for(const locator of all){
          let item=h.db.prepare('SELECT * FROM storage_items WHERE user_id=? AND locator_json=?').get(user,JSON.stringify(locator)) as StorageItem|undefined;
          item??=h.catalog.enroll({userId:user,scope:'agy-summary',sourceKey:relative,kind:'native-history',locator,name:'agy-summary.json'});
          if([...m.rollouts,...m.parts].some(p=>p.itemId===item!.id))continue;
          const file=safeStorageMember(storageRoot(h.catalog,h.roots,user,locator.root),locator.path);this.guard(item,file);
          const stat=fs.statSync(file);
          // Upload without blocking a foreground launch. Reacquire and recheck
          // the account, usage and all immutable hashes before any eviction.
          release();release=()=>{};
          const data=await h.chunks.archiveFile(user,file,{firstSeenAt:item.enrolled_at});
          release=lockAgyProfile(root);this.assertJobs(account);assertAgyIdle(root);
          if(!options.prepareOnly&&locator.root!=='native-snapshots'&&!h.catalog.due(h.catalog.item(user,item.id))&&!(m.cachePressure&&item.last_used_at+(h.catalog.local24h?h.catalog.localHoldMs:15*60_000)<=h.catalog.now()))throw new Error('storage_agy_used_during_archive');
          const prior=item.current_version?h.catalog.version(user,item.current_version):undefined;
          const v=h.catalog.registerVersion(user,item.id,data);
          if(prior?.restored_at&&(h.catalog.local24h||prior.sha256===v.sha256))h.db.prepare('UPDATE storage_versions SET restored_at=? WHERE id=?').run(prior.restored_at,v.id);
          const manifest:FileManifest={format:'pp-storage-file-v1',userId:user,itemId:item.id,versionId:v.id,name:item.display_name,locator,sha256:data.sha256,bytes:data.bytes,mode:stat.mode&0o777,uid:stat.uid,gid:stat.gid,chunks:data.chunks.map(c=>c.id)};
          h.catalog.verifyVersion(user,v.id,manifest,data.chunks);h.catalog.reference(user,v.id,'native-unit',m.unitId);
          (locator.root==='native-snapshots'?m.parts:m.rollouts).push({itemId:item.id,versionId:v.id});this.save(m);
        }
        for(const member of [...m.rollouts,...m.parts]){const item=h.catalog.item(user,member.itemId);if(sha256Path(h.source(item))!==h.catalog.version(user,member.versionId).sha256)throw new Error('storage_agy_source_changed');}
        if(JSON.stringify(this.paths(root,ids))!==JSON.stringify(m.paths))throw new Error('storage_agy_dependency_set_changed');
        m.complete=true;this.save(m);h.db.prepare("UPDATE storage_native_units SET state='verified',verified_at=? WHERE id=?").run(h.catalog.now(),m.unitId);
      }
      if(options.prepareOnly)return m.unitId;
      // The normal catalogue publisher persists and cloud-verifies the family
      // mapping between passes. Keep every original in place until that proof exists.
      await verifyPortableNative(h,m.unitId,user,String(h.db.prepare('SELECT manifest_sha256 FROM storage_native_units WHERE id=?').get(m.unitId)!.manifest_sha256));
      for(const member of [...m.parts,...m.rollouts])await verifyPortableVersion(h,user,member.versionId);
      // The CLI can have run while uploads or catalogue publication yielded.
      // Reconcile every WAL before moving the first family member; otherwise a
      // changed database could be discovered only after its brain was isolated.
      this.assertJobs(account);assertAgyIdle(root);
      for(const id of ids){const file=safeStorageMember(root,`conversations/${id}.db`);if(fs.existsSync(file))settleStandaloneSqlite(file);}
      if(this.paths(root,ids).some(p=>!m!.paths.includes(p)))throw new Error('storage_agy_dependency_set_changed');
      for(const member of m.rollouts){const item=h.catalog.item(user,member.itemId),v=h.catalog.version(user,member.versionId);
        if(item.current_version!==v.id)throw new Error('storage_agy_version_changed');
        const file=h.source(item);if(fs.existsSync(file)&&sha256Path(file)!==v.sha256)throw new Error('storage_agy_source_changed');
      }
      for(const member of m.rollouts){
        const item=h.catalog.item(user,member.itemId);
        await this.files.archive(user,item.id,{cachePressure:m.cachePressure,expectedVersion:member.versionId});
      }
      h.db.prepare("UPDATE storage_native_units SET state='isolated',isolated_at=COALESCE(isolated_at,?),blocked_reason=NULL WHERE id=?").run(h.catalog.now(),m.unitId);
      h.catalog.audit(user,null,null,'agy_native_isolated',0,{unit:m.unitId,account,nativeIds:ids});h.writeIndex(user,`agy:${account}`);return m.unitId;
    }catch(e){if(m){
      const reason=e instanceof Error?e.message:'storage_agy_archive_failed';
      const stale=/source_changed|dependency_set_changed|used_during_archive|job_active|runtime_active/.test(reason)&&m.paths.every(p=>fs.existsSync(safeStorageMember(root,p)));
      h.db.prepare("UPDATE storage_native_units SET blocked_reason=?,state=CASE WHEN ? THEN 'stale' ELSE state END WHERE id=?").run(reason,stale?1:0,m.unitId);
    }throw e;}
    finally{release();}
  }
  async restore(user:string,unitId:string):Promise<void> {
    const h=this.host,m=this.manifest(unitId,user),root=this.root(m.accountId),release=lockAgyProfile(root);
    try {
      if(!m.complete)throw new Error('storage_agy_unit_incomplete');assertAgyIdle(root);
      h.db.prepare("UPDATE storage_native_units SET state='restoring' WHERE id=?").run(unitId);
      for(const member of [...m.parts,...m.rollouts]){
        const item=h.catalog.item(user,member.itemId);
        if(item.current_version!==member.versionId)throw new Error('storage_agy_version_changed');
        await this.files.restore(user,item.id,'resume');
      }
      for(const id of m.nativeIds)inspectAgyDatabase(safeStorageMember(root,`conversations/${id}.db`),id);
      // Restore missing discovery rows only. Preserve the current shared index and other sessions.
      for(const member of m.parts){const rows=decode(fs.readFileSync(h.source(h.catalog.item(user,member.itemId)),'utf8')) as Record<string,any>[];
        if(!fs.existsSync(safeStorageMember(root,'conversation_summaries.db')))throw new Error('storage_agy_summary_initialization_required');
        const summary=new DatabaseSync(safeStorageMember(root,'conversation_summaries.db'));
        try{summary.exec('BEGIN IMMEDIATE');for(const row of rows){if(!m.nativeIds.includes(row.conversation_id))throw new Error('storage_agy_summary_identity');
          if(!summary.prepare('SELECT 1 FROM conversation_summaries WHERE conversation_id=?').get(row.conversation_id)){
            const cols=Object.keys(row);if(cols.some(c=>!/^[a-z_]+$/.test(c)))throw new Error('storage_agy_summary_schema');
            summary.prepare(`INSERT INTO conversation_summaries(${cols.join(',')}) VALUES(${cols.map(()=>'?').join(',')})`).run(...cols.map(c=>row[c]));
          }}summary.exec('COMMIT');}finally{summary.close();}
      }
      h.db.prepare("UPDATE storage_native_units SET state='restored',restored_at=?,blocked_reason=NULL WHERE id=?").run(h.catalog.now(),unitId);
      h.catalog.audit(user,null,null,'agy_native_restored',0,{unit:unitId,nativeIds:m.nativeIds});
    }finally{release();}
  }
  async resume(user:string,conversationId:string,sessionId:string):Promise<void> {
    const h=this.host,s=h.db.prepare(`SELECT s.* FROM agent_engine_sessions s JOIN conversations c ON c.id=s.conversation_id WHERE s.id=? AND c.user_id=? AND c.id=? AND c.deleted_at IS NULL AND s.engine_id='antigravity' AND s.executor_id='local-host'`).get(sessionId,user,conversationId);
    if(!s?.native_id||user!==h.roots.hostUserId)throw new Error('storage_agy_session_owner');
    const row=h.db.prepare(`SELECT id,state FROM storage_native_units WHERE user_id=? AND json_extract(manifest_json,'$.accountId')=? AND json_extract(manifest_json,'$.format')='pp-agy-native-unit-v1'
      AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.nativeIds') WHERE value=?) AND state!='stale' ORDER BY rowid DESC LIMIT 1`).get(user,s.account_id,s.native_id);
    if(row && !['restored','preparing'].includes(String(row.state)))await this.restore(user,String(row.id));
    const root=this.root(String(s.account_id));inspectAgyDatabase(safeStorageMember(root,`conversations/${s.native_id}.db`),String(s.native_id));
    for(const item of h.catalog.linked(user,'agy-native',`${s.account_id}:${s.native_id}`))h.catalog.touch(user,item.id,'resume');
  }
  async prepareFinal(unitId:string):Promise<void>{
    const h=this.host,m=this.manifest(unitId),release=lockAgyProfile(this.root(m.accountId));
    try{this.assertJobs(m.accountId);assertAgyIdle(this.root(m.accountId));
      for(const member of m.parts){const item=h.catalog.item(m.userId,member.itemId);
        if(fs.existsSync(h.source(item)))await this.files.archive(m.userId,item.id,{expectedVersion:member.versionId});}
    }finally{release();}
  }
  async purge(unitId:string,beforeRelease:()=>void=()=>{}):Promise<number>{
    const h=this.host,m=this.manifest(unitId),row=h.db.prepare('SELECT * FROM storage_native_units WHERE id=?').get(unitId)!;
    if(!m.complete||!row.isolated_at||(h.catalog.local24h?Math.max(Number(row.verified_at),Number(row.last_used_at),Number(row.restored_at??0))+h.catalog.localHoldMs:Number(row.isolated_at)+3*STORAGE_DAY)>h.catalog.now())throw new Error('storage_replica_in_grace');
    await verifyPortableNative(h,unitId,m.userId,String(row.manifest_sha256));
    for(const member of [...m.parts,...m.rollouts])await verifyVersionPresent(h,m.userId,member.versionId);
    const root=this.root(m.accountId),release=lockAgyProfile(root);let bytes=0;
    try {this.assertJobs(m.accountId);assertAgyIdle(root);beforeRelease();
      for(const p of [...m.parts,...m.rollouts])assertFinalProof(h.catalog,m.userId,p.versionId);
      if(h.catalog.local24h&&m.parts.some(p=>fs.existsSync(h.source(h.catalog.item(m.userId,p.itemId)))))throw new Error('storage_agy_final_staging_required');
      if(h.catalog.local24h)for(const member of [...m.parts,...m.rollouts])for(const r of h.db.prepare('SELECT * FROM storage_replicas WHERE version_id=? AND released_at IS NULL').all(member.versionId))this.files.checkPurge(r as StorageReplica);
      for(const member of (h.catalog.local24h?[...m.parts,...m.rollouts]:m.rollouts))for(const replica of h.db.prepare('SELECT * FROM storage_replicas WHERE version_id=? AND released_at IS NULL').all(member.versionId))bytes+=this.files.purge(replica as any);
      if(row.state!=='restored')h.db.prepare("UPDATE storage_native_units SET state='cold',removed_at=?,blocked_reason=NULL WHERE id=?").run(h.catalog.now(),unitId);
      return bytes;
    }finally{release();}
  }
}
