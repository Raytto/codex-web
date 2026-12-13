import {prepareEventBatch,archiveEventBatch} from '../server/storage-events.js';
import {Readable} from 'node:stream';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {AppDatabase,LEGACY_USER_ID} from '../server/db.js';
import {StorageCatalog} from '../server/storage-catalog.js';
import {StorageChunkStore} from '../server/storage-chunks.js';
import {StorageFileLifecycle} from '../server/storage-file-lifecycle.js';
import {storagePolicy,STORAGE_DAY} from '../server/storage-lifecycle-policy.js';
import {activateStorage24h,migrateObservationWindows} from '../server/storage-protection-policy.js';
import {assertFinalProof,verifyFinalVersion} from '../server/storage-final-proof.js';
import {discoverFinalQueue,runFinalVerification} from '../server/storage-final-queue.js';
import {openStorageUsageGap,closeStorageUsageGap} from '../server/storage-access-monitor.js';
import type {StorageHost} from '../server/storage-host.js';
import {runStorageMaintenance} from '../server/storage-maintenance.js';

function fixture(active=true){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-final24-')),local=path.join(root,'local'),remote=path.join(root,'remote');fs.mkdirSync(local);fs.mkdirSync(remote);
 const key=path.join(root,'key'),recipient=path.join(root,'recipient');execFileSync('age-keygen',['-o',key],{stdio:'ignore'});fs.writeFileSync(recipient,execFileSync('age-keygen',['-y',key]));
 const db=new AppDatabase(path.join(root,'data'),undefined,false);let now=Date.now(),puts=0,gets=0,corrupt=false,busy=false,onGet=()=>{};
 const catalog=new StorageCatalog(db.sqlite,()=>now),policy={...storagePolicy({STORAGE_LIFECYCLE_ENABLED:'1',STORAGE_INSTANCE_ID:'fixture',STORAGE_REMOTE_ROOT:'/fixture',STORAGE_DRIVE_ID:'d',STORAGE_AGE_RECIPIENT:recipient,STORAGE_AGE_IDENTITY:key}),chunkBytes:4096,scratchBytes:1024*1024};
 if(active)activateStorage24h(catalog,'fixture','isolated test');
 const store=new StorageChunkStore(catalog,policy,path.join(root,'scratch'),{
  put:async(file,name)=>{puts++;fs.copyFileSync(file,path.join(remote,path.basename(name)));},
  get:async(name,file)=>{gets++;onGet();fs.copyFileSync(path.join(remote,path.basename(name)),file);if(corrupt)fs.appendFileSync(file,'bad');}
 });
 const guard=()=>{if(busy)throw new Error('storage_active_object_lease');};
 const files=new StorageFileLifecycle(catalog,store,path.join(root,'isolated'),()=>local,guard);
 const source=path.join(local,'original'),body=crypto.randomBytes(10003);fs.writeFileSync(source,body);
 const item=catalog.enroll({userId:LEGACY_USER_ID,scope:'fixture',sourceKey:'file',kind:'file',locator:{root:'fixture',path:'original'},name:'original',trustedUsedAt:now-100*STORAGE_DAY});
 const host={db:db.sqlite,catalog,policy,chunks:store,files,roots:{lifecycleRoot:root},source:(i:{locator_json:string})=>path.join(local,JSON.parse(i.locator_json).path),guardObject:guard,writeIndex:()=>{},inventory:()=>({}),reader:{assertPresent:async()=>{}},legacyRoots:{}} as unknown as StorageHost;
 const proof=(version:string)=>{
  db.sqlite.prepare("INSERT OR IGNORE INTO storage_backup_points(id,instance_id,created_at,manifest_json,manifest_sha256,verified_at,kind,state) VALUES('fixture','fixture',1,'{}','proof',1,'fixture','verified')").run();
  db.sqlite.prepare("INSERT OR IGNORE INTO storage_backup_materials VALUES('fixture',?,?,?,'fixture')").run(version,LEGACY_USER_ID,version);
 };
 return {root,db,catalog,host,files,store,item,source,body,proof,advance:(ms:number)=>{now+=ms;},counts:()=>({gets,puts}),corrupt:(v:boolean)=>{corrupt=v;},busy:(v:boolean)=>{busy=v;},onGet:(fn:()=>void)=>{onGet=fn;},close:()=>{db.close();fs.rmSync(root,{recursive:true,force:true});}};
}
test('24h boundary requires fresh full cloud readback and releases all exact copies in one reserved turn',async()=>{
 const f=fixture();try{
  const replica=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(replica.version_id);const first=f.counts();
  f.advance(STORAGE_DAY-1);let attempted=0;
  assert.equal((await runFinalVerification(f.host,()=>{attempted++;return true;},()=>{})).attempted,false);assert.equal(attempted,0);assert.ok(fs.existsSync(replica.path));
  f.advance(1);const result=await runFinalVerification(f.host,()=>{attempted++;return true;},()=>{});
  assert.equal(result.error,undefined);assert.equal(attempted,1);assert.equal(result.releasedBytes,replica.allocated_bytes);assert.ok(!fs.existsSync(replica.path));
  assert.equal(f.counts().gets-first.gets,3);assert.equal(f.counts().puts,first.puts);assert.deepEqual(fs.readdirSync(f.store.scratch),[]);
  assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).attempted,false);
 }finally{f.close();}
});
test('corrupt final download keeps the trusted original, removes temp, and retries without uploading',async()=>{
 const f=fixture();try{
  const r=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(r.version_id);f.advance(STORAGE_DAY);const before=f.counts();f.corrupt(true);
  const failed=await runFinalVerification(f.host,()=>true,()=>{});assert.match(failed.error!,/ciphertext_hash_mismatch/);assert.ok(fs.existsSync(r.path));assert.deepEqual(fs.readdirSync(f.store.scratch),[]);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_final_proofs').get()!.n,0);f.corrupt(false);f.advance(120000);
  const recovered=await runFinalVerification(f.host,()=>true,()=>{});assert.equal(recovered.error,undefined);assert.equal(recovered.releasedBytes,r.allocated_bytes);assert.equal(f.counts().puts,before.puts);
 }finally{f.close();}
});
test('read during cloud verification invalidates proof, retains original and starts a real new 24h window',async()=>{
 const f=fixture();try{
  const r=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(r.version_id);f.advance(STORAGE_DAY);
  let once=false;f.onGet(()=>{if(!once){once=true;f.catalog.touch(LEGACY_USER_ID,f.item.id,'user-read');}});
  const result=await runFinalVerification(f.host,()=>true,()=>{});assert.match(result.error!,/usage_or_version_changed/);assert.ok(fs.existsSync(r.path));
  f.advance(STORAGE_DAY-1);assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).attempted,false);f.advance(1);f.onGet(()=>{});
  assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).error,undefined);assert.ok(!fs.existsSync(r.path));
 }finally{f.close();}
});
test('rewarm inode and mtime change reuse exact version; changed content gets a new protected version',async()=>{
 const f=fixture();try{
  const r=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(r.version_id);f.advance(STORAGE_DAY);await runFinalVerification(f.host,()=>true,()=>{});
  await f.files.restore(LEGACY_USER_ID,f.item.id,'user-read');const uploads=f.counts().puts;
  fs.utimesSync(f.source,new Date(),new Date());f.advance(STORAGE_DAY);
  const reused=await runFinalVerification(f.host,()=>true,()=>{});assert.equal(reused.error,undefined);assert.equal(f.catalog.item(LEGACY_USER_ID,f.item.id).current_version,r.version_id);assert.equal(f.counts().puts,uploads);assert.ok(!fs.existsSync(f.source));
  f.advance(1);await f.files.restore(LEGACY_USER_ID,f.item.id,'user-read');fs.appendFileSync(f.source,'changed content');f.catalog.touch(LEGACY_USER_ID,f.item.id,'write');f.advance(STORAGE_DAY);
  const changed=await runFinalVerification(f.host,()=>true,()=>{});assert.match(changed.error!,/version_replaced/);
  const next=f.catalog.item(LEGACY_USER_ID,f.item.id).current_version!;assert.notEqual(next,r.version_id);f.proof(next);const isolated=f.db.sqlite.prepare('SELECT path FROM storage_replicas WHERE version_id=? AND released_at IS NULL').get(next)!;
  assert.ok(fs.existsSync(String(isolated.path)));assert.throws(()=>assertFinalProof(f.catalog,LEGACY_USER_ID,next),/protection_pending/);
  f.advance(STORAGE_DAY);for(let n=0;n<2;n++)await runFinalVerification(f.host,()=>true,()=>{});
  assert.ok(!fs.existsSync(String(isolated.path)));assert.ok(f.counts().puts>uploads);
 }finally{f.close();}
});
test('proof can survive a brief release lock, but cannot survive later use or foreign ownership',async()=>{
 const f=fixture();try{
  const r=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(r.version_id);f.advance(STORAGE_DAY);
  await verifyFinalVersion(f.host,LEGACY_USER_ID,r.version_id,()=>{});const gets=f.counts().gets;
  f.busy(true);assert.throws(()=>f.files.purge(r),/active_object_lease/);f.busy(false);
  await verifyFinalVersion(f.host,LEGACY_USER_ID,r.version_id,()=>{});assert.equal(f.counts().gets,gets);
  await assert.rejects(verifyFinalVersion(f.host,'different-account',r.version_id,()=>{}),/version_not_found/);
  f.catalog.touch(LEGACY_USER_ID,f.item.id,'resume');assert.throws(()=>f.files.purge(r),/in_grace/);assert.ok(fs.existsSync(r.path));
 }finally{f.close();}
});
test('audited observation migration preserves unknown guards, last-used time and first-cold 15/30/60 days',()=>{
 const f=fixture(false);try{
  const last=f.item.last_used_at;openStorageUsageGap(f.catalog,[f.item.id]);closeStorageUsageGap(f.catalog);const old=f.catalog.item(LEGACY_USER_ID,f.item.id).usage_not_before;
  const unknown=f.catalog.enroll({userId:LEGACY_USER_ID,scope:'fixture',sourceKey:'unknown',kind:'recovery',locator:{root:'fixture',path:'unknown'},name:'unknown'});
  f.db.sqlite.prepare('UPDATE storage_items SET usage_not_before=? WHERE id=?').run(old+100*STORAGE_DAY,unknown.id);
  activateStorage24h(f.catalog,'fixture','explicit test');let r=migrateObservationWindows(f.catalog);assert.equal(r.changed,1);
  assert.equal(f.catalog.item(LEGACY_USER_ID,f.item.id).usage_not_before,old-14*STORAGE_DAY);assert.equal(f.catalog.item(LEGACY_USER_ID,f.item.id).last_used_at,last);
  assert.equal(f.catalog.item(LEGACY_USER_ID,unknown.id).usage_not_before,old+100*STORAGE_DAY);assert.equal(unknown.retention_days,60);assert.equal(f.item.retention_days,15);
  assert.equal(migrateObservationWindows(f.catalog).changed,0);
  // A still-running old observer closes a subsequent gap under its old code.
  f.advance(STORAGE_DAY);const closed=f.catalog.now();f.db.sqlite.prepare('UPDATE storage_items SET usage_not_before=? WHERE id=?').run(closed+15*STORAGE_DAY,f.item.id);
  f.catalog.audit(LEGACY_USER_ID,f.item.id,null,'usage_observation_gap',0,{to:closed,safeAfter:closed+15*STORAGE_DAY});
  r=migrateObservationWindows(f.catalog);assert.equal(r.changed,1);assert.equal(f.catalog.item(LEGACY_USER_ID,f.item.id).usage_not_before,closed+STORAGE_DAY);
 }finally{f.close();}
});
test('an unexplained larger guard cannot be washed away by multiple later gap audits',()=>{
 const f=fixture();try{
  const now=f.catalog.now(),until=now+90*STORAGE_DAY;f.db.sqlite.prepare('UPDATE storage_items SET usage_not_before=? WHERE id=?').run(until,f.item.id);
  for(let n=0;n<2;n++){f.catalog.audit(LEGACY_USER_ID,f.item.id,null,'usage_observation_gap',0,{to:now,safeAfter:now+15*STORAGE_DAY});migrateObservationWindows(f.catalog);}
  assert.equal(f.catalog.item(LEGACY_USER_ID,f.item.id).usage_not_before,until);
 }finally{f.close();}
});
test('reserved final verification runs ahead of phase inventory and consumes at most one object',async()=>{
 const f=fixture();try{
  const r=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(r.version_id);f.advance(STORAGE_DAY);
  f.host.inventory=()=>{throw new Error('inventory should not starve final verification');};
  const result=await runStorageMaintenance(f.host,{maxItems:1,budgetMs:120000});assert.equal(result.operationsAttempted,1);assert.equal(result.releasedBytes,r.allocated_bytes);assert.equal(result.outcome,'completed');
 }finally{f.close();}
});
test('final local fingerprint change invalidates reusable readback proof even with identical bytes',async()=>{
 const f=fixture();try{
  const r=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(r.version_id);f.advance(STORAGE_DAY);await verifyFinalVersion(f.host,LEGACY_USER_ID,r.version_id,()=>{});
  const st=fs.statSync(r.path);fs.utimesSync(r.path,st.atime,new Date(st.mtimeMs+1000));
  assert.throws(()=>f.files.purge(r),/final_readback_required/);assert.ok(fs.existsSync(r.path));
  const gets=f.counts().gets;await verifyFinalVersion(f.host,LEGACY_USER_ID,r.version_id,()=>{});assert.equal(f.counts().gets-gets,3);f.files.purge(r);
 }finally{f.close();}
});
test('final cloud verification may outlive object-start budget and still cleans in that same pass',async()=>{
 const f=fixture();try{
  const r=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(r.version_id);f.advance(STORAGE_DAY);
  const get=f.store.transport.get;f.store.transport.get=async(...args)=>{await new Promise(resolve=>setTimeout(resolve,75));return get(...args);};
  const result=await runStorageMaintenance(f.host,{maxItems:1,budgetMs:100});assert.equal(result.blockedCount,0);assert.equal(result.operationsAttempted,1);
  assert.ok(result.finishedAt-result.startedAt>100);assert.equal(result.releasedBytes,r.allocated_bytes);assert.ok(!fs.existsSync(r.path));
 }finally{f.close();}
});
test('partial network download and old interrupted temp are scoped, cleaned, and do not turn into proof',async()=>{
 const f=fixture();try{
  const r=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(r.version_id);f.advance(STORAGE_DAY);
  const chunk=String(f.db.sqlite.prepare('SELECT chunk_id FROM storage_version_chunks WHERE version_id=? ORDER BY ordinal LIMIT 1').get(r.version_id)!.chunk_id);
  fs.writeFileSync(path.join(f.store.scratch,chunk+'.final-verify'),'interrupted');fs.writeFileSync(path.join(f.store.scratch,'unrelated'),'retained');
  const get=f.store.transport.get;f.store.transport.get=async(_remote,file)=>{fs.writeFileSync(file,'partial download');throw new Error('network failed');};
  const first=await runFinalVerification(f.host,()=>true,()=>{});assert.equal(first.error,'network failed');assert.deepEqual(fs.readdirSync(f.store.scratch),['unrelated']);assert.ok(fs.existsSync(r.path));
  f.advance(120000);f.store.transport.get=get;assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).error,undefined);assert.deepEqual(fs.readdirSync(f.store.scratch),['unrelated']);
 }finally{f.close();}
});
test('foreground admission is zero cloud operations; a failed old candidate rotates behind another due object',async()=>{
 const f=fixture();try{
  const first=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(first.version_id);
  const secondFile=path.join(path.dirname(f.source),'second');fs.writeFileSync(secondFile,'second unique');
  const second=f.catalog.enroll({userId:LEGACY_USER_ID,scope:'fixture',sourceKey:'second',kind:'file',locator:{root:'fixture',path:'second'},name:'second',trustedUsedAt:f.catalog.now()-100*STORAGE_DAY});
  const secondReplica=await f.files.archive(LEGACY_USER_ID,second.id);f.proof(secondReplica.version_id);f.advance(STORAGE_DAY);
  const gets=f.counts().gets;assert.equal((await runFinalVerification(f.host,()=>false,()=>{})).attempted,false);assert.equal(f.counts().gets,gets);
  const get=f.store.transport.get;let failed=false;f.store.transport.get=async(...a)=>{if(!failed){failed=true;throw new Error('network failed');}return get(...a);};
  assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).error,'network failed');
  assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).error,undefined);
  assert.equal(f.db.sqlite.prepare("SELECT count(*) n FROM storage_final_queue WHERE state='completed'").get()!.n,1);
  f.advance(120000);assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).error,undefined);
  assert.equal(f.db.sqlite.prepare("SELECT count(*) n FROM storage_final_queue WHERE state='completed'").get()!.n,2);
 }finally{f.close();}
});

