import {activateImmediate,activateStorage24h} from '../server/storage-protection-policy.js';
import {runFinalVerification} from '../server/storage-final-queue.js';
import {safeStorageMember} from '../server/storage-file-lifecycle.js';
import {storageRoot} from '../server/storage-inventory.js';
import {resetPortableRecoveryProof} from '../server/storage-recovery-proof.js';
import type {StorageHost} from '../server/storage-host.js';
import type {StorageItem} from '../server/storage-catalog.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {AppDatabase,LEGACY_USER_ID} from '../server/db.js';
import {StorageCatalog} from '../server/storage-catalog.js';
import {StorageChunkStore} from '../server/storage-chunks.js';
import {storagePolicy,STORAGE_DAY} from '../server/storage-lifecycle-policy.js';
import {StorageNativeLifecycle,nativeUnitSuccessor,collectNativeFamily} from '../server/storage-native-lifecycle.js';
import {readLineageInventory,collectConversationLineage} from '../server/conversation-lineage.js';
import {nativeOwnership,enrollNativeRollouts} from '../server/storage-native-ownership.js';
import {nativeHistoryDefinition,nativeHistoryDigests,refreshPreparingHistory,snapshotNativeHistoryPage,removeNativeHistoryParts,restoreNativeHistoryPage} from '../server/storage-native-partitions.js';

test('live family keeps its ownership checks while an unrelated historical rollout is missing',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-family-scope-')),db=new AppDatabase(path.join(root,'data'),undefined,false);
 try{
  const cid=crypto.randomUUID(),old=crypto.randomUUID(),live=crypto.randomUUID(),child=crypto.randomUUID(),other=crypto.randomUUID();
  db.createConversation(cid,'family');db.createConversation(other,'other owner');
  const project=crypto.randomUUID(),now=new Date().toISOString();db.sqlite.prepare('INSERT INTO projects(id,user_id,name,root_path,executor_id,is_default,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,0,0,?,?)').run(project,LEGACY_USER_ID,'fixture',root,'tenant-local',now,now);
  db.sqlite.prepare('UPDATE conversations SET project_id=? WHERE id IN (?,?)').run(project,cid,other);
  db.sqlite.prepare('UPDATE conversations SET codex_thread_id=? WHERE id=?').run(live,cid);
  const home=path.join(root,'home');fs.mkdirSync(path.join(home,'sessions'),{recursive:true});
  const index=new DatabaseSync(path.join(home,'state_5.sqlite'));
  index.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,source TEXT)');
  for(const id of [old,live,child]){
   const file=path.join(home,'sessions',id+'.jsonl'),source=id===child?{subagent:{thread_spawn:{parent_thread_id:live}}}:'exec';
   if(id!==old)fs.writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id,source}})+'\n');
   index.prepare('INSERT INTO threads VALUES(?,?,?)').run(id,file,JSON.stringify(source));
  }
  index.close();
  const catalog=new StorageCatalog(db.sqlite),inventory=readLineageInventory(home);
  const executorId=String(db.sqlite.prepare('SELECT executor_id FROM projects WHERE id=(SELECT project_id FROM conversations WHERE id=?)').get(cid)!.executor_id);
  const scope={conversationId:cid,userId:LEGACY_USER_ID,executorId,codexHome:home};
  const refs=nativeOwnership(db.sqlite,LEGACY_USER_ID,executorId,inventory).references;refs.set(old,new Set([cid]));
  assert.ok(collectConversationLineage(db.sqlite,scope,[],inventory,refs).reasons.includes('lineage_rollout_missing'));
  const family=collectNativeFamily(catalog,scope,live,[],inventory,refs);
  assert.deepEqual(family.reasons,[]);assert.deepEqual(new Set(family.lineage.threads.map(t=>t.id)),new Set([live,child]));
  const mapped=collectNativeFamily(catalog,scope,old,[`sessions/${old}.jsonl`],inventory,refs);
  assert.deepEqual(mapped.reasons,[]);assert.deepEqual(mapped.lineage.threads[0].paths,[`sessions/${old}.jsonl`]);
  const wrong=collectNativeFamily(catalog,scope,old,[`sessions/unrelated.jsonl`],inventory,refs);
  assert.ok(wrong.reasons.includes('lineage_rollout_missing'));assert.deepEqual(wrong.lineage.threads[0].paths,[]);
  refs.set(child,new Set([cid,other]));
  assert.ok(collectNativeFamily(catalog,scope,live,[],inventory,refs).reasons.includes('shared_codex_thread'));
  const ownership=nativeOwnership(db.sqlite,LEGACY_USER_ID,executorId,inventory);
  assert.equal(enrollNativeRollouts(catalog,LEGACY_USER_ID,inventory,ownership),2);
  const registered=db.sqlite.prepare("SELECT id,last_used_at,enrolled_at,time_basis,current_version FROM storage_items WHERE scope='native-rollout' ORDER BY id").all();
  assert.equal(registered.length,2);
  for(const row of registered){assert.equal(row.last_used_at,row.enrolled_at);assert.equal(row.time_basis,'migration-t0-unknown-access');assert.equal(row.current_version,null);}
  enrollNativeRollouts(catalog,LEGACY_USER_ID,inventory,ownership);
  assert.deepEqual(db.sqlite.prepare("SELECT id,last_used_at,enrolled_at,time_basis,current_version FROM storage_items WHERE scope='native-rollout' ORDER BY id").all(),registered);
 }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('installed native schema cleanup trigger preserves another thread and exact pages across removal and restore',async()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'pp-real-native-schema-')),db=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
 try{
  db.exec(fs.readFileSync(new URL('./fixtures/native-thread-history-0.167.0.sql',import.meta.url),'utf8'));
  db.prepare('INSERT INTO _sqlx_migrations(version,description,success,checksum,execution_time) VALUES(?,?,?,?,?)').run(1,'fixture',1,Buffer.from([1,0,255]),10);
  const ids=[crypto.randomUUID(),crypto.randomUUID()];
  for(const id of ids){
   db.prepare('INSERT INTO thread_history_projection_state VALUES(?,?,?)').run(id,4096,2);
   db.prepare('INSERT INTO thread_turns(thread_id,turn_id,rollout_ordinal,status) VALUES(?,?,?,?)').run(id,'turn',0,'completed');
   db.prepare('INSERT INTO thread_items(thread_id,turn_id,item_id,rollout_ordinal,created_at_ms,item_json) VALUES(?,?,?,?,?,?)').run(id,'turn','item',1,Date.now(),JSON.stringify({fixture:id}));
   db.prepare('INSERT INTO thread_realtime_items VALUES(?,?,?,?,?,?)').run(id,'real',2,Date.now(),'realtime_session_started',JSON.stringify({fixture:id}));
  }
  const definition=nativeHistoryDefinition(home,{userId:'fixture',threadIds:[ids[0]],engineVersion:'0.167.0'})!,digests=nativeHistoryDigests(home,definition);
  const pages=definition.tables.map(table=>({file:path.join(home,table+'.jsonl'),page:snapshotNativeHistoryPage(home,definition,table,null,path.join(home,table+'.jsonl'))}));
  removeNativeHistoryParts(home,definition,digests);
  for(const table of definition.tables){assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE thread_id=?`).get(ids[0])!.n,0);assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE thread_id=?`).get(ids[1])!.n,1);}
  for(const entry of pages)await restoreNativeHistoryPage(home,definition,entry.page,entry.file);
  assert.deepEqual(nativeHistoryDigests(home,definition),digests);
  db.exec('DROP TRIGGER thread_realtime_items_projection_cleanup; CREATE TRIGGER thread_realtime_items_projection_cleanup AFTER DELETE ON thread_history_projection_state BEGIN DELETE FROM thread_realtime_items; END');
  assert.throws(()=>nativeHistoryDefinition(home,{userId:'fixture',threadIds:[ids[0]],engineVersion:'unknown'}),/schema_unsupported/);
  assert.equal(db.prepare('SELECT count(*) n FROM thread_items').get()!.n,2);
 }finally{db.close();fs.rmSync(home,{recursive:true,force:true});}
});

