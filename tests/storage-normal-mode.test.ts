import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {AppDatabase,LEGACY_USER_ID} from '../server/db.js';
import {StorageCatalog} from '../server/storage-catalog.js';
import {STORAGE_DAY} from '../server/storage-lifecycle-policy.js';
import {runStorageMaintenance} from '../server/storage-maintenance.js';
import {verifyPortableLegacy} from '../server/storage-recovery-proof.js';
import type {LegacyGeneration} from '../server/storage-legacy-isolation.js';
import type {StorageHost} from '../server/storage-host.js';

const hash=(v:string)=>crypto.createHash('sha256').update(v).digest('hex');
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'normal-storage-')),db=new AppDatabase(path.join(root,'data'),undefined,false),catalog=new StorageCatalog(db.sqlite);
 const lifecycleRoot=path.join(root,'lifecycle'),isolationRoot=path.join(root,'legacy');fs.mkdirSync(lifecycleRoot);
 const rows:LegacyGeneration[]=[];
 for(let i=0;i<2;i++){
  const cid=crypto.randomUUID();db.createConversation(cid,'isolated maintenance fixture');
  const isolated=path.join(isolationRoot,cid,'1'),body='unique preserved fixture '+i;
  fs.mkdirSync(path.join(isolated,'file'),{recursive:true});fs.writeFileSync(path.join(isolated,'file','plan'),body);
  const manifest=JSON.stringify({entries:[{kind:'file',relativePath:'plan',size:Buffer.byteLength(body),sha256:hash(body)}]});
  const row:LegacyGeneration={kind:'conversation',subject_id:cid,generation:1,user_id:LEGACY_USER_ID,manifest_json:manifest,manifest_sha256:hash(manifest),
   remote_drive:'fixture',remote_path:'/fixture/legacy/generation-1-'+hash('cipher'+i)+'.age',archive_sha256:hash('cipher'+i),archive_bytes:120,
   verified_at:Date.now()-4*STORAGE_DAY,isolated_path:isolated,isolated_at:Date.now()-4*STORAGE_DAY,purge_started_at:null,released_at:null,blocked_reason:null};
  rows.push(row);db.sqlite.prepare(`INSERT INTO storage_legacy_generations(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(()=>'?').join(',')})`).run(...Object.values(row));
 }
 const directory=path.join(lifecycleRoot,'portable-catalog');fs.mkdirSync(directory);
 const publish=(mutate?:(v:{legacy:LegacyGeneration[]})=>void)=>{
  const snapshot={format:'pp-portable-catalog-v1',completeSiteBackup:false,versions:[],nativeUnits:[],legacy:structuredClone(rows)};mutate?.(snapshot);
  const body=JSON.stringify(snapshot),sha=hash(body),remote='/fixture/recovery/receipt.json';
  fs.writeFileSync(path.join(directory,'current.json'),body,{mode:0o600});
  fs.writeFileSync(path.join(directory,'state.json'),JSON.stringify({catalogSha256:sha,latestDescriptor:remote,lastPublishedAt:new Date().toISOString(),
   descriptorProof:{remote,bytes:500,fileId:'descriptor',catalogSha256:sha}}),{mode:0o600});
 };
 publish();let checks=0,reads=0;
 const host={db:db.sqlite,catalog,roots:{lifecycleRoot},policy:{graceMs:3*STORAGE_DAY,remoteRoot:'/fixture'},inventory:()=>({}),
  legacyRoots:{isolationRoot},reader:{assertPresent:async()=>{checks++;},stream:async()=>{reads++;throw new Error('successful business bytes must not be read');}}} as unknown as StorageHost;
 db.sqlite.prepare("INSERT INTO storage_scan_state VALUES('maintenance-phase',?,?)").run(JSON.stringify({next:'legacy-purge'}),Date.now());
 return {root,db,catalog,host,rows,publish,counts:()=>({checks,reads}),close(){db.close();fs.rmSync(root,{recursive:true,force:true});}};
}

test('normal pass reclaims one real eligible copy using its portable object proof without whole-site backup or repeated download',async()=>{
 const f=fixture();try{
  const result=await runStorageMaintenance(f.host,{maxItems:1});
  assert.equal(result.conservative,false);assert.equal(result.operationsAttempted,1);assert.ok(result.releasedBytes>0);
  assert.equal(f.rows.filter(r=>fs.existsSync(r.isolated_path!)).length,1);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_backup_points').get()!.n,0);
  assert.deepEqual(f.counts(),{checks:2,reads:0});
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_legacy_generations WHERE released_at IS NOT NULL').get()!.n,1);
 }finally{f.close();}
});

