import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {AppDatabase,LEGACY_USER_ID} from '../server/db.js';
import {StorageCatalog} from '../server/storage-catalog.js';
import {StorageHost} from '../server/storage-host.js';
import {enrollRegisteredFiles,enrollTree,reconcileStorageRoots,storageRoot} from '../server/storage-inventory.js';
import {enforceWarmCacheBudget,nativeWarmCopies} from '../server/storage-cache.js';
import {runStorageMaintenance} from '../server/storage-maintenance.js';

function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-orphans-')),dataRoot=path.join(root,'data'),db=new AppDatabase(dataRoot,undefined,false);
 const catalog=new StorageCatalog(db.sqlite),cid=crypto.randomUUID();db.createConversation(cid,'orphan regression');
 const roots={dataRoot,tenantRoot:path.join(root,'tenants'),hostRootCodexHome:path.join(root,'native'),hostUserId:LEGACY_USER_ID,lifecycleRoot:path.join(root,'lifecycle')};
 fs.mkdirSync(roots.lifecycleRoot);
 const host=Object.assign(Object.create(StorageHost.prototype),{db:db.sqlite,catalog,roots,policy:{hotBytes:1024**3,graceMs:3*86400000},legacyRoots:{},agy:{inventory:()=>({accounts:0,nativeFiles:0,logs:0,blocked:0}),candidates:()=>[],warmCopies:()=>[]}}) as StorageHost;
 const file=(restored=true)=>{
  const id=crypto.randomUUID(),relative=`deliverables/${id}/fixture.bin`,body='original preserved '+id;
  fs.mkdirSync(path.dirname(path.join(dataRoot,relative)),{recursive:true});fs.writeFileSync(path.join(dataRoot,relative),body);
  db.addFile({id,conversation_id:cid,message_id:null,original_name:'fixture.bin',relative_path:relative,mime_type:'application/octet-stream',size:Buffer.byteLength(body),kind:'output',created_at:new Date().toISOString()});
  enrollRegisteredFiles(catalog,roots,id);const item=catalog.linked(LEGACY_USER_ID,'file',id)[0];
  if(restored){
   const version=catalog.registerVersion(LEGACY_USER_ID,item.id,{sha256:crypto.createHash('sha256').update(body).digest('hex'),bytes:Buffer.byteLength(body),fingerprint:id});
   catalog.reference(LEGACY_USER_ID,version.id,'checkpoint','preserved-reference');
   // Cache selection depends on this actual state; no mock of host.source or
   // the production cache selector is used in the deletion regression.
   db.sqlite.prepare('UPDATE storage_versions SET restored_at=? WHERE id=?').run(Date.now(),version.id);
  }
  return {id,item:catalog.item(LEGACY_USER_ID,item.id),source:path.join(dataRoot,relative),body};
 };
 return {root,db,catalog,host,roots,cid,file,close(){db.close();fs.rmSync(root,{recursive:true,force:true});}};
}

test('deleted deliverables with and without cloud versions remain diagnosed, inaccessible, and retain recovery references',async()=>{
 const f=fixture();try{
  const old=f.file(),unversioned=f.file(false),healthy=f.file();
  f.db.sqlite.prepare('DELETE FROM files WHERE id IN (?,?)').run(old.id,unversioned.id);
  const snapshot=()=>({items:f.db.sqlite.prepare('SELECT * FROM storage_items ORDER BY id').all(),versions:f.db.sqlite.prepare('SELECT * FROM storage_versions ORDER BY id').all(),refs:f.db.sqlite.prepare('SELECT * FROM storage_references').all()});
  const before=snapshot();
  for(let pass=0;pass<2;pass++){
   assert.deepEqual(reconcileStorageRoots(f.catalog,f.roots),{checked:3,blocked:2});
   const cache=await enforceWarmCacheBudget(f.host,1);
   assert.deepEqual(cache.blocked,[{itemId:old.item.id,reason:'storage_deliverable_owner'}]);
   assert.equal(cache.warmBytes,fs.statSync(healthy.source).blocks*512);
   assert.equal(cache.isolated,0);assert.equal(cache.physicalReleasedBytes,0);
  }
  assert.deepEqual(snapshot(),before);
  for(const entry of [old,unversioned,healthy])assert.equal(fs.readFileSync(entry.source,'utf8'),entry.body);
  assert.throws(()=>f.host.source(old.item),/storage_deliverable_owner/);
  assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) n FROM storage_issues WHERE scope='inventory-root' AND resolved_at IS NULL").get()!.n,2);
 }finally{f.close();}
});

