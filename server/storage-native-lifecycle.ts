import {assertFinalProof} from './storage-final-proof.js';
import { LEGACY_CHUNK_BYTES } from './storage-chunk-layout.js';
import {nativeOwnership} from './storage-native-ownership.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {SQLInputValue} from 'node:sqlite';
import {StorageCatalog,type StorageChunk,type StorageItem} from './storage-catalog.js';
import {StorageChunkStore,sha256Path} from './storage-chunks.js';
import {StorageFileLifecycle,safeStorageMember,assertFileNotOpen,type FileManifest} from './storage-file-lifecycle.js';
import {storageRoot,type StorageRoots} from './storage-inventory.js';
import {STORAGE_DAY} from './storage-lifecycle-policy.js';
import {acquireCodexLifecycleLock,assertNoUnmanagedCodexRuntime} from './codex-lifecycle-lock.js';
import {collectConversationLineage,readLineageInventory,mutateThreadIndex,validateRestoredLineage,indexPathKind,type ThreadLineage,type LineageInventory} from './conversation-lineage.js';
import type {ColdManifest} from './conversation-cold-storage.js';
import {nativeHistoryDefinition,nativeHistoryDigests,refreshPreparingHistory,snapshotNativeHistoryPage,removeNativeHistoryParts,restoreNativeHistoryPage,
  type NativeHistoryDefinition,type NativeHistoryDigest,type NativeHistoryPage} from './storage-native-partitions.js';

type NativeUnit={id:string;user_id:string;conversation_id:string;created_at:number;last_used_at:number;retention_days:number;
  manifest_json:string|null;manifest_sha256:string|null;verified_at:number|null;isolated_at:number|null;removed_at:number|null;restored_at:number|null;state:string};
type Member={itemId:string;versionId:string};
type Part=Member & NativeHistoryPage;
type UnitManifest={format:'pp-native-unit-v1';userId:string;conversationId:string;unitId:string;lineage:ThreadLineage;
  history:NativeHistoryDefinition|null;digests:Record<string,NativeHistoryDigest>;parts:Part[];rollouts:Member[];complete:boolean;cachePressure?:boolean};
const digest=(m:UnitManifest)=>crypto.createHash('sha256').update(JSON.stringify(m)).digest('hex');

/** A restored generation is historical once the same family is archived again.
 * Return the exact successor rather than silently claiming its files are hot. */
export function nativeUnitSuccessor(catalog:StorageCatalog,userId:string,unitId:string):string|null{
  const row=catalog.db.prepare(`SELECT newer.id FROM storage_native_units older JOIN storage_native_units newer
    ON newer.user_id=older.user_id AND newer.rowid>older.rowid
    WHERE older.id=? AND older.user_id=? AND older.state='restored'
      AND newer.state IN ('verified','isolating','isolated','evicting','cold','restoring','restored')
      AND (EXISTS(SELECT 1 FROM json_each(older.manifest_json,'$.lineage.threads') a
        JOIN json_each(newer.manifest_json,'$.lineage.threads') b ON json_extract(a.value,'$.id')=json_extract(b.value,'$.id'))
       OR (json_extract(older.manifest_json,'$.format')='pp-agy-native-unit-v1'
        AND json_extract(newer.manifest_json,'$.format')='pp-agy-native-unit-v1'
        AND json_extract(newer.manifest_json,'$.accountId')=json_extract(older.manifest_json,'$.accountId')
        AND EXISTS(SELECT 1 FROM json_each(older.manifest_json,'$.nativeIds') a JOIN json_each(newer.manifest_json,'$.nativeIds') b ON a.value=b.value)))
    ORDER BY newer.rowid DESC LIMIT 1`).get(unitId,userId);
  return row?String(row.id):null;
}

/** A conversation may contain several historical engine sessions. Resuming
 * one connected parent/child family must not warm unrelated old sessions. */
export function nativeFamily(lineage:ThreadLineage,threadId:string):ThreadLineage{
  const nodes=new Map(lineage.threads.map(t=>[t.id,t]));let root=nodes.get(threadId);
  if(!root)throw new Error('native_family_thread_missing');
  const ancestors=new Set<string>();
  while(root.parentId && nodes.has(root.parentId)){
    if(ancestors.has(root.id))throw new Error('native_family_cycle');ancestors.add(root.id);root=nodes.get(root.parentId)!;
  }
  const ids=new Set<string>();const visit=(id:string)=>{if(ids.has(id))return;ids.add(id);for(const n of nodes.values())if(n.parentId===id)visit(n.id);};visit(root.id);
  const tables=Object.fromEntries(Object.entries(lineage.index.tables).map(([table,rows])=>[table,rows.filter(row=>table==='threads'?ids.has(String(row.id)):
    table==='thread_sections'?(lineage.index.tables.threads??[]).some(t=>ids.has(String(t.id))&&t.thread_section_id===row.id):
    table==='thread_spawn_edges'?ids.has(String(row.parent_thread_id))&&ids.has(String(row.child_thread_id)):ids.has(String(row.thread_id)))]));
  return {...lineage,roots:lineage.roots.filter(id=>ids.has(id)),threads:lineage.threads.filter(t=>ids.has(t.id)),index:{tables,
    originalPaths:lineage.index.originalPaths?Object.fromEntries(Object.entries(lineage.index.originalPaths).filter(([id])=>ids.has(id))):undefined}};
}