test('normal mode yields before any work and rechecks a foreground restore after cloud metadata returns',async()=>{
 const f=fixture();try{
  const busy=()=>f.db.sqlite.prepare("INSERT OR REPLACE INTO storage_restores(user_id,kind,subject_id,attempt_id,state,stage,started_at,updated_at) VALUES(?,'file','fixture','test','restoring','downloading',?,?)").run(LEGACY_USER_ID,Date.now(),Date.now());
  busy();const first=await runStorageMaintenance(f.host,{maxItems:1});assert.equal(first.yieldedToUser,true);assert.equal(first.operationsAttempted,0);
  f.db.sqlite.prepare('DELETE FROM storage_restores').run();
  f.host.reader.assertPresent=async()=>{busy();};
  const raced=await runStorageMaintenance(f.host,{maxItems:1});assert.equal(raced.yieldedToUser,true);assert.equal(raced.releasedBytes,0);
  assert.ok(f.rows.every(r=>fs.existsSync(r.isolated_path!)));
 }finally{f.close();}
});

test('normal cleanup rejects a different account in the published catalogue and keeps the original grace start',async()=>{
 const f=fixture();try{
  f.publish(s=>{s.legacy[0].user_id='another-account';});
  await assert.rejects(verifyPortableLegacy(f.host,f.rows[0]),/recovery_manifest_pending/);
  const result=await runStorageMaintenance(f.host,{maxItems:1});assert.equal(result.releasedBytes,0);assert.equal(result.operationsAttempted,1);
  assert.ok(f.rows.every(r=>fs.existsSync(r.isolated_path!)));
  assert.equal(f.db.sqlite.prepare('SELECT isolated_at FROM storage_legacy_generations WHERE subject_id=?').get(f.rows[0].subject_id)!.isolated_at,f.rows[0].isolated_at);
 }finally{f.close();}
});

test('normal pass cannot reclaim before three real days even with a valid recovery catalogue',async()=>{
 const f=fixture();try{
  f.db.sqlite.prepare('UPDATE storage_legacy_generations SET isolated_at=?').run(Date.now()-2*STORAGE_DAY);
  // Other phases have no object candidates in this isolated host.
  f.host.roots.tenantRoot=path.join(f.root,'tenants');f.host.roots.hostRootCodexHome=path.join(f.root,'host');
  f.host.roots.hostUserId=crypto.randomUUID();
  const result=await runStorageMaintenance(f.host,{maxItems:1});assert.equal(result.releasedBytes,0);assert.equal(f.counts().reads,0);
  assert.ok(f.rows.every(r=>fs.existsSync(r.isolated_path!)));
 }finally{f.close();}
});

test('changed isolated bytes stay protected while a failed generation does not starve the next one',async()=>{
 const f=fixture();try{
  const first=f.rows[0];fs.appendFileSync(path.join(first.isolated_path!,'file','plan'),' changed');
  const failed=await runStorageMaintenance(f.host,{maxItems:1});
  assert.equal(failed.releasedBytes,0);assert.match(failed.blocked[0].reason,/member_changed/);
  f.db.sqlite.prepare("UPDATE storage_scan_state SET value_json=? WHERE name='maintenance-phase'").run(JSON.stringify({next:'legacy-purge'}));
  const next=await runStorageMaintenance(f.host,{maxItems:1});
  assert.ok(next.releasedBytes>0);assert.equal(next.operationsAttempted,1);
  assert.ok(fs.existsSync(first.isolated_path!));assert.equal(fs.existsSync(f.rows[1].isolated_path!),false);
 }finally{f.close();}
});

test('a later pass on the same host rechecks the current recovery proof',async()=>{
 const f=fixture();try{
  const first=await runStorageMaintenance(f.host,{maxItems:1});assert.ok(first.releasedBytes>0);
  fs.writeFileSync(path.join(f.host.roots.lifecycleRoot!,'portable-catalog','current.json'),'{}');
  f.db.sqlite.prepare("UPDATE storage_scan_state SET value_json=? WHERE name='maintenance-phase'").run(JSON.stringify({next:'legacy-purge'}));
  const later=await runStorageMaintenance(f.host,{maxItems:1});
  assert.equal(later.releasedBytes,0);assert.match(later.blocked[0].reason,/catalog_proof_pending/);
  assert.equal(f.rows.filter(r=>fs.existsSync(r.isolated_path!)).length,1);
 }finally{f.close();}
});