test('cache scan survives concurrent business deletion without a stale SQLite write snapshot',async()=>{
 const f=fixture(),peer=new DatabaseSync(path.join(f.roots.dataRoot,'codex-web.sqlite'));try{
  const doomed=f.file(),healthy=f.file();let deleted=false;const source=f.host.source.bind(f.host);
  f.host.source=item=>{if(item.id===doomed.item.id){peer.prepare('DELETE FROM files WHERE id=?').run(doomed.id);deleted=true;}return source(item);};
  const result=await enforceWarmCacheBudget(f.host,1);
  assert.equal(deleted,true);assert.equal(result.blocked[0].reason,'storage_deliverable_owner');
  assert.equal(result.warmBytes,fs.statSync(healthy.source).blocks*512);assert.equal(f.db.sqlite.isTransaction,false);
  assert.equal(f.catalog.item(LEGACY_USER_ID,doomed.item.id).current_version,doomed.item.current_version);
 }finally{peer.close();f.close();}
});

test('deleted conversation roots and a concurrent tree removal are isolated; valid owner records alone resolve diagnostics',()=>{
 const f=fixture();try{
  const other=crypto.randomUUID();f.db.createConversation(other,'deleted root');
  const item=f.catalog.enroll({userId:LEGACY_USER_ID,scope:'file',sourceKey:'stale',kind:'file',locator:{root:`conversation:${other}`,path:'uploads/original.bin'},name:'original'});
  f.db.sqlite.prepare('DELETE FROM conversations WHERE id=?').run(other);
  assert.equal(reconcileStorageRoots(f.catalog,f.roots).blocked,1);
  assert.deepEqual(enrollTree(f.catalog,f.roots,{userId:LEGACY_USER_ID,root:`conversation:${other}`,kind:'file'}),{visited:0,enrolled:0,blocked:1});
  assert.throws(()=>storageRoot(f.catalog,f.roots,LEGACY_USER_ID,`conversation:${other}`),/storage_conversation_owner/);
  f.db.createConversation(other,'repaired root');
  assert.equal(reconcileStorageRoots(f.catalog,f.roots).blocked,0);
  assert.ok(f.db.sqlite.prepare("SELECT resolved_at FROM storage_issues WHERE scope='inventory-root'").get()!.resolved_at);
  assert.equal(f.catalog.item(LEGACY_USER_ID,item.id).last_used_at,item.last_used_at);
  const otherUser=crypto.randomUUID(),now=new Date().toISOString();
  f.db.createUser({id:otherUser,username:'other',display_name:'other',password_hash:'unused',role:'member',status:'active',created_at:now,updated_at:now});
  f.db.sqlite.prepare('UPDATE conversations SET user_id=? WHERE id=?').run(otherUser,other);
  assert.equal(reconcileStorageRoots(f.catalog,f.roots).blocked,1);
 }finally{f.close();}
});

test('the persisted cache cursor reaches an existing legacy backlog despite orphaned restored objects',async()=>{
 const f=fixture();try{
  const old=f.file();f.db.sqlite.prepare('DELETE FROM files WHERE id=?').run(old.id);
  f.db.sqlite.prepare("UPDATE conversation_storage SET manifest_json='{}',verified_at=? WHERE conversation_id=?").run(new Date().toISOString(),f.cid);
  f.db.sqlite.prepare("INSERT INTO storage_scan_state VALUES('maintenance-phase',?,?)").run(JSON.stringify({next:'cache'}),Date.now());
  let imports=0;f.host.importConversation=async()=>{imports++;return undefined as never;};
  const receipt=await runStorageMaintenance(f.host,{maxItems:1});
  assert.equal(imports,1);assert.equal(receipt.legacyImported,1);assert.equal(receipt.operationsAttempted,1);
  assert.ok(receipt.blocked.some(b=>b.id===old.item.id&&b.reason==='storage_deliverable_owner'));
  assert.deepEqual(JSON.parse(String(f.db.sqlite.prepare("SELECT value_json FROM storage_scan_state WHERE name='maintenance-phase'").get()!.value_json)),{next:'legacy-resource'});
  assert.equal(f.catalog.item(LEGACY_USER_ID,old.item.id).current_version,old.item.current_version);
 }finally{f.close();}
});