/** Validate the requested connected family, without allowing a missing rollout
 * from an unrelated historical session to block this family's real material. */
export function collectNativeFamily(catalog:StorageCatalog,scope:Parameters<typeof collectConversationLineage>[1],requested:string,
  archivedPaths:string[],inventory:LineageInventory,references:Map<string,Set<string>>){
  const all=collectConversationLineage(catalog.db,scope,archivedPaths,inventory,references);
  const ids=new Set(nativeFamily(all.lineage,requested).threads.map(t=>t.id));
  const scoped=new Map([...references].map(([id,owners])=>[id,new Set([...owners].filter(owner=>owner!==scope.conversationId||ids.has(id)))]));
  const result=collectConversationLineage(catalog.db,scope,archivedPaths,inventory,scoped);
  for(const thread of result.lineage.threads){
    if(thread.paths.length)continue;
    const row=result.lineage.index.tables.threads?.find(r=>r.id===thread.id);if(!row)continue;
    // An actual native index row identifies an exact, already verified member.
    // Filenames alone never establish thread identity or parent relationships.
    const matches=archivedPaths.filter(relative=>indexPathKind(scope,row.rollout_path,relative));
    if(matches.length===1){
      thread.paths=matches;
      if(indexPathKind(scope,row.rollout_path,matches[0])==='legacy')row.rollout_path=path.join(scope.codexHome,matches[0]);
    }else if(matches.length>1)result.reasons.push('lineage_duplicate_rollout');
  }
  return result;
}

/** v1/v2 stored original rollout files, not an index/lineage snapshot. A fully
 * converted, dormant single-thread archive is already covered; do not create a
 * fictitious empty native unit, invent lineage, or download it again. */
export function verifiedLegacyNativeOnly(catalog:StorageCatalog,old:ColdManifest,generation:number,home:string,engineVersion:string,
  result:ReturnType<typeof collectConversationLineage>,requested:string):boolean{
  if(old.lineage || old.threadId!==requested || result.reasons.length || result.lineage.threads.length!==1
    || result.rollouts.length || result.lineage.index.tables.threads?.length)return false;
  const imported=catalog.db.prepare(`SELECT 1 FROM storage_legacy_imports i JOIN conversation_storage s ON s.conversation_id=i.subject_id
    AND s.generation=i.generation AND s.archive_sha256=i.archive_sha256 AND s.manifest_sha256=i.manifest_sha256
    WHERE i.kind='conversation' AND i.subject_id=? AND i.generation=? AND i.user_id=? AND i.verified_at IS NOT NULL`)
    .get(old.conversationId,generation,old.userId);
  if(!imported)throw new Error('legacy_native_import_required');
  const entries=old.entries.filter(e=>e.root==='codexHome');if(!entries.length)return false;
  for(const entry of entries){
    const member=catalog.db.prepare(`SELECT v.*,i.locator_json FROM storage_legacy_members m JOIN storage_versions v ON v.id=m.version_id AND v.user_id=m.user_id
      JOIN storage_items i ON i.id=m.item_id AND i.user_id=m.user_id WHERE m.kind='conversation' AND m.subject_id=? AND m.generation=? AND m.user_id=? AND m.member=?`)
      .get(old.conversationId,generation,old.userId,`${entry.kind}/${entry.relativePath}`);
    if(!member?.verified_at || member.sha256!==entry.sha256 || member.logical_bytes!==entry.size
      || member.locator_json!==JSON.stringify({root:'native',path:entry.relativePath}))throw new Error('legacy_native_member_mapping_required');
    if(fs.existsSync(safeStorageMember(home,entry.relativePath)))return false;
  }
  const history=nativeHistoryDefinition(home,{userId:old.userId,threadIds:[requested],engineVersion});
  if(history && Object.values(nativeHistoryDigests(home,history)).some(d=>d.rows>0))return false;
  return true;
}

/** Legacy manifests without a lineage snapshot can restore their exact old
 * rollout, but cannot supply invented thread-index/history rows. */
export function legacyNativeRolloutPaths(old:ColdManifest,requested:string):Set<string>{
  if(old.lineage || old.threadId!==requested)throw new Error('storage_native_legacy_thread_unavailable');
  const entries=old.entries.filter(e=>e.root==='codexHome');
  if(!entries.length || entries.some(e=>e.kind!=='rollout'))throw new Error('storage_native_legacy_members_invalid');
  return new Set(entries.map(e=>e.relativePath));
}

export function validateLegacyNativeRollouts(home:string,requested:string,paths:Set<string>):void{
  const inventory=readLineageInventory(home),found=inventory.rollouts.filter(r=>paths.has(r.relativePath));
  if(found.length!==paths.size || found.length!==1 || found.some(r=>r.id!==requested||r.parentId!==null)
    || inventory.problems.has(requested))throw new Error('storage_native_legacy_metadata_mismatch');
}

/** Cloud uploads happen outside the Home lock. Only bounded snapshot reads,
 * the final comparison, isolation and consistent restoration hold that lock. */