test('phase and subject survive an interrupted pass; cursor is advanced before waiting on cloud',async()=>{
 const f=fixture();try{
  const progress=path.join(f.host.roots.lifecycleRoot!,'maintenance-progress.json');
  fs.writeFileSync(progress,JSON.stringify({state:'running',phase:'legacy',subject:'interrupted-generation',startedAt:1,updatedAt:2}));
  f.host.reader.assertPresent=async()=>{
   const current=JSON.parse(fs.readFileSync(progress,'utf8'));assert.equal(current.state,'running');assert.equal(current.phase,'legacy-purge');
   assert.equal(current.subject,`conversation:${f.rows[0].subject_id}:1`);
   assert.equal(JSON.parse(String(f.db.sqlite.prepare("SELECT value_json FROM storage_scan_state WHERE name='maintenance-phase'").get()!.value_json)).next,'archive');
   throw new Error('storage_cloud_api_network');
  };
  const receipt=await runStorageMaintenance(f.host,{maxItems:1});assert.equal(receipt.operationsAttempted,1);assert.equal(receipt.releasedBytes,0);
  assert.equal(receipt.blocked[0].reason,'storage_cloud_api_network');assert.equal(JSON.parse(fs.readFileSync(progress,'utf8')).state,'finished');
  const audit=f.db.sqlite.prepare("SELECT details_json FROM storage_audit WHERE action='maintenance_interrupted'").get()!;
  assert.equal(JSON.parse(String(audit.details_json)).subject,'interrupted-generation');
 }finally{f.close();}
});

test('old replica failure gets one retry ahead of untouched backlog; fresh failure returns behind it',async()=>{
 const f=fixture();try{
  const ids:string[]=[];
  for(let n=0;n<2;n++){
   const item=f.catalog.enroll({userId:LEGACY_USER_ID,scope:'fixture',sourceKey:String(n),kind:'file',locator:{root:'fixture',path:String(n)},name:String(n)});
   const version=f.catalog.registerVersion(LEGACY_USER_ID,item.id,{sha256:hash(''),bytes:0,fingerprint:'fixture'});
   f.catalog.verifyVersion(LEGACY_USER_ID,version.id,{},[]);
   ids.push(f.catalog.recordIsolation(LEGACY_USER_ID,version.id,path.join(f.root,'replica-'+n),0,Date.now()-4*STORAGE_DAY).id);
  }
  f.catalog.issue('replica-purge',ids[0],LEGACY_USER_ID,'storage_cloud_api_network');
  f.db.sqlite.prepare('UPDATE storage_issues SET last_seen_at=?').run(Date.now()-2*STORAGE_DAY);
  const run=async()=>{
   f.db.sqlite.prepare("UPDATE storage_scan_state SET value_json=? WHERE name='maintenance-phase'").run(JSON.stringify({next:'replica-purge'}));
   return runStorageMaintenance(f.host,{maxItems:1});
  };
  const old=await run();assert.equal(old.blocked[0].id,ids[0]);assert.equal(old.releasedBytes,0);
  const fresh=await run();assert.equal(fresh.blocked[0].id,ids[1]);assert.equal(fresh.releasedBytes,0);
 }finally{f.close();}
});

test('an old owned native failure gets one retry ahead of unattempted threads across the native scan',async()=>{
 const f=fixture();try{
  const home=path.join(f.root,'native');fs.mkdirSync(home);
  Object.assign(f.host.roots,{hostRootCodexHome:home,hostUserId:LEGACY_USER_ID,tenantRoot:path.join(f.root,'tenants')});
  const project=f.db.createProject(crypto.randomUUID(),LEGACY_USER_ID,'native retry',home);
  const ids:Array<{cid:string;thread:string}>=[];
  for(let n=0;n<2;n++){
   const cid=crypto.randomUUID(),thread=crypto.randomUUID();f.db.createConversation(cid,'native retry',undefined,LEGACY_USER_ID,project.id);
   f.db.sqlite.prepare('UPDATE conversations SET codex_thread_id=? WHERE id=?').run(thread,cid);ids.push({cid,thread});
  }
  f.db.sqlite.prepare("UPDATE projects SET executor_id='local-host' WHERE user_id=?").run(LEGACY_USER_ID);
  f.catalog.issue('native-archive',`${ids[0].cid}:${ids[0].thread}`,LEGACY_USER_ID,'storage_cloud_api_network');
  f.db.sqlite.prepare('UPDATE storage_issues SET last_seen_at=?').run(Date.now()-2*STORAGE_DAY);
  f.db.sqlite.prepare("INSERT INTO storage_scan_state VALUES(?,'{}',?)").run(`native-attempt:${LEGACY_USER_ID}:${ids[0].thread}`,Date.now()-2*STORAGE_DAY);
  const attempted:string[]=[];f.host.native={archive:async(_cid:string,_version:string,thread:string)=>{attempted.push(thread);throw new Error('storage_cloud_api_network');}} as unknown as StorageHost['native'];
  const run=()=>{f.db.sqlite.prepare("UPDATE storage_scan_state SET value_json=? WHERE name='maintenance-phase'").run(JSON.stringify({next:'native'}));return runStorageMaintenance(f.host,{maxItems:1});};
  assert.equal((await run()).operationsAttempted,1);assert.deepEqual(attempted,[ids[0].thread]);
  assert.equal((await run()).operationsAttempted,1);assert.deepEqual(attempted,ids.map(v=>v.thread));
 }finally{f.close();}
});