test('old owned purge failures inherit one retry priority without resetting new attempts or accepting foreign issues',async()=>{
 const f=fixture();try{
  const r=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(r.version_id);
  f.catalog.issue('replica-purge',r.id,LEGACY_USER_ID,'storage_cloud_api_network');
  const old=f.catalog.now();f.advance(2*STORAGE_DAY);
  const native=crypto.randomUUID();f.db.sqlite.prepare("INSERT INTO storage_native_units(id,user_id,conversation_id,created_at,last_used_at,retention_days,state,verified_at) VALUES(?,?,?,1,1,15,'isolated',1)").run(native,LEGACY_USER_ID,'fixture');
  f.catalog.issue('native-purge',native,LEGACY_USER_ID,'storage_cloud_api_network');f.db.sqlite.prepare("UPDATE storage_issues SET last_seen_at=? WHERE scope='native-purge' AND source_key=?").run(old,native);
  discoverFinalQueue(f.host);
  const nq=f.db.sqlite.prepare("SELECT attempt_at,failures FROM storage_final_queue WHERE kind='native' AND subject_id=?").get(native)!;assert.equal(nq.attempt_at,old);assert.equal(nq.failures,1);
  const q=f.db.sqlite.prepare("SELECT attempt_at,failures FROM storage_final_queue WHERE kind='file' AND subject_id=?").get(r.version_id)!;assert.equal(q.attempt_at,old);assert.equal(q.failures,1);
  f.db.sqlite.prepare("UPDATE storage_final_queue SET attempt_at=?,failures=2 WHERE kind='native' AND subject_id=?").run(f.catalog.now(),native);discoverFinalQueue(f.host);
  assert.equal(f.db.sqlite.prepare("SELECT attempt_at FROM storage_final_queue WHERE kind='native' AND subject_id=?").get(native)!.attempt_at,f.catalog.now());
  assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).error,undefined);assert.ok(!fs.existsSync(r.path));
  assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) n FROM storage_audit WHERE action='final_queue_retry_inherited'").get()!.n,2);
  const foreign=crypto.randomUUID();f.db.sqlite.prepare("INSERT INTO storage_native_units(id,user_id,conversation_id,created_at,last_used_at,retention_days,state,verified_at) VALUES(?,?,?,1,1,15,'isolated',1)").run(foreign,LEGACY_USER_ID,'fixture');
  f.catalog.issue('native-purge',foreign,'different-owner','storage_cloud_api_network');discoverFinalQueue(f.host);
  assert.equal(f.db.sqlite.prepare("SELECT attempt_at FROM storage_final_queue WHERE kind='native' AND subject_id=?").get(foreign)!.attempt_at,null);
 }finally{f.close();}
});