export class StorageNativeLifecycle {
  readonly files:StorageFileLifecycle;
  beforeIsolation?:(id:string,user:string,manifest:string)=>Promise<void>;
  constructor(readonly catalog:StorageCatalog,readonly chunks:StorageChunkStore,readonly roots:StorageRoots,readonly isolationRoot:string,
    readonly guardItem:(item:StorageItem,file:string)=>void){
    this.files=new StorageFileLifecycle(catalog,chunks,isolationRoot,(u,r)=>storageRoot(catalog,roots,u,r),guardItem);
  }
  private home(userId:string){return storageRoot(this.catalog,this.roots,userId,'native');}
  private save(unit:NativeUnit,m:UnitManifest):void{
    this.catalog.db.prepare('UPDATE storage_native_units SET manifest_json=?,manifest_sha256=? WHERE id=?').run(JSON.stringify(m),digest(m),unit.id);
  }
  private manifest(unit:NativeUnit,verified=true):UnitManifest{
    const m=JSON.parse(unit.manifest_json??'null') as UnitManifest;
    if(!m || m.format!=='pp-native-unit-v1' || m.userId!==unit.user_id || m.conversationId!==unit.conversation_id || m.unitId!==unit.id
      || digest(m)!==unit.manifest_sha256 || verified && (!unit.verified_at || !m.complete))throw new Error('native_unit_unverified');
    return m;
  }
  private locked(home:string,files:string[]=[]):()=>void{
    const release=acquireCodexLifecycleLock(home);
    try{assertNoUnmanagedCodexRuntime(home,[...files,path.join(home,'thread_history_1.sqlite'),path.join(home,'state_5.sqlite')]);return release;}
    catch(e){release();throw e;}
  }
  private async prepareFile(unit:NativeUnit,file:string,locator:{root:string;path:string},name:string):Promise<Member>{
    const item=this.catalog.enroll({userId:unit.user_id,scope:'native-unit',sourceKey:JSON.stringify(locator),kind:'native-history',locator,name,
      trustedUsedAt:unit.last_used_at,timeBasis:'native-thread-business-time',recoveryDependency:unit.retention_days===60});
    this.catalog.link(unit.user_id,item.id,'native-conversation',unit.conversation_id);
    const prior=item.current_version?this.catalog.version(unit.user_id,item.current_version):null;
    this.guardItem(item,file);const stat=fs.statSync(file);
    if(this.catalog.immediate && prior?.verified_at && stat.size===prior.logical_bytes && sha256Path(file)===prior.sha256){
      this.catalog.reference(unit.user_id,prior.id,'native-unit',unit.id);
      return {itemId:item.id,versionId:prior.id};
    }
    const data=await this.chunks.archiveFile(unit.user_id,file,{firstSeenAt:item.enrolled_at});
    const v=this.catalog.registerVersion(unit.user_id,item.id,data);
    const m:FileManifest={format:'pp-storage-file-v1',userId:unit.user_id,itemId:item.id,versionId:v.id,name,locator,
      sha256:data.sha256,bytes:data.bytes,mode:stat.mode&0o777,uid:stat.uid,gid:stat.gid,chunks:data.chunks.map(c=>c.id)};
    this.catalog.verifyVersion(unit.user_id,v.id,m,data.chunks);this.catalog.reference(unit.user_id,v.id,'native-unit',unit.id);
    if(prior?.restored_at && (this.catalog.local24h || prior.sha256===v.sha256 && prior.logical_bytes===v.logical_bytes))
      this.catalog.db.prepare('UPDATE storage_versions SET restored_at=? WHERE id=?').run(prior.restored_at,v.id);
    return {itemId:item.id,versionId:v.id};
  }
  async archive(conversationId:string,engineVersion:string,threadId?:string,orphan?:{userId:string;executor:string},inventoryOverride?:LineageInventory,options:{cachePressure?:boolean;prepareOnly?:boolean}={}):Promise<string|null>{
    const c=orphan?{user_id:orphan.userId,executor_id:orphan.executor,codex_thread_id:threadId,last_active_at:null}:this.catalog.db.prepare(`SELECT c.*,p.executor_id FROM conversations c JOIN projects p ON p.id=c.project_id
      WHERE c.id=? AND c.deleted_at IS NULL`).get(conversationId);
    if(!c || !['local-host','tenant-local'].includes(String(c.executor_id)))return null;
    if(orphan && conversationId!==`orphan:${orphan.userId}:${threadId}`)throw new Error('native_orphan_scope_invalid');
    const requested=threadId??String(c.codex_thread_id??'');if(!requested)return null;
    const userId=String(c.user_id),home=this.home(userId);
    let unit=this.catalog.db.prepare(`SELECT * FROM storage_native_units WHERE conversation_id=? AND (state IN ('preparing','verified','isolating','isolated','evicting','cold') OR (? AND state='restored'))
      AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.lineage.threads') t WHERE json_extract(t.value,'$.id')=?) ORDER BY created_at DESC LIMIT 1`).get(conversationId,this.catalog.local24h?1:0,requested) as NativeUnit|undefined;
    if(unit && unit.user_id!==userId)throw new Error('native_unit_owner_mismatch');
    if(unit?.state==='restored')unit=undefined;
    if(unit && ['isolated','evicting','cold'].includes(unit.state))return unit.id;
    if(unit?.state==='verified' && this.catalog.local24h){
      const prepared=this.manifest(unit),unlock=this.locked(home);
      try{
        const present=prepared.rollouts.every(p=>fs.existsSync(safeStorageMember(home,JSON.parse(this.catalog.item(userId,p.itemId).locator_json).path)));
        let indexChanged=false;
        if(present)try{mutateThreadIndex(home,prepared.lineage.index,'check');}catch(e){
          if((e as Error).message!=='codex_index_changed')throw e;indexChanged=true;
        }
        const changed=present && (indexChanged || prepared.history && JSON.stringify(nativeHistoryDigests(home,prepared.history))!==JSON.stringify(prepared.digests)
          || prepared.rollouts.some(p=>{const i=this.catalog.item(userId,p.itemId);return sha256Path(safeStorageMember(home,JSON.parse(i.locator_json).path))!==this.catalog.version(userId,p.versionId).sha256;}));
        if(changed){
          this.catalog.db.prepare("UPDATE storage_native_units SET state='stale',blocked_reason='native_preparation_changed' WHERE id=?").run(unit.id);
          this.catalog.audit(userId,null,null,'native_preparation_superseded',0,{unit:unit.id,originalsRetained:true});unit=undefined;
        }
      }finally{unlock();}
    }
    let m:UnitManifest;
    if(unit){
      m=this.manifest(unit,false);
      if(unit.state==='preparing' && !unit.verified_at && !unit.isolated_at && !unit.removed_at && !m.complete && m.history){
        const unlock=this.locked(home);
        try{
          const updated=refreshPreparingHistory(home,m.history,m.digests,{userId,threadIds:m.lineage.threads.map(t=>t.id),engineVersion});
          if(updated){
            // Never append new-schema pages to old cursors. Prior versions
            // remain referenced, and verified rollouts are retained by ID.
            const old=unit,next={...m,history:updated.history,digests:updated.digests,parts:[]};
            this.catalog.transaction(()=>{
              const result=this.catalog.db.prepare(`UPDATE storage_native_units SET manifest_json=?,manifest_sha256=?
                WHERE id=? AND user_id=? AND state='preparing' AND verified_at IS NULL AND manifest_sha256=?`)
                .run(JSON.stringify(next),digest(next),old.id,userId,old.manifest_sha256);
              if(!result.changes)throw new Error('native_unit_preparation_changed');
              this.catalog.audit(userId,null,null,'native_history_preparation_refreshed',0,
                {unit:old.id,priorManifest:old.manifest_sha256,priorPages:m.parts.length,migration:updated.history.schema.some(s=>s.name==='thread_history_projection_state' && s.sql.includes('items_revision'))?11:10,schema:updated.history.schemaSha256});
            });
            m=next;
          }
        }finally{unlock();}
      }
    }
    else{
      const release=this.locked(home);
      try{
        const archivedPaths=this.catalog.linked(userId,'native-conversation',conversationId)
          .filter(i=>i.current_version && this.catalog.version(userId,i.current_version).verified_at).map(i=>String(JSON.parse(i.locator_json).path));
        const inventory=inventoryOverride??readLineageInventory(home),ownership=nativeOwnership(this.catalog.db,userId,String(c.executor_id),inventory);
        if(orphan){if(!ownership.orphanRoots.includes(requested))throw new Error('native_orphan_owner_changed');ownership.references.set(requested,new Set([conversationId]));}
        let result=collectNativeFamily(this.catalog,{conversationId,userId,executorId:String(c.executor_id),codexHome:home},requested,archivedPaths,inventory,ownership.references);
        const legacy=this.catalog.db.prepare('SELECT * FROM conversation_storage WHERE conversation_id=?').get(conversationId);
        const completeFamily=result.reasons.length===0 && result.lineage.threads.length>0 && result.lineage.threads.every(t=>t.paths.length>0);
        if(legacy?.manifest_json && !completeFamily && (legacy.state!=='local' || result.reasons.includes('lineage_rollout_missing'))){
          if(result.reasons.some(r=>r!=='lineage_rollout_missing'))throw new Error(`native_unit_blocked:${result.reasons.join(',')}`);
          const text=String(legacy.manifest_json),old=JSON.parse(text) as ColdManifest;
          if(crypto.createHash('sha256').update(text).digest('hex')!==legacy.manifest_sha256 || old.userId!==userId || old.conversationId!==conversationId
            || old.generation!==legacy.generation)throw new Error('legacy_native_lineage_requires_repair');
          if(!this.catalog.db.prepare(`SELECT 1 FROM storage_legacy_imports WHERE kind='conversation' AND subject_id=? AND generation=? AND user_id=?
            AND archive_sha256=? AND manifest_sha256=? AND verified_at IS NOT NULL`).get(conversationId,legacy.generation!,userId,legacy.archive_sha256!,legacy.manifest_sha256!))throw new Error('legacy_native_import_required');
          if(verifiedLegacyNativeOnly(this.catalog,old,Number(legacy.generation),home,engineVersion,result,requested))return null;
          if(!old.lineage || old.lineage.userId!==userId || old.lineage.codexHome!==home || old.lineage.executorId!==c.executor_id)throw new Error('legacy_native_lineage_requires_repair');
          if(!this.catalog.db.prepare("SELECT 1 FROM storage_legacy_imports WHERE kind='conversation' AND subject_id=? AND generation=? AND verified_at IS NOT NULL").get(conversationId,legacy.generation!))throw new Error('legacy_native_import_required');
          result={...result,lineage:old.lineage,reasons:[],rollouts:[]};
        }
        result.lineage=nativeFamily(result.lineage,requested);
        const familyIds=new Set(result.lineage.threads.map(t=>t.id));result.rollouts=result.rollouts.filter(r=>familyIds.has(r.id));
        if(result.reasons.length)throw new Error(`native_unit_blocked:${result.reasons.join(',')}`);
        if(!result.lineage.threads.length)return null;
        if(result.lineage.threads.some(t=>!t.paths.length))throw new Error('native_unit_blocked:lineage_rollout_missing');
        const checkpoint=Boolean(this.catalog.db.prepare('SELECT 1 FROM job_recovery_checkpoints cp JOIN jobs j ON j.id=cp.job_id WHERE j.conversation_id=?').get(conversationId));
        const retention=checkpoint || orphan?60:15;
        const times=result.rollouts.map(r=>fs.statSync(safeStorageMember(home,r.relativePath)).mtimeMs);
        for(const thread of result.lineage.threads)for(const relative of thread.paths){
          const used=this.catalog.db.prepare('SELECT last_used_at FROM storage_items WHERE user_id=? AND locator_json=?')
            .get(userId,JSON.stringify({root:'native',path:relative}));
          if(used)times.push(Number(used.last_used_at));
        }
        for(const r of result.lineage.index.tables.threads??[]){const v=Number(r.updated_at);if(Number.isFinite(v)&&v>0)times.push(v<1e12?v*1000:v);}
        let known=times.length?Math.floor(Math.max(...times)):Date.parse(String(c.last_active_at));
        if(!Number.isFinite(known)){
          const key=`native-unknown-time:${userId}:${requested}`,prior=this.catalog.db.prepare('SELECT updated_at FROM storage_scan_state WHERE name=?').get(key);
          known=prior?Number(prior.updated_at):this.catalog.now();
          this.catalog.db.prepare('INSERT OR IGNORE INTO storage_scan_state VALUES(?,?,?)').run(key,JSON.stringify({timeBasis:'migration-t0-unknown-access'}),known);
        }
        const previous=this.catalog.local24h?this.catalog.db.prepare(`SELECT * FROM storage_native_units WHERE user_id=? AND state='restored'
          AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.lineage.threads') t WHERE json_extract(t.value,'$.id')=?) ORDER BY created_at DESC LIMIT 1`).get(userId,requested) as NativeUnit|undefined:undefined;
        if(previous)known=Math.max(known,previous.restored_at??0);
        // Some legacy restores predate native units. Only a fully imported
        // family may skip first admission. New relatives keep normal retention.
        const legacyWarm=this.catalog.immediate && !previous && result.lineage.threads.every(t=>t.paths.every(relative=>
          this.catalog.db.prepare(`SELECT 1 FROM storage_items i JOIN storage_legacy_members l ON l.item_id=i.id
            AND l.user_id=i.user_id AND l.version_id=i.current_version JOIN storage_legacy_imports x ON x.subject_id=l.subject_id
            AND x.generation=l.generation AND x.user_id=l.user_id AND x.kind=l.kind
            WHERE l.kind='conversation' AND l.subject_id=? AND i.user_id=? AND i.locator_json=? AND x.verified_at IS NOT NULL`)
            .get(conversationId,userId,JSON.stringify({root:'native',path:relative}))));
        if(!legacyWarm && !(options.prepareOnly&&previous) && known+(previous?this.catalog.localHoldMs:options.cachePressure?15*60_000:retention*STORAGE_DAY)>this.catalog.now())return null;
        const id=crypto.randomUUID(),history=nativeHistoryDefinition(home,{userId,threadIds:result.lineage.threads.map(t=>t.id),engineVersion});
        const digests=history?nativeHistoryDigests(home,history):{};
        if(options.cachePressure && !this.catalog.local24h){
          const previous=this.catalog.db.prepare(`SELECT * FROM storage_native_units WHERE user_id=? AND state='restored'
            AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.lineage.threads') t WHERE json_extract(t.value,'$.id')=?) ORDER BY created_at DESC LIMIT 1`).get(userId,requested) as NativeUnit|undefined;
          if(!previous)throw new Error('storage_native_cache_provenance_missing');
          const old=this.manifest(previous);
          if(JSON.stringify(old.digests)!==JSON.stringify(digests) || JSON.stringify(old.lineage.threads.map(t=>t.id).sort())!==JSON.stringify(result.lineage.threads.map(t=>t.id).sort()))throw new Error('storage_native_cache_changed');
          for(const member of old.rollouts){
            const item=this.catalog.item(userId,member.itemId),version=this.catalog.version(userId,member.versionId);
            if(!item.current_version || this.catalog.version(userId,item.current_version).sha256!==version.sha256
              || sha256Path(safeStorageMember(home,JSON.parse(item.locator_json).path))!==version.sha256)throw new Error('storage_native_cache_changed');
          }
        }
        const old=previous?this.manifest(previous):null;
        const unchanged=old && JSON.stringify(old.digests)===JSON.stringify(digests)
          && JSON.stringify(old.lineage.index.tables)===JSON.stringify(result.lineage.index.tables)
          && JSON.stringify(old.lineage.threads)===JSON.stringify(result.lineage.threads)
          && old.rollouts.every(member=>{const item=this.catalog.item(userId,member.itemId),v=this.catalog.version(userId,member.versionId);
            return item.current_version===v.id && fs.existsSync(safeStorageMember(home,JSON.parse(item.locator_json).path))
              && sha256Path(safeStorageMember(home,JSON.parse(item.locator_json).path))===v.sha256;});
        if(unchanged && previous){
          if(options.prepareOnly)return previous.id;
          unit=previous;m=old;
          this.catalog.db.prepare("UPDATE storage_native_units SET state='verified',last_used_at=?,blocked_reason=NULL WHERE id=?").run(known,unit.id);
          unit={...unit,state:'verified',last_used_at:known};
          this.catalog.audit(userId,null,null,'native_rewarm_version_reused',0,{unit:unit.id,lastUsedAt:known});
        }else{
        m={format:'pp-native-unit-v1',userId,conversationId,unitId:id,lineage:result.lineage,history,
          digests,parts:[],rollouts:[],complete:false,...(options.cachePressure?{cachePressure:true}:{})};
        this.catalog.db.prepare(`INSERT INTO storage_native_units(id,user_id,conversation_id,created_at,last_used_at,retention_days,state)
          VALUES(?,?,?,?,?,?,'preparing')`).run(id,userId,conversationId,this.catalog.now(),known,retention);
        unit=this.catalog.db.prepare('SELECT * FROM storage_native_units WHERE id=?').get(id) as NativeUnit;this.save(unit,m);
        }
      }finally{release();}
    }
    try{
      if(!unit.verified_at){
        const rollouts=m.lineage.threads.flatMap(t=>t.paths);
        for(let n=m.rollouts.length;n<rollouts.length;n++){
          const relative=rollouts[n],source=safeStorageMember(home,relative);
          let member:Member;
          if(fs.existsSync(source))member=await this.prepareFile(unit,source,{root:'native',path:relative},path.basename(relative));
          else{
            const item=this.catalog.linked(userId,'native-conversation',conversationId).find(i=>i.locator_json===JSON.stringify({root:'native',path:relative}));
            if(!item?.current_version || !this.catalog.version(userId,item.current_version).verified_at)throw new Error('native_rollout_archive_missing');
            member={itemId:item.id,versionId:item.current_version};this.catalog.reference(userId,member.versionId,'native-unit',unit.id);
          }
          m.rollouts.push(member);this.save(unit,m);
        }
        if(m.history){
          for(const table of m.history.tables){
            let previous=m.parts.filter(p=>p.table===table).at(-1),cursor:SQLInputValue[]|null=previous?.cursor??null;
            while(!previous?.done){
              this.chunks.checkBudget();const relative=`${unit.id}/${table}-${m.parts.length}.jsonl`;
              const directory=storageRoot(this.catalog,this.roots,userId,'native-snapshots');fs.mkdirSync(directory,{recursive:true,mode:0o700});
              const file=safeStorageMember(directory,relative);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
              // A failed upload keeps its immutable chunk upload identity. The
              // snapshot can be recreated only after rechecking native hashes.
              if(fs.existsSync(file))fs.unlinkSync(file);
              let page:NativeHistoryPage;const release=this.locked(home);
              try{page=snapshotNativeHistoryPage(home,m.history,table,cursor,file,Math.min(this.chunks.policy.chunkBytes,LEGACY_CHUNK_BYTES));}finally{release();}
              try{
                const member=await this.prepareFile(unit,file,{root:'native-snapshots',path:relative},path.basename(relative));
                const part={...page,...member};m.parts.push(part);this.save(unit,m);previous=part;cursor=page.cursor;
                this.catalog.db.prepare("UPDATE storage_versions SET state='cold' WHERE id=?").run(member.versionId);
              }finally{fs.unlinkSync(file);}
            }
          }
        }
        const release=this.locked(home);
        try{
          if(m.history && JSON.stringify(nativeHistoryDigests(home,m.history))!==JSON.stringify(m.digests))throw new Error('native_unit_source_changed');
          for(const member of m.rollouts){const item=this.catalog.item(userId,member.itemId),v=this.catalog.version(userId,member.versionId);
            const source=safeStorageMember(home,JSON.parse(item.locator_json).path);
            if(fs.existsSync(source) && sha256Path(source)!==v.sha256)throw new Error('native_unit_source_changed');}
          mutateThreadIndex(home,m.lineage.index,'check');
          m.complete=true;this.save(unit,m);
          this.catalog.db.prepare("UPDATE storage_native_units SET state='verified',verified_at=? WHERE id=?").run(this.catalog.now(),unit.id);
        }finally{release();}
      }
      if(options.prepareOnly)return unit.id;
      if(this.catalog.local24h){
        const lastUsed=Math.max(unit.last_used_at,...m.rollouts.map(p=>this.catalog.item(userId,p.itemId).last_used_at));
        if(lastUsed!==unit.last_used_at){this.catalog.db.prepare('UPDATE storage_native_units SET last_used_at=? WHERE id=?').run(lastUsed,unit.id);unit={...unit,last_used_at:lastUsed};}
      }
      if(this.beforeIsolation){
        const published=this.catalog.db.prepare('SELECT manifest_sha256 FROM storage_native_units WHERE id=? AND user_id=?').get(unit.id,userId);
        await this.beforeIsolation(unit.id,userId,String(published?.manifest_sha256));
      }
      // All bytes and the history/index unit are verified before the first
      // rollout is moved. Reused chunks make this phase local and bounded.
      const release=this.locked(home);
      try{
        this.catalog.db.prepare("UPDATE storage_native_units SET state='isolating' WHERE id=?").run(unit.id);
        for(const member of m.rollouts){const item=this.catalog.item(userId,member.itemId);
          if(fs.existsSync(safeStorageMember(home,JSON.parse(item.locator_json).path)))await this.files.archive(userId,member.itemId,{cachePressure:m.cachePressure,expectedVersion:member.versionId});}
        this.catalog.db.prepare("UPDATE storage_native_units SET state='isolated',isolated_at=COALESCE(isolated_at,?),blocked_reason=NULL WHERE id=?").run(this.catalog.now(),unit.id);
      }finally{release();}
      this.catalog.audit(userId,null,null,'native_unit_isolated',0,{unit:unit.id,threads:m.lineage.threads.length});return unit.id;
    }catch(e){
      const reason=e instanceof Error?e.message:'native_unit_failed';
      this.catalog.db.prepare("UPDATE storage_native_units SET blocked_reason=?,state=CASE WHEN ?='native_unit_source_changed' THEN 'stale' ELSE state END WHERE id=?").run(reason,reason,unit.id);
      throw e;
    }
  }
  /** A verified old generation can have new projection fields even while
   * isolated. Preserve the original page references, upload only changed
   * tables, then compare-and-swap the complete mapping. The final queue
   * must publish and prove this new mapping before any local deletion. */
  async refreshIsolatedHistory(id:string,userId:string,available:()=>void):Promise<boolean>{
    const unit=this.catalog.db.prepare("SELECT * FROM storage_native_units WHERE id=? AND user_id=? AND state IN ('isolated','evicting')").get(id,userId) as NativeUnit|undefined;
    if(!unit)return false;
    const m=this.manifest(unit),home=this.home(userId);
    if(!m.history)return false;
    const inspect=()=>{
      const unlock=this.locked(home);
      try{
        return refreshPreparingHistory(home,m.history!,m.digests,{userId,threadIds:m.lineage.threads.map(t=>t.id),engineVersion:process.env.STORAGE_ENGINE_VERSION||'unknown'});
      }finally{unlock();}
    };
    const update=inspect();
    if(!update?.populated)return false;
    const {history,digests}=update;
    const parts:Part[]=[];
    for(const table of history.tables){
      if(digests[table].sha256===m.digests[table].sha256){
        parts.push(...m.parts.filter(p=>p.table===table));continue;
      }
      let cursor:SQLInputValue[]|null=null,rows=0;
      const sum=crypto.createHash('sha256');
      for(let n=0;;n++){
        available();this.chunks.checkBudget();
        const relative=`${unit.id}/upgrade-${digests[table].sha256}-${table}-${n}.jsonl`;
        const directory=storageRoot(this.catalog,this.roots,userId,'native-snapshots');
        fs.mkdirSync(directory,{recursive:true,mode:0o700});
        const file=safeStorageMember(directory,relative);
        fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
        const unlock=this.locked(home);
        let page:NativeHistoryPage;
        try{
          if(fs.existsSync(file))fs.unlinkSync(file);
          page=snapshotNativeHistoryPage(home,history,table,cursor,file,Math.min(this.chunks.policy.chunkBytes,LEGACY_CHUNK_BYTES));
        }finally{unlock();}
        try{
          const member=await this.prepareFile(unit,file,{root:'native-snapshots',path:relative},path.basename(relative));
          const version=this.catalog.version(userId,member.versionId);
          if(version.sha256!==page.sha256 || version.logical_bytes!==page.bytes)throw new Error('native_history_page_checksum');
          const input=fs.createReadStream(file);
          for await(const chunk of input)sum.update(chunk);
          rows+=page.rows;
          parts.push({...page,...member});
          this.catalog.db.prepare("UPDATE storage_versions SET state='cold' WHERE id=?").run(member.versionId);
        }finally{fs.unlinkSync(file);}
        if(page.done)break;
        cursor=page.cursor;
      }
      if(rows!==digests[table].rows || sum.digest('hex')!==digests[table].sha256)throw new Error('native_history_rows_conflict');
    }
    available();
    const next={...m,history,digests,parts},unlock=this.locked(home);
    try{
      if(JSON.stringify(nativeHistoryDigests(home,history))!==JSON.stringify(digests))throw new Error('native_history_rows_conflict');
      this.catalog.transaction(()=>{
        const result=this.catalog.db.prepare(`UPDATE storage_native_units SET manifest_json=?,manifest_sha256=?,verified_at=?
          WHERE id=? AND user_id=? AND state=? AND manifest_sha256=? AND verified_at=?`)
          .run(JSON.stringify(next),digest(next),this.catalog.now(),id,userId,unit.state,unit.manifest_sha256,unit.verified_at);
        if(!result.changes)throw new Error('native_unit_preparation_changed');
        this.catalog.audit(userId,null,null,'native_isolated_history_refreshed',0,{unit:id,priorManifest:unit.manifest_sha256,manifest:digest(next)});
      });
    }finally{unlock();}
    return true;
  }
  purgeHistory(unit:NativeUnit,releaseReplicas?:()=>number):number{
    if(!(this.catalog.local24h?['isolated','evicting','cold']:['isolated','evicting']).includes(unit.state) || !unit.isolated_at || (this.catalog.local24h?Math.max(unit.verified_at??0,unit.last_used_at,unit.restored_at??0)+this.catalog.localHoldMs:unit.isolated_at+this.chunks.policy.graceMs)>this.catalog.now())return 0;
    const m=this.manifest(unit),home=this.home(unit.user_id),release=this.locked(home);
    try{
      for(const member of m.rollouts){const item=this.catalog.item(unit.user_id,member.itemId);
        this.guardItem(item,safeStorageMember(home,JSON.parse(item.locator_json).path));
        if(unit.state!=='cold' && item.last_used_at>unit.last_used_at)throw new Error('native_unit_used_since_isolation');}
      for(const member of [...m.rollouts,...m.parts])assertFinalProof(this.catalog,unit.user_id,member.versionId);
      this.catalog.db.prepare("UPDATE storage_native_units SET state='evicting' WHERE id=?").run(unit.id);
      if(unit.state!=='cold'){
        mutateThreadIndex(home,m.lineage.index,'check');
        if(m.history)removeNativeHistoryParts(home,m.history,m.digests);
        mutateThreadIndex(home,m.lineage.index,'remove');
      }
      const bytes=releaseReplicas?.()??0;
      this.catalog.db.prepare("UPDATE storage_native_units SET state='cold',removed_at=?,blocked_reason=NULL WHERE id=?").run(this.catalog.now(),unit.id);
      this.catalog.audit(unit.user_id,null,null,'native_rows_removed',0,{unit:unit.id});return bytes;
    }catch(e){this.catalog.db.prepare('UPDATE storage_native_units SET blocked_reason=? WHERE id=?').run(e instanceof Error?e.message:'native_purge_failed',unit.id);throw e;}
    finally{release();}
  }
  async restore(userId:string,conversationId:string,threadId?:string,unitId?:string):Promise<boolean>{
    const requested=threadId??this.catalog.db.prepare('SELECT codex_thread_id FROM conversations WHERE id=? AND user_id=?').get(conversationId,userId)?.codex_thread_id;
    if(typeof requested!=='string' || !requested)return false;
    const unit=this.catalog.db.prepare(`SELECT * FROM storage_native_units WHERE user_id=? AND (conversation_id=? OR conversation_id LIKE 'orphan:%') AND state IN ('verified','isolating','isolated','evicting','cold','restoring')
      AND (? IS NULL OR id=?) AND EXISTS(SELECT 1 FROM json_each(manifest_json,'$.lineage.threads') t WHERE json_extract(t.value,'$.id')=?) ORDER BY created_at DESC LIMIT 1`).get(userId,conversationId,unitId??null,unitId??null,requested) as NativeUnit|undefined;
    if(!unit)return false;
    const m=this.manifest(unit),home=this.home(userId),release=this.locked(home);
    const report=this.chunks.onProgress,total=m.parts.reduce((sum,p)=>sum+p.bytes,0)+m.rollouts.reduce((sum,r)=>sum+this.catalog.version(userId,r.versionId).logical_bytes,0);
    let completed=0;
    this.chunks.onProgress=value=>report?.({...value,completed:completed+value.completed,total,estimated:true});
    try{
      this.catalog.db.prepare("UPDATE storage_native_units SET state='restoring' WHERE id=?").run(unit.id);
      if(m.history){for(const part of m.parts){
        const version=this.catalog.version(userId,part.versionId),fm=JSON.parse(version.manifest_json!) as FileManifest;
        const chunks=fm.chunks.map(id=>this.catalog.db.prepare('SELECT * FROM storage_chunks WHERE id=? AND user_id=?').get(id,userId)) as StorageChunk[];
        const file=path.join(this.chunks.scratch,`${crypto.randomUUID()}.native-page`);
        try{await this.chunks.restoreFile(userId,chunks,file,fm);report?.({stage:'installing',completed:completed+part.bytes,total,estimated:true});await restoreNativeHistoryPage(home,m.history,part,file);completed+=part.bytes;}
        finally{try{fs.unlinkSync(file);}catch{}}
      }
        if(JSON.stringify(nativeHistoryDigests(home,m.history))!==JSON.stringify(m.digests))throw new Error('native_unit_restored_history_mismatch');
      }
      for(const member of m.rollouts){
        const item=this.catalog.item(userId,member.itemId);
        if(item.current_version!==member.versionId)throw new Error('native_unit_version_changed');
        await this.files.restore(userId,member.itemId,'resume');
        completed+=this.catalog.version(userId,member.versionId).logical_bytes;report?.({stage:'installing',completed,total,estimated:true});
      }
      validateRestoredLineage(home,m.lineage);mutateThreadIndex(home,m.lineage.index,'restore');
      this.catalog.db.prepare("UPDATE storage_native_units SET state='restored',restored_at=?,blocked_reason=NULL WHERE id=?").run(this.catalog.now(),unit.id);
      this.catalog.audit(userId,null,null,'native_unit_restored',0,{unit:unit.id});return true;
    }catch(e){this.catalog.db.prepare('UPDATE storage_native_units SET blocked_reason=? WHERE id=?').run(e instanceof Error?e.message:'native_restore_failed',unit.id);throw e;}
    finally{this.chunks.onProgress=report;release();}
  }
}