for(const upgrade of [false,true])test(upgrade?'resuming a partial native unit across migration 10 preserves rollout IDs, pages and exact restore':'native units restore exact parent/child histories and indices, bounded pages, and keep each isolation generation',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-native-unit-')),dataRoot=path.join(root,'data'),tenantRoot=path.join(root,'tenants');
  const db=new AppDatabase(dataRoot,undefined,false),home=path.join(tenantRoot,LEGACY_USER_ID,'codex-home');fs.mkdirSync(path.join(home,'sessions'),{recursive:true});
  try{
    let now=Date.now();const old=new Date(now-100*STORAGE_DAY),cid=crypto.randomUUID(),parent=crypto.randomUUID(),child=crypto.randomUUID(),project=crypto.randomUUID();
    db.sqlite.prepare('INSERT INTO projects(id,user_id,name,root_path,executor_id,is_default,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,0,0,?,?)').run(project,LEGACY_USER_ID,'test',root,'tenant-local',old.toISOString(),old.toISOString());
    db.createConversation(cid,'native');db.sqlite.prepare('UPDATE conversations SET project_id=?,codex_thread_id=?,last_active_at=? WHERE id=?').run(project,child,old.toISOString(),cid);
    const index=new DatabaseSync(path.join(home,'state_5.sqlite'));
    index.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,source TEXT,thread_section_id TEXT); CREATE TABLE thread_sections(id TEXT PRIMARY KEY,name TEXT); CREATE TABLE guardian_review_feedback(id TEXT PRIMARY KEY,thread_id TEXT,record BLOB); CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT PRIMARY KEY,status TEXT);');
    index.exec("INSERT INTO thread_sections VALUES('section','Original section')");
    index.prepare('INSERT INTO guardian_review_feedback VALUES(?,?,?)').run('feedback',parent,Buffer.from([0,255,11]));
    const history=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
    history.exec(`CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY,checksum BLOB);INSERT INTO _sqlx_migrations VALUES(1,X'aa00ff');
      CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,PRIMARY KEY(thread_id,turn_id));
      CREATE TABLE thread_items(thread_id TEXT,item_id TEXT,payload TEXT,PRIMARY KEY(thread_id,item_id));
      CREATE TABLE thread_history_projection_state(thread_id TEXT PRIMARY KEY,next_rollout_byte_offset INTEGER);
      CREATE TABLE thread_realtime_items(thread_id TEXT,item_id TEXT,payload BLOB,PRIMARY KEY(thread_id,item_id));`);
    if(upgrade){
      history.exec('ALTER TABLE _sqlx_migrations ADD COLUMN success INTEGER DEFAULT 1');
      for(let n=2;n<=9;n++)history.prepare('INSERT INTO _sqlx_migrations(version,checksum) VALUES(?,?)').run(n,Buffer.from([n]));
    }
    const paths:string[]=[];
    for(const id of [parent,child]){
      const source=id===child?{subagent:{thread_spawn:{parent_thread_id:parent,depth:1,agent_path:'/root/child'}}}:'exec';
      const file=path.join(home,'sessions',`rollout-${id}.jsonl`);paths.push(file);
      fs.writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id,source}})+'\n');fs.utimesSync(file,old,old);
      index.prepare('INSERT INTO threads VALUES(?,?,?,?)').run(id,file,typeof source==='string'?source:JSON.stringify(source),'section');
      history.prepare('INSERT INTO thread_turns VALUES(?,?)').run(id,'turn');
      for(let i=0;i<40;i++)history.prepare('INSERT INTO thread_items VALUES(?,?,?)').run(id,`${i}`.padStart(3,'0'),'history-'+i+'x'.repeat(8000));
      history.prepare('INSERT INTO thread_history_projection_state VALUES(?,?)').run(id,100);
      history.prepare('INSERT INTO thread_realtime_items VALUES(?,?,?)').run(id,'r',Buffer.from([0,1,255]));
    }
    index.prepare('INSERT INTO thread_spawn_edges VALUES(?,?,?)').run(parent,child,'open');index.close();history.close();
    const key=path.join(root,'key'),recipient=path.join(root,'recipient'),cloud=path.join(root,'cloud');fs.mkdirSync(cloud);
    execFileSync('age-keygen',['-o',key],{stdio:'ignore'});fs.writeFileSync(recipient,execFileSync('age-keygen',['-y',key]));
    const catalog=new StorageCatalog(db.sqlite,()=>now),policy={...storagePolicy({STORAGE_LIFECYCLE_ENABLED:'1',STORAGE_INSTANCE_ID:'test',STORAGE_REMOTE_ROOT:'/test',STORAGE_DRIVE_ID:'drive',STORAGE_AGE_RECIPIENT:recipient,STORAGE_AGE_IDENTITY:key}),chunkBytes:64*1024,scratchBytes:8*1024**2};
    const chunks=new StorageChunkStore(catalog,policy,path.join(root,'scratch'),{put:async(file,name)=>{fs.copyFileSync(file,path.join(cloud,path.basename(name)));},get:async(name,file)=>{fs.copyFileSync(path.join(cloud,path.basename(name)),file);}});
    const roots={dataRoot,tenantRoot,hostRootCodexHome:path.join(root,'host'),hostUserId:crypto.randomUUID(),lifecycleRoot:path.join(root,'lifecycle')};
    const native=new StorageNativeLifecycle(catalog,chunks,roots,path.join(root,'isolated'),()=>undefined);
    let prior: {unitId:string;rollouts:unknown[];parts:{versionId:string}[]}|undefined;
    if(upgrade){
      const interrupted=new StorageNativeLifecycle(catalog,chunks,roots,path.join(root,'isolated'),(_item,file)=>{
        if(path.basename(file).startsWith('thread_items-'))throw Error('interrupt after one completed page');
      });
      await assert.rejects(interrupted.archive(cid,'old-engine'),/interrupt after one completed page/);
      const row=db.sqlite.prepare('SELECT * FROM storage_native_units WHERE conversation_id=?').get(cid)!;
      assert.equal(row.state,'preparing');assert.equal(row.verified_at,null);
      prior=JSON.parse(String(row.manifest_json));assert.equal(prior!.parts.length,1);
      const newer=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
      try{
        newer.exec("ALTER TABLE thread_turns ADD COLUMN client_turn_id TEXT");
        newer.prepare('INSERT INTO _sqlx_migrations(version,checksum) VALUES(10,?)').run(Buffer.from('235f53959d17b0cbddb2d91311dc64864c07dc9a71a2da1350348dc0a8334fddfa9788811843d1b5b421eb1fb967ceb7','hex'));
        newer.prepare('UPDATE thread_turns SET client_turn_id=? WHERE thread_id=?').run('preserve-me',parent);
      }finally{newer.close();}
    }
    const id=await native.archive(cid,'test-engine');assert.ok(id);assert.ok(paths.every(p=>!fs.existsSync(p)));
    let unit=db.sqlite.prepare('SELECT * FROM storage_native_units WHERE id=?').get(id!) as any;
    const manifest=JSON.parse(unit.manifest_json);assert.ok(manifest.parts.length>10);assert.ok(manifest.parts.every((p:any)=>p.bytes<=64*1024));
    if(prior){
      assert.equal(id,prior.unitId);assert.deepEqual(manifest.rollouts,prior.rollouts);
      assert.notEqual(manifest.parts[0].versionId,prior.parts[0].versionId);
      assert.equal(manifest.history.engineVersion,'test-engine');
      assert.equal(db.sqlite.prepare("SELECT count(*) n FROM storage_references WHERE kind='native-unit' AND ref_id=? AND version_id=?").get(id!,prior.parts[0].versionId)!.n,1);
      assert.equal(db.sqlite.prepare("SELECT count(*) n FROM storage_audit WHERE action='native_history_preparation_refreshed'").get()!.n,1);
    }
    assert.equal(fs.readdirSync(chunks.scratch).length,0);
    native.purgeHistory(unit);assert.equal(db.sqlite.prepare('SELECT state FROM storage_native_units WHERE id=?').get(id!)!.state,'isolated');
    if(upgrade){
      const current=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
      try{
        current.exec("ALTER TABLE thread_history_projection_state ADD COLUMN items_revision TEXT; ALTER TABLE thread_history_projection_state ADD COLUMN items_revision_byte_offset INTEGER");
        current.prepare('INSERT INTO _sqlx_migrations(version,checksum) VALUES(11,?)').run(Buffer.from('8f2255e6def60f62d25ab22149f032e89fda0966b6c1e8bbba77b58b56c388b266b5bd9ff89be690a51bb5f906eb5b10','hex'));
        current.prepare('UPDATE thread_history_projection_state SET items_revision=?, items_revision_byte_offset=? WHERE thread_id=?').run('latest',99,parent);
        assert.throws(()=>removeNativeHistoryParts(home,manifest.history,manifest.digests),/incompatible/);
        await assert.rejects(native.refreshIsolatedHistory(id!,LEGACY_USER_ID,()=>{throw Error('interrupted');}),/interrupted/);
        assert.equal(db.sqlite.prepare('SELECT manifest_sha256 FROM storage_native_units WHERE id=?').get(id!)!.manifest_sha256,unit.manifest_sha256);
        assert.equal(await native.refreshIsolatedHistory(id!,LEGACY_USER_ID,()=>{}),true);
        assert.equal(await native.refreshIsolatedHistory(id!,LEGACY_USER_ID,()=>{}),false);
        unit=db.sqlite.prepare('SELECT * FROM storage_native_units WHERE id=?').get(id!) as any;
        const changed=JSON.parse(unit.manifest_json);
        assert.deepEqual(changed.rollouts,manifest.rollouts);
        assert.deepEqual(changed.parts.filter((p:any)=>p.table==='thread_items'),manifest.parts.filter((p:any)=>p.table==='thread_items'));
        assert.notDeepEqual(changed.digests.thread_history_projection_state,manifest.digests.thread_history_projection_state);
      }finally{current.close();}
    }
    now+=3*STORAGE_DAY;native.purgeHistory(unit);
    let check=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));assert.equal(check.prepare('SELECT count(*) n FROM thread_items').get()!.n,0);check.close();
    for(const replica of catalog.isolationDue())native.files.purge(replica);
    assert.equal(await native.restore(LEGACY_USER_ID,cid),true);assert.ok(paths.every(p=>fs.existsSync(p)));
    check=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
    if(upgrade)assert.equal(check.prepare('SELECT items_revision || items_revision_byte_offset AS value FROM thread_history_projection_state WHERE thread_id=?').get(parent)!.value,'latest99');
    if(upgrade)assert.equal(check.prepare('SELECT client_turn_id FROM thread_turns WHERE thread_id=?').get(parent)!.client_turn_id,'preserve-me');
    assert.equal(check.prepare('SELECT count(*) n FROM thread_items').get()!.n,80);
    assert.equal(check.prepare('SELECT hex(payload) p FROM thread_realtime_items LIMIT 1').get()!.p,'0001FF');check.close();
    check=new DatabaseSync(path.join(home,'state_5.sqlite'));assert.equal(check.prepare('SELECT child_thread_id FROM thread_spawn_edges').get()!.child_thread_id,child);assert.equal(check.prepare('SELECT hex(record) r FROM guardian_review_feedback').get()!.r,'00FF0B');check.close();
    assert.equal(await native.restore(LEGACY_USER_ID,cid),false);
    assert.equal(nativeUnitSuccessor(catalog,LEGACY_USER_ID,id!),null);
    // Pressure eviction may retire an unchanged restored copy early, but its
    // next generation still gets a complete three-day quarantine.
    now+=16*60_000;
    const pressure=await native.archive(cid,'test-engine',child,undefined,undefined,{cachePressure:true});assert.ok(pressure);
    assert.equal(nativeUnitSuccessor(catalog,LEGACY_USER_ID,id!),pressure);
    assert.equal(nativeUnitSuccessor(catalog,crypto.randomUUID(),id!),null);
    unit=db.sqlite.prepare('SELECT * FROM storage_native_units WHERE id=?').get(pressure!) as any;
    assert.equal(JSON.parse(unit.manifest_json).cachePressure,true);native.purgeHistory(unit);
    assert.equal(db.sqlite.prepare('SELECT state FROM storage_native_units WHERE id=?').get(pressure!)!.state,'isolated');
    assert.equal(await native.restore(LEGACY_USER_ID,cid,child,id!),false); // exact old unit cannot select the newer one
    assert.equal(await native.restore(LEGACY_USER_ID,cid,child,pressure!),true);
    now+=16*60_000;check=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
    check.prepare('UPDATE thread_items SET payload=? WHERE thread_id=? AND item_id=?').run('new unique work',parent,'000');check.close();
    await assert.rejects(native.archive(cid,'test-engine',child,undefined,undefined,{cachePressure:true}),/storage_native_cache_changed/);
    assert.ok(paths.every(p=>fs.existsSync(p)));
    // Remove the sole business reference: the original native family still
    // belongs to this account and must remain recoverable without a fake chat.
    db.sqlite.prepare('UPDATE conversations SET codex_thread_id=NULL WHERE id=?').run(cid);now+=100*STORAGE_DAY;
    const orphan=`orphan:${LEGACY_USER_ID}:${parent}`,beforeConversations=db.sqlite.prepare('SELECT count(*) n FROM conversations').get()!.n;
    const orphanId=await native.archive(orphan,'test-engine',parent,{userId:LEGACY_USER_ID,executor:'tenant-local'});assert.ok(orphanId);
    assert.equal(db.sqlite.prepare('SELECT count(*) n FROM conversations').get()!.n,beforeConversations);
    now+=3*STORAGE_DAY;unit=db.sqlite.prepare('SELECT * FROM storage_native_units WHERE id=?').get(orphanId!) as any;native.purgeHistory(unit);
    for(const replica of catalog.isolationDue())native.files.purge(replica);
    assert.equal(await native.restore(LEGACY_USER_ID,orphan,parent),true);assert.ok(paths.every(p=>fs.existsSync(p)));
    assert.equal(await native.restore(crypto.randomUUID(),orphan,parent),false);
  }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('a failed or altered native page rolls back that page; retries and newer engine schemas are safe',async()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'pp-native-pages-')),thread=crypto.randomUUID(),file=path.join(home,'page');
  const db=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
  try{
    db.exec("CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY);INSERT INTO _sqlx_migrations VALUES(1);CREATE TABLE thread_items(thread_id TEXT,item_id TEXT,payload TEXT,PRIMARY KEY(thread_id,item_id));");
    for(let i=0;i<3;i++)db.prepare('INSERT INTO thread_items VALUES(?,?,?)').run(thread,String(i),'x'.repeat(1000));
    const m=nativeHistoryDefinition(home,{userId:'owner',threadIds:[thread],engineVersion:'test'})!;
    const digest=nativeHistoryDigests(home,m),page=snapshotNativeHistoryPage(home,m,'thread_items',null,file,8192),body=fs.readFileSync(file);
    removeNativeHistoryParts(home,m,digest);fs.writeFileSync(file,body.toString().replace('xxx','yyy'));
    await assert.rejects(restoreNativeHistoryPage(home,m,page,file),/checksum/);assert.equal(db.prepare('SELECT count(*) n FROM thread_items').get()!.n,0);
    fs.writeFileSync(file,body);await restoreNativeHistoryPage(home,m,page,file);await restoreNativeHistoryPage(home,m,page,file);
    assert.deepEqual(nativeHistoryDigests(home,m),digest);
    db.exec('ALTER TABLE thread_items ADD COLUMN future TEXT');
    assert.throws(()=>removeNativeHistoryParts(home,m,digest),/incompatible/);assert.equal(db.prepare('SELECT count(*) n FROM thread_items').get()!.n,3);
  }finally{db.close();fs.rmSync(home,{recursive:true,force:true});}
});