test('a changed rewarm uploads while its real 24h use hold is pending, retains source, then cleans after parallel holds',async()=>{
 const f=fixture();try{
  const r=await f.files.archive(LEGACY_USER_ID,f.item.id);f.proof(r.version_id);f.advance(STORAGE_DAY);await runFinalVerification(f.host,()=>true,()=>{});
  f.advance(1);await f.files.restore(LEGACY_USER_ID,f.item.id,'user-read');fs.appendFileSync(f.source,'new warm bytes');f.catalog.touch(LEGACY_USER_ID,f.item.id,'write');
  const before=f.counts();const prepare=await runFinalVerification(f.host,()=>true,()=>{});assert.equal(prepare.error,undefined);assert.equal(prepare.releasedBytes,0);assert.ok(fs.existsSync(f.source));
  const version=f.catalog.item(LEGACY_USER_ID,f.item.id).current_version!;assert.notEqual(version,r.version_id);f.proof(version);assert.ok(f.counts().puts>before.puts);
  f.advance(STORAGE_DAY-1);assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).attempted,false);assert.ok(fs.existsSync(f.source));f.advance(1);
  for(let n=0;n<2;n++)assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).error,undefined);
  assert.ok(!fs.existsSync(f.source));assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_replicas WHERE released_at IS NULL').get()!.n,0);
 }finally{f.close();}
});