test('stale legacy failures receive a bounded retry, then fresh backlog proceeds after a new failure',async()=>{
 const f=fixture();try{
  const fresh=crypto.randomUUID();f.db.createConversation(fresh,'unattempted');
  f.db.sqlite.prepare("UPDATE conversation_storage SET manifest_json='{}',verified_at=? WHERE conversation_id IN (?,?)").run(new Date().toISOString(),f.cid,fresh);
  f.db.sqlite.prepare("INSERT INTO storage_issues VALUES('legacy-import',?,?,?,1,1,NULL)").run(f.cid,LEGACY_USER_ID,'storage_cloud_api_network');
  const reset=()=>f.db.sqlite.prepare("INSERT INTO storage_scan_state VALUES('maintenance-phase',?,?) ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json")
    .run(JSON.stringify({next:'legacy-import'}),Date.now());
  const seen:string[]=[];f.host.importConversation=async(id)=>{seen.push(id);throw new Error('storage_cloud_api_network');};
  reset();const retry=await runStorageMaintenance(f.host,{maxItems:1});assert.equal(retry.operationsAttempted,1);assert.deepEqual(seen,[f.cid]);
  reset();const next=await runStorageMaintenance(f.host,{maxItems:1});assert.equal(next.operationsAttempted,1);assert.deepEqual(seen,[f.cid,fresh]);
 }finally{f.close();}
});

test('missing registered originals consume one legacy conversion attempt and require its exact verified mapping',async()=>{
 const f=fixture();try{
  const missing=f.file(false);fs.unlinkSync(missing.source);
  f.db.sqlite.prepare('UPDATE storage_items SET last_used_at=1 WHERE id=?').run(missing.item.id);
  f.db.sqlite.prepare("UPDATE conversation_storage SET manifest_json='{}',verified_at=? WHERE conversation_id=?").run(new Date().toISOString(),f.cid);
  const reset=()=>f.db.sqlite.prepare("INSERT INTO storage_scan_state VALUES('maintenance-phase',?,?) ON CONFLICT(name) DO UPDATE SET value_json=excluded.value_json")
    .run(JSON.stringify({next:'archive'}),Date.now());
  let imports=0;f.host.importConversation=async(id)=>{assert.equal(id,f.cid);imports++;return undefined as never;};
  reset();const noMapping=await runStorageMaintenance(f.host,{maxItems:1});
  assert.equal(imports,1);assert.equal(noMapping.filesIsolated,0);assert.ok(noMapping.blocked.some(b=>b.reason==='storage_original_missing_archive_mapping_required'));
  f.db.sqlite.prepare('UPDATE storage_items SET next_attempt_at=0 WHERE id=?').run(missing.item.id);
  f.host.importConversation=async(id)=>{
   assert.equal(id,f.cid);imports++;
   const v=f.catalog.registerVersion(LEGACY_USER_ID,missing.item.id,{sha256:crypto.createHash('sha256').update(missing.body).digest('hex'),bytes:Buffer.byteLength(missing.body),fingerprint:'converted'});
   f.db.sqlite.prepare("UPDATE storage_versions SET verified_at=?,state='cold' WHERE id=?").run(Date.now(),v.id);
   return undefined as never;
  };
  reset();const mapped=await runStorageMaintenance(f.host,{maxItems:1});
  assert.equal(mapped.operationsAttempted,1);assert.equal(mapped.legacyImported,1);assert.equal(mapped.filesIsolated,0);
  assert.ok(f.catalog.item(LEGACY_USER_ID,missing.item.id).current_version);assert.equal(fs.existsSync(missing.source),false);
  assert.equal(f.db.sqlite.prepare("SELECT resolved_at FROM storage_issues WHERE scope='archive' AND source_key=?").get(missing.item.id)!.resolved_at!==null,true);
 }finally{f.close();}
});