for(const immediate of [false,true])test((immediate?'Immediate':'24h')+' Codex whole-family release and unchanged restore reuse',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-native-unit-')),dataRoot=path.join(root,'data'),tenantRoot=path.join(root,'tenants');
  const db=new AppDatabase(dataRoot,undefined,false),home=path.join(tenantRoot,LEGACY_USER_ID,'codex-home');fs.mkdirSync(path.join(home,'sessions'),{recursive:true});
  try{
    let now=Date.now();const old=new Date(now-100*STORAGE_DAY),cid=crypto.randomUUID(),parent=crypto.randomUUID(),child=crypto.randomUUID(),project=crypto.randomUUID();
    db.sqlite.prepare('INSERT INTO projects(id,user_id,name,root_path,executor_id,is_default,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,0,0,?,?)').run(project,LEGACY_USER_ID,'test',root,'tenant-local',old.toISOString(),old.toISOString());
    db.createConversation(cid,'native');db.sqlite.prepare('UPDATE conversations SET project_id=?,codex_thread_id=?,last_active_at=? WHERE id=?').run(project,child,old.toISOString(),cid);
    const index=new DatabaseSync(path.join(home,'state_5.sqlite'));
    index.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,source TEXT,thread_section_id TEXT); CREATE TABLE thread_sections(id TEXT PRIMARY KEY,name TEXT); CREATE TABLE guardian_review_feedback(id TEXT PRIMARY KEY,thread_id TEXT,record BLOB); CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT PRIMARY KEY,status TEXT);');
    index.exec("INSERT INTO thread_sections VALUES('section','Original section')");
    index.prepare('INSERT INTO guardian_review_feedback VALUES(?,?,?)').run('feedback',parent,Buffer.from([0,255,11]));
    const history=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
    history.exec(`CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY,checksum BLOB);INSERT INTO _sqlx_migrations VALUES(1,X'aa00ff');
      CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,PRIMARY KEY(thread_id,turn_id));
      CREATE TABLE thread_items(thread_id TEXT,item_id TEXT,payload TEXT,PRIMARY KEY(thread_id,item_id));
      CREATE TABLE thread_history_projection_state(thread_id TEXT PRIMARY KEY,next_rollout_byte_offset INTEGER);
      CREATE TABLE thread_realtime_items(thread_id TEXT,item_id TEXT,payload BLOB,PRIMARY KEY(thread_id,item_id));`);
    const paths:string[]=[];
    for(const id of [parent,child]){
      const source=id===child?{subagent:{thread_spawn:{parent_thread_id:parent,depth:1,agent_path:'/root/child'}}}:'exec';
      const file=path.join(home,'sessions',`rollout-${id}.jsonl`);paths.push(file);
      fs.writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id,source}})+'\n');fs.utimesSync(file,old,old);
      index.prepare('INSERT INTO threads VALUES(?,?,?,?)').run(id,file,typeof source==='string'?source:JSON.stringify(source),'section');
      history.prepare('INSERT INTO thread_turns VALUES(?,?)').run(id,'turn');
      for(let i=0;i<40;i++)history.prepare('INSERT INTO thread_items VALUES(?,?,?)').run(id,`${i}`.padStart(3,'0'),'history-'+i+'x'.repeat(8000));
      history.prepare('INSERT INTO thread_history_projection_state VALUES(?,?)').run(id,100);
      history.prepare('INSERT INTO thread_realtime_items VALUES(?,?,?)').run(id,'r',Buffer.from([0,1,255]));
    }
    index.prepare('INSERT INTO thread_spawn_edges VALUES(?,?,?)').run(parent,child,'open');index.close();history.close();
    const key=path.join(root,'key'),recipient=path.join(root,'recipient'),cloud=path.join(root,'cloud');fs.mkdirSync(cloud);
    execFileSync('age-keygen',['-o',key],{stdio:'ignore'});fs.writeFileSync(recipient,execFileSync('age-keygen',['-y',key]));
    const catalog=new StorageCatalog(db.sqlite,()=>now),policy={...storagePolicy({STORAGE_LIFECYCLE_ENABLED:'1',STORAGE_INSTANCE_ID:'test',STORAGE_REMOTE_ROOT:'/test',STORAGE_DRIVE_ID:'drive',STORAGE_AGE_RECIPIENT:recipient,STORAGE_AGE_IDENTITY:key}),chunkBytes:64*1024,scratchBytes:8*1024**2};
    const chunks=new StorageChunkStore(catalog,policy,path.join(root,'scratch'),{put:async(file,name)=>{fs.copyFileSync(file,path.join(cloud,path.basename(name)));},get:async(name,file)=>{fs.copyFileSync(path.join(cloud,path.basename(name)),file);}});
    const roots={dataRoot,tenantRoot,hostRootCodexHome:path.join(root,'host'),hostUserId:crypto.randomUUID(),lifecycleRoot:path.join(root,'lifecycle')};
    activateStorage24h(catalog,'test','v9 isolated Codex test');
    if(immediate){
      activateImmediate(catalog,'test','isolated test');
      chunks.transport.commit=async(file,name)=>{await chunks.transport.put(file,name);return path.basename(name);};
    }
    const native=new StorageNativeLifecycle(catalog,chunks,roots,path.join(root,'isolated'),()=>undefined);
    const host={db:db.sqlite,catalog,policy,chunks,roots,native,files:native.files,guardObject:()=>{},writeIndex:()=>{},reader:{assertPresent:async()=>{}},
      source:(item:StorageItem)=>safeStorageMember(storageRoot(catalog,roots,item.user_id,JSON.parse(item.locator_json).root),JSON.parse(item.locator_json).path)} as unknown as StorageHost;
    const publish=()=>{
      const nativeUnits=db.sqlite.prepare('SELECT id,user_id,manifest_sha256 FROM storage_native_units WHERE verified_at IS NOT NULL').all();
      const versions=db.sqlite.prepare('SELECT * FROM storage_versions WHERE verified_at IS NOT NULL').all().map(v=>({id:v.id,account:v.user_id,sha256:v.sha256,bytes:v.logical_bytes,manifestSha256:v.manifest_sha256,manifestJson:v.manifest_json,chunkIds:db.sqlite.prepare('SELECT chunk_id FROM storage_version_chunks WHERE version_id=? ORDER BY ordinal').all(v.id).map(r=>r.chunk_id)}));
      const dir=path.join(roots.lifecycleRoot,'portable-catalog');fs.mkdirSync(dir,{recursive:true});const body=JSON.stringify({format:'pp-portable-catalog-v1',completeSiteBackup:false,nativeUnits,versions,chunks:db.sqlite.prepare('SELECT * FROM storage_chunks').all()}),sha=crypto.createHash('sha256').update(body).digest('hex');
      fs.writeFileSync(path.join(dir,'current.json'),body,{mode:0o600});fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({catalogSha256:sha,latestDescriptor:'/test/recovery/proof',lastPublishedAt:new Date().toISOString(),descriptorProof:{catalogSha256:sha,remote:'/test/recovery/proof',bytes:1,fileId:'fixture'}}),{mode:0o600});resetPortableRecoveryProof(host);
    };
    const id=(await native.archive(cid,'test-engine'))!;assert.ok(id);publish();
    if(!immediate){now+=STORAGE_DAY-1;assert.equal((await runFinalVerification(host,()=>true,()=>{})).attempted,false);now++;}
    const read=chunks.transport.get;if(immediate)chunks.transport.get=async()=>{throw Error('unexpected readback');};
    const purge=native.files.purge.bind(native.files);let calls=0;
    native.files.purge=(replica)=>{if(++calls===2)throw new Error('synthetic release interruption');return purge(replica);};
    let result=await runFinalVerification(host,()=>true,()=>{});assert.equal(result.error,'synthetic release interruption');assert.ok(result.releasedBytes>0);
    assert.ok(db.sqlite.prepare('SELECT 1 FROM storage_replicas WHERE released_at IS NULL').get());
    native.files.purge=purge;now+=120000;
    result=await runFinalVerification(host,()=>true,()=>{});assert.equal(result.error,undefined);assert.ok(result.releasedBytes>0);
    let check=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));assert.equal(check.prepare('SELECT count(*) n FROM thread_items').get()!.n,0);check.close();
    chunks.transport.get=read;
    now++;await native.restore(LEGACY_USER_ID,cid,child,id);if(!immediate)now+=STORAGE_DAY;
    const put=chunks.transport.put;let uploads=0;chunks.transport.put=async(...a)=>{uploads++;return put(...a);};
    result=await runFinalVerification(host,()=>true,()=>{});assert.equal(result.error,undefined);assert.ok(paths.every(p=>!fs.existsSync(p)));assert.equal(uploads,0);
    assert.equal(db.sqlite.prepare('SELECT count(*) n FROM storage_native_units').get()!.n,1);
    if(immediate)return;
    now++;await native.restore(LEGACY_USER_ID,cid,child,id);
    check=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));check.prepare('UPDATE thread_items SET payload=? WHERE thread_id=? AND item_id=?').run('changed retained history',parent,'000');check.close();
    result=await runFinalVerification(host,()=>true,()=>{});assert.equal(result.error,undefined);
    const next=db.sqlite.prepare('SELECT * FROM storage_native_units ORDER BY rowid DESC LIMIT 1').get()!;assert.notEqual(next.id,id);assert.equal(next.state,'verified');assert.ok(paths.every(p=>fs.existsSync(p)));assert.ok(uploads>0);publish();
    check=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));assert.equal(check.prepare('SELECT count(*) n FROM thread_items').get()!.n,80);check.close();
    // Index-only activity after early upload must create a new complete unit;
    // otherwise the old index proof would leave this family blocked forever.
    check=new DatabaseSync(path.join(home,'state_5.sqlite'));check.prepare('UPDATE guardian_review_feedback SET record=? WHERE id=?').run(Buffer.from([1,2,3]),'feedback');check.close();
    result=await runFinalVerification(host,()=>true,()=>{});assert.equal(result.error,undefined);
    assert.equal(db.sqlite.prepare('SELECT state FROM storage_native_units WHERE id=?').get(next.id!)!.state,'stale');
    const replacement=db.sqlite.prepare('SELECT * FROM storage_native_units ORDER BY rowid DESC LIMIT 1').get()!;assert.notEqual(replacement.id,next.id);assert.equal(replacement.state,'verified');publish();
    now+=STORAGE_DAY;for(let n=0;n<2;n++){result=await runFinalVerification(host,()=>true,()=>{});assert.equal(result.error,undefined);}
    check=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));assert.equal(check.prepare('SELECT count(*) n FROM thread_items').get()!.n,0);check.close();
    assert.equal(db.sqlite.prepare('SELECT count(*) n FROM storage_replicas WHERE released_at IS NULL').get()!.n,0);
  }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('unfinished native snapshots re-page all tables after client turn migration only with their original rows',async()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'pp-native-repage-')),db=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
 try{
  db.exec(fs.readFileSync(new URL('./fixtures/native-thread-history-0.167.0.sql',import.meta.url),'utf8'));
  const add=db.prepare('INSERT INTO _sqlx_migrations(version,description,success,checksum,execution_time) VALUES(?,?,1,?,10)');
  for(let n=1;n<=9;n++)add.run(n,'fixture',Buffer.from([n]));
  const id=crypto.randomUUID(),other=crypto.randomUUID(),owner={userId:'fixture',threadIds:[id],engineVersion:'fixture'};
  for(const thread of [id,other]){
   db.prepare("INSERT INTO thread_turns(thread_id,turn_id,rollout_ordinal,status) VALUES(?,'turn',0,'completed')").run(thread);
   db.prepare("INSERT INTO thread_items(thread_id,turn_id,item_id,rollout_ordinal,created_at_ms,item_json) VALUES(?,'turn','item',1,1,'{}')").run(thread);
   db.prepare('INSERT INTO thread_history_projection_state VALUES(?,?,?)').run(thread,4096,1);
   db.prepare('INSERT INTO thread_realtime_items VALUES(?,?,?,?,?,?)').run(thread,'real',2,1,'realtime_session_started','{}');
  }
  const m=nativeHistoryDefinition(home,owner)!,old=nativeHistoryDigests(home,m);
  const refresh=()=>refreshPreparingHistory(home,m,old,owner);
  assert.equal(refresh(),null);
  db.exec('ALTER TABLE thread_turns ADD COLUMN client_turn_id TEXT');
  assert.throws(refresh,/incompatible/);
  add.run(10,'thread turn client id',Buffer.from('235f53959d17b0cbddb2d91311dc64864c07dc9a71a2da1350348dc0a8334fddfa9788811843d1b5b421eb1fb967ceb7','hex'));
  db.prepare('UPDATE thread_turns SET client_turn_id=? WHERE thread_id=?').run('real-client-id',id);
  assert.throws(()=>removeNativeHistoryParts(home,m,old),/incompatible/);
  assert.throws(()=>refreshPreparingHistory(home,m,old,{...owner,userId:'foreign'}),/incompatible/);
  assert.throws(()=>refreshPreparingHistory(home,m,old,{...owner,threadIds:[other]}),/incompatible/);
  db.prepare("UPDATE thread_items SET item_json='changed' WHERE thread_id=?").run(id);
  assert.throws(refresh,/rows_conflict/);
  db.prepare("UPDATE thread_items SET item_json='{}' WHERE thread_id=?").run(id);
  const updated=refresh()!;
  assert.notEqual(updated.digests.thread_turns.sha256,old.thread_turns.sha256);
  assert.deepEqual(updated.history.tables,m.tables);
  const pages=m.tables.map(table=>{const file=path.join(home,table);return {file,page:snapshotNativeHistoryPage(home,updated.history,table,null,file)};});
  removeNativeHistoryParts(home,updated.history,updated.digests);
  for(const {file,page} of pages)await restoreNativeHistoryPage(home,updated.history,page,file);
  assert.deepEqual(nativeHistoryDigests(home,updated.history),updated.digests);
  assert.equal(db.prepare('SELECT client_turn_id FROM thread_turns WHERE thread_id=?').get(id)!.client_turn_id,'real-client-id');
  assert.equal(db.prepare('SELECT count(*) n FROM thread_items WHERE thread_id=?').get(other)!.n,1);
  db.exec("UPDATE _sqlx_migrations SET checksum=X'01' WHERE version=9");
  assert.throws(refresh,/incompatible/);
  db.exec('ALTER TABLE thread_items ADD COLUMN future TEXT');
  assert.throws(refresh,/incompatible/);
 }finally{db.close();fs.rmSync(home,{recursive:true,force:true});}
});