test('event source rows and exact local JSONL survive 23h59, then full cloud proof prunes and releases in one turn',async()=>{
 const f=fixture();try{
  const cid=crypto.randomUUID(),jid=crypto.randomUUID();f.db.createConversation(cid,'24h event fixture');f.db.createJob(jid,cid);
  for(let n=0;n<3;n++)f.db.appendEvent(jid,'progress',{fixture:n});
  f.db.sqlite.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(jid);
  f.db.sqlite.prepare('UPDATE job_events SET created_at=? WHERE job_id=?').run(new Date(f.catalog.now()-40*STORAGE_DAY).toISOString(),jid);
  const batch=prepareEventBatch(f.catalog,jid,path.dirname(f.source))!;
  assert.equal(await archiveEventBatch(f.files,batch),0);const version=f.catalog.item(LEGACY_USER_ID,batch.item_id).current_version!;f.proof(version);
  f.advance(STORAGE_DAY-1);assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).releasedBytes,0);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM job_events WHERE job_id=?').get(jid)!.n,3);
  f.advance(1);const result=await runFinalVerification(f.host,()=>true,()=>{});assert.equal(result.error,undefined);assert.ok(result.releasedBytes>0);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM job_events WHERE job_id=?').get(jid)!.n,0);assert.equal(f.db.sqlite.prepare('SELECT high_water FROM job_event_sequences WHERE job_id=?').get(jid)!.high_water,3);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_replicas WHERE released_at IS NULL').get()!.n,0);assert.deepEqual(fs.readdirSync(f.store.scratch),[]);
  // A restored generated partition is not an editable replacement for history.
  // Unexpected local edits must not mutate the immutable batch's cloud binding.
  f.advance(1);const source=await f.files.restore(LEGACY_USER_ID,batch.item_id,'user-read');
  const uploads=f.counts().puts;fs.appendFileSync(source,'local unexpected edit');
  await assert.rejects(f.files.prepareRewarm(LEGACY_USER_ID,batch.item_id),/event_local_content_changed/);
  assert.equal(f.catalog.item(LEGACY_USER_ID,batch.item_id).current_version,version);assert.equal(f.counts().puts,uploads);assert.ok(fs.existsSync(source));
 }finally{f.close();}
});
test('legacy raw voice final readback keeps local bytes on corruption and cleans after real 24h without extra quarantine',async()=>{
 const f=fixture();try{
  const id=crypto.randomUUID(),isolation=path.join(f.root,'legacy'),local=path.join(isolation,LEGACY_USER_ID,id,'1','recording');fs.mkdirSync(path.dirname(local),{recursive:true});fs.writeFileSync(local,'synthetic voice bytes');
  const cipher=path.join(f.root,'legacy.age');execFileSync('age',['-R',f.store.policy.recipient,'-o',cipher,local]);const ciphertext=fs.readFileSync(cipher),sha=(b:string|Buffer)=>crypto.createHash('sha256').update(b).digest('hex');
  const manifest=JSON.stringify({format:'pp-legacy-voice-v1',userId:LEGACY_USER_ID,id,generation:1,path:`voice-recordings/${LEGACY_USER_ID}/recording`,size:fs.statSync(local).size,sha256:sha(fs.readFileSync(local))});
  const row={kind:'voice',subject_id:id,generation:1,user_id:LEGACY_USER_ID,manifest_json:manifest,manifest_sha256:sha(manifest),remote_drive:'d',remote_path:'/fixture/legacy/'+sha(ciphertext)+'.age',archive_sha256:sha(ciphertext),archive_bytes:ciphertext.length,verified_at:f.catalog.now(),isolated_path:local,isolated_at:f.catalog.now()};
  f.db.sqlite.prepare(`INSERT INTO storage_legacy_generations(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(()=>'?').join(',')})`).run(...Object.values(row));
  const dir=path.join(f.root,'portable-catalog');fs.mkdirSync(dir);const body=JSON.stringify({format:'pp-portable-catalog-v1',completeSiteBackup:false,versions:[],nativeUnits:[],legacy:[row]}),hash=sha(body);
  fs.writeFileSync(path.join(dir,'current.json'),body,{mode:0o600});fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({catalogSha256:hash,latestDescriptor:'/fixture/recovery/proof',lastPublishedAt:new Date().toISOString(),descriptorProof:{remote:'/fixture/recovery/proof',bytes:1,fileId:'fixture',catalogSha256:hash}}),{mode:0o600});
  f.host.legacyRoots.isolationRoot=isolation;f.host.legacyRoots.voiceIsolationRoot=isolation;let reads=0,corrupt=true;f.host.reader.stream=async()=>{reads++;const b=Buffer.from(ciphertext);if(corrupt)b[0]^=1;return Readable.from(b);};
  f.advance(STORAGE_DAY-1);assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).attempted,false);assert.equal(reads,0);
  f.advance(1);assert.ok((await runFinalVerification(f.host,()=>true,()=>{})).error);assert.ok(fs.existsSync(local));corrupt=false;f.advance(120000);
  const result=await runFinalVerification(f.host,()=>true,()=>{});assert.equal(result.error,undefined);assert.ok(result.releasedBytes>0);assert.ok(!fs.existsSync(local));assert.equal(reads,2);assert.ok(fs.existsSync(cipher),'cloud fixture is retained');
 }finally{f.close();}
});