test('an unexpected phase-local failure advances the durable cursor but a database lock remains an explicit deferred pass',async()=>{
 const f=fixture();try{
  f.db.sqlite.prepare("INSERT INTO storage_scan_state VALUES('maintenance-phase',?,?)").run(JSON.stringify({next:'cache'}),Date.now());
  Object.defineProperty(f.host.policy,'hotBytes',{configurable:true,get(){throw new Error('cache_configuration_unavailable');}});
  const result=await runStorageMaintenance(f.host,{maxItems:1});
  assert.equal(result.operationsAttempted,1);assert.ok(result.blocked.some(b=>b.scope==='maintenance-phase'&&b.id==='cache'));
  assert.deepEqual(JSON.parse(String(f.db.sqlite.prepare("SELECT value_json FROM storage_scan_state WHERE name='maintenance-phase'").get()!.value_json)),{next:'cloud-gc'});
  Object.defineProperty(f.host.policy,'hotBytes',{value:1024**3});f.file();
  f.host.source=()=>{throw Object.assign(new Error('database is locked'),{code:'SQLITE_BUSY'});};
  f.db.sqlite.prepare("UPDATE storage_scan_state SET value_json=? WHERE name='maintenance-phase'").run(JSON.stringify({next:'cache'}));
  const completedBefore=f.db.sqlite.prepare("SELECT count(*) n FROM storage_audit WHERE action='maintenance_pass'").get()!.n;
  const deferred=await runStorageMaintenance(f.host,{maxItems:1});
  assert.equal(deferred.outcome,'deferred');assert.equal(deferred.error,'storage_database_busy');assert.equal(deferred.failurePhase,'cache');
  assert.equal(f.db.sqlite.prepare("SELECT count(*) n FROM storage_audit WHERE action='maintenance_pass'").get()!.n,completedBefore);
  assert.equal(f.db.sqlite.prepare("SELECT count(*) n FROM storage_audit WHERE action='maintenance_deferred'").get()!.n,1);
 }finally{f.close();}
});

test('an invalid native manifest blocks that account cache family while other accounts remain independent',()=>{
 const f=fixture();try{
  const other=crypto.randomUUID(),now=new Date().toISOString();
  f.db.createUser({id:other,username:'other',display_name:'other',password_hash:'unused',role:'member',status:'active',created_at:now,updated_at:now});
  const insert=(user:string,manifest:string,at:number)=>{
   const id=crypto.randomUUID();f.db.sqlite.prepare(`INSERT INTO storage_native_units(id,user_id,conversation_id,created_at,last_used_at,retention_days,manifest_json,verified_at,restored_at,state)
     VALUES(?,?,?,?,?,15,?,?,?,'restored')`).run(id,user,f.cid,at,at,manifest,at,at);return id;
  };
  const manifest=(id:string)=>JSON.stringify({lineage:{roots:[id],threads:[{id}]},rollouts:[],parts:[{bytes:20,versionId:id}]});
  insert(LEGACY_USER_ID,manifest('old-thread'),100);const broken=insert(LEGACY_USER_ID,'{broken',200);
  const healthy=insert(other,manifest('other-thread'),100),blocked:Array<{itemId:string;reason:string}>=[];
  assert.deepEqual(nativeWarmCopies(f.host,blocked).map(r=>r.id),[healthy]);
  assert.equal(blocked[0].itemId,broken);
  assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) n FROM storage_native_units").get()!.n,3);
  assert.equal(f.db.sqlite.prepare("SELECT resolved_at FROM storage_issues WHERE scope='native-cache-scan' AND source_key=?").get(broken)!.resolved_at,null);
 }finally{f.close();}
});