test('migration 9 archives restore through 11, refuse unknown revisions and retain concurrent projection changes',async()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'pp-native-verified-')),db=new DatabaseSync(path.join(home,'thread_history_1.sqlite'));
 try{
  db.exec(fs.readFileSync(new URL('./fixtures/native-thread-history-0.167.0.sql',import.meta.url),'utf8'));
  const add=db.prepare('INSERT INTO _sqlx_migrations(version,description,success,checksum,execution_time) VALUES(?,?,1,?,10)');
  for(let n=1;n<=9;n++)add.run(n,'fixture',Buffer.from([n]));
  const id=crypto.randomUUID(),owner={userId:'fixture',threadIds:[id],engineVersion:'fixture'};
  db.prepare("INSERT INTO thread_turns(thread_id,turn_id,rollout_ordinal,status) VALUES(?,'turn',0,'completed')").run(id);
  db.prepare('INSERT INTO thread_history_projection_state VALUES(?,?,?)').run(id,4096,1);
  const m=nativeHistoryDefinition(home,owner)!,old=nativeHistoryDigests(home,m);
  const pages=m.tables.map(table=>{const file=path.join(home,table);return {file,page:snapshotNativeHistoryPage(home,m,table,null,file)};});
  db.exec('ALTER TABLE thread_turns ADD COLUMN client_turn_id TEXT');
  add.run(10,'turn',Buffer.from('235f53959d17b0cbddb2d91311dc64864c07dc9a71a2da1350348dc0a8334fddfa9788811843d1b5b421eb1fb967ceb7','hex'));
  db.exec('ALTER TABLE thread_history_projection_state ADD COLUMN items_revision TEXT; ALTER TABLE thread_history_projection_state ADD COLUMN items_revision_byte_offset INTEGER');
  add.run(11,'revision',Buffer.from([11]));
  assert.throws(()=>removeNativeHistoryParts(home,m,old),/incompatible/);
  db.prepare('UPDATE _sqlx_migrations SET checksum=? WHERE version=11').run(Buffer.from('8f2255e6def60f62d25ab22149f032e89fda0966b6c1e8bbba77b58b56c388b266b5bd9ff89be690a51bb5f906eb5b10','hex'));
  assert.equal(refreshPreparingHistory(home,m,old,owner)?.populated,false);
  db.exec("UPDATE thread_history_projection_state SET items_revision='edited'");
  assert.throws(()=>removeNativeHistoryParts(home,m,old),/incompatible/);
  assert.equal(db.prepare('SELECT count(*) n FROM thread_turns').get()!.n,1);
  assert.equal(refreshPreparingHistory(home,m,old,owner)?.populated,true);
  db.exec('UPDATE thread_history_projection_state SET items_revision=NULL');
  removeNativeHistoryParts(home,m,old);
  for(const {file,page} of pages)await restoreNativeHistoryPage(home,m,page,file);
  assert.deepEqual(nativeHistoryDigests(home,m),old);
  assert.equal(db.prepare('SELECT items_revision FROM thread_history_projection_state').get()!.items_revision,null);
  add.run(12,'future',Buffer.from([12]));
  await assert.rejects(restoreNativeHistoryPage(home,m,pages[0].page,pages[0].file),/incompatible/);
 }finally{db.close();fs.rmSync(home,{recursive:true,force:true});}
});