test('busy final backlog cannot starve import, ordinary archive or rewarm preparation',async()=>{
 const f=fixture();try{
  for(let n=0;n<300;n++)f.db.sqlite.prepare("INSERT INTO storage_final_queue(kind,subject_id,user_id,queued_at) VALUES('file',?,?,?)").run(crypto.randomUUID(),LEGACY_USER_ID,f.catalog.now());
  const cid=crypto.randomUUID();f.db.createConversation(cid,'fairness fixture');
  f.db.sqlite.prepare("UPDATE conversation_storage SET manifest_json='{}',verified_at=? WHERE conversation_id=?").run(new Date().toISOString(),cid);
  f.db.sqlite.prepare("INSERT INTO storage_final_queue(kind,subject_id,user_id,queued_at) VALUES('rewarm-file',?,?,?)").run(f.item.id,LEGACY_USER_ID,f.catalog.now());
  let imports=0,archives=0,prepares=0;
  f.host.importConversation=async()=>{imports++;};
  f.host.files.archive=async()=>{archives++;throw new Error('fixture_archive_network');};
  f.host.files.prepareRewarm=async()=>{prepares++;throw new Error('fixture_prepare_network');};
  const receipts=[];
  for(let n=0;n<18;n++){receipts.push(await runStorageMaintenance(f.host,{maxItems:1}));f.advance(120000);}
  assert.ok(imports>0,'ordinary import must receive a turn');assert.ok(archives>0,'first archive must receive a turn');
  assert.ok(prepares>0,'prepare must not sit behind hundreds of release candidates');
  assert.ok(receipts.some(r=>r.blocked.some(b=>b.scope==='final-verification'&&b.id.startsWith('file:'))));
  assert.ok(receipts.every(r=>r.operationsAttempted<=1));
  f.db.sqlite.prepare("INSERT INTO storage_restores(user_id,kind,subject_id,attempt_id,state,stage,started_at,updated_at) VALUES(?,'file','fixture','attempt','restoring','downloading',?,?)").run(LEGACY_USER_ID,Date.now(),Date.now());
  const busy=await runStorageMaintenance(f.host,{maxItems:1});assert.equal(busy.operationsAttempted,0);assert.equal(busy.yieldedToUser,true);
 }finally{f.close();}
});