test('tick defers a real inventory writer conflict, persists its outcome and resumes under the original lock',async()=>{
 const {spawn}=await import('node:child_process');const {once}=await import('node:events');
 const f=fixture();let writer:ReturnType<typeof spawn>|undefined;
 try{
  const item=f.catalog.enroll({userId:LEGACY_USER_ID,scope:'test',sourceKey:'existing',kind:'file',locator:{root:'fixture',path:'existing'},name:'fixture'});
  f.catalog.link(LEGACY_USER_ID,item.id,'path','existing');
  const file=String(f.db.sqlite.prepare('PRAGMA database_list').get()!.file);
  writer=spawn(process.execPath,['--input-type=module','-e',`import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);db.exec('BEGIN IMMEDIATE');process.stdout.write('ready\\n');setTimeout(()=>{db.exec('COMMIT');db.close()},400);`,file],{stdio:['ignore','pipe','ignore']});
  const ended=once(writer,'exit');await once(writer.stdout!,'data');
  f.db.sqlite.exec('PRAGMA busy_timeout=20');
  assert.doesNotThrow(()=>f.catalog.link(LEGACY_USER_ID,item.id,'path','existing'));
  assert.equal(f.catalog.item(LEGACY_USER_ID,item.id).last_used_at,item.last_used_at);
  f.host.inventory=()=>{f.catalog.issue('probe','inventory',null,'synthetic');return {} as ReturnType<StorageHost['inventory']>;};
  const first=await runStorageMaintenance(f.host,{maxItems:1});await ended;
  assert.equal(first.outcome,'deferred');assert.equal(first.failurePhase,'inventory');assert.equal(first.error,'storage_database_busy');assert.equal(first.operationsAttempted,0);
  assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) n FROM storage_audit WHERE action='maintenance_pass'").get()!.n,0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.host.roots.lifecycleRoot!,'maintenance-progress.json'),'utf8')).state,'deferred');
  const next=await runStorageMaintenance(f.host,{maxItems:1});assert.equal(next.outcome,'completed');assert.equal(next.operationsAttempted,1);assert.ok(next.releasedBytes>0);
  assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) n FROM storage_audit WHERE action='maintenance_interrupted'").get()!.n,1);
 }finally{if(writer?.exitCode===null)writer.kill();f.close();}
});

test('receipt contention retries metadata only; primary errors keep independent failure receipts',async()=>{
 const f=fixture();try{
  const audit=f.catalog.audit.bind(f.catalog);let calls=0;
  f.catalog.audit=(...args)=>{if(args[3]==='maintenance_pass' && calls++===0)throw Object.assign(new Error('database is locked'),{code:'SQLITE_BUSY'});return audit(...args);};
  const result=await runStorageMaintenance(f.host,{maxItems:1});assert.equal(result.outcome,'completed');assert.equal(result.operationsAttempted,1);assert.deepEqual(f.counts(),{checks:2,reads:0});
  f.host.inventory=()=>{throw new Error('original_inventory_failure');};
  f.catalog.audit=(...args)=>{if(args[3]==='maintenance_failed')throw new Error('secondary_audit_failure');return audit(...args);};
  await assert.rejects(runStorageMaintenance(f.host,{maxItems:1}),/original_inventory_failure/);
  const receipt=JSON.parse(fs.readFileSync(path.join(f.host.roots.lifecycleRoot!,'last-maintenance.json'),'utf8'));
  assert.equal(receipt.outcome,'failed');assert.equal(receipt.auditPending,true);
  // The same flock is usable after both success and failure.
  f.catalog.audit=audit;f.host.inventory=()=>({} as ReturnType<StorageHost['inventory']>);
  assert.equal((await runStorageMaintenance(f.host,{maxItems:1})).outcome,'completed');
 }finally{f.close();}
});