for(const mode of ['history','unknown','trash','reappeared'] as const)test(`legacy missing ${mode} is classified before streaming and never claims new bytes`,async()=>{
 const f=fixture();try{
  const id=crypto.randomUUID(),isolation=path.join(f.root,'legacy'),local=path.join(isolation,LEGACY_USER_ID,id,'1','recording');fs.mkdirSync(path.dirname(local),{recursive:true});fs.writeFileSync(local,'synthetic voice bytes');
  const cipher=path.join(f.root,'legacy.age');execFileSync('age',['-R',f.store.policy.recipient,'-o',cipher,local]);const ciphertext=fs.readFileSync(cipher),sha=(b:string|Buffer)=>crypto.createHash('sha256').update(b).digest('hex');
  const manifest=JSON.stringify({format:'pp-legacy-voice-v1',userId:LEGACY_USER_ID,id,generation:1,path:`voice-recordings/${LEGACY_USER_ID}/recording`,size:fs.statSync(local).size,sha256:sha(fs.readFileSync(local))});
  const row={kind:'voice',subject_id:id,generation:1,user_id:LEGACY_USER_ID,manifest_json:manifest,manifest_sha256:sha(manifest),remote_drive:'d',remote_path:'/fixture/legacy/'+sha(ciphertext)+'.age',archive_sha256:sha(ciphertext),archive_bytes:ciphertext.length,verified_at:f.catalog.now(),isolated_path:local,isolated_at:f.catalog.now()};
  f.db.sqlite.prepare(`INSERT INTO storage_legacy_generations(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(()=>'?').join(',')})`).run(...Object.values(row));
  const dir=path.join(f.root,'portable-catalog');fs.mkdirSync(dir);const body=JSON.stringify({format:'pp-portable-catalog-v1',completeSiteBackup:false,versions:[],nativeUnits:[],legacy:[row]}),hash=sha(body);
  fs.writeFileSync(path.join(dir,'current.json'),body,{mode:0o600});fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({catalogSha256:hash,latestDescriptor:'/fixture/recovery/proof',lastPublishedAt:new Date().toISOString(),descriptorProof:{remote:'/fixture/recovery/proof',bytes:1,fileId:'fixture',catalogSha256:hash}}),{mode:0o600});
  f.host.legacyRoots.isolationRoot=isolation;f.host.legacyRoots.voiceIsolationRoot=isolation;let reads=0,corrupt=true;f.host.reader.stream=async()=>{reads++;const b=Buffer.from(ciphertext);if(corrupt)b[0]^=1;return Readable.from(b);};
  corrupt=false;fs.unlinkSync(local);f.advance(4*STORAGE_DAY);
  f.db.sqlite.prepare("INSERT INTO voice_transcriptions(id,user_id,raw_text,model,prompt_version,created_at) VALUES(?,?,'fixture','fixture','fixture',?)").run(id,LEGACY_USER_ID,new Date().toISOString());
  if(mode!=='unknown')f.db.sqlite.prepare("INSERT INTO voice_recording_storage_audit(id,transcription_id,generation,revision,from_state,to_state,action,details_json,created_at) VALUES(?,?,1,1,'isolated','cold','local_isolation_purged','{}',?)").run(crypto.randomUUID(),id,new Date(f.catalog.now()-1000).toISOString());
  if(mode==='trash')fs.writeFileSync(path.join(path.dirname(local),'.purged-recording-test'),'keep');
  if(mode==='reappeared')f.host.reader.assertPresent=async()=>{fs.writeFileSync(local,'reappeared');};
  const result=await runFinalVerification(f.host,()=>true,()=>{});
  assert.equal(reads,0,'no full download for proven historical absence or unknown missing');assert.equal(result.releasedBytes,0);
  if(mode==='history'){
   assert.equal(result.error,undefined);assert.ok(f.db.sqlite.prepare('SELECT released_at FROM storage_legacy_generations WHERE subject_id=?').get(id)!.released_at);
   assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).attempted,false);
  }else{
   assert.match(result.error??'',mode==='unknown'?/missing_unexplained/:mode==='trash'?/trash_pending/:/reappeared/);
   assert.equal(f.db.sqlite.prepare('SELECT released_at FROM storage_legacy_generations WHERE subject_id=?').get(id)!.released_at,null);
  }
 }finally{f.close();}
});
