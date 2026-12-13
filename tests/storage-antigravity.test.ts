import {activateStorage24h} from '../server/storage-protection-policy.js';
import {runFinalVerification} from '../server/storage-final-queue.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawn } from 'node:child_process';
import { AppDatabase, LEGACY_USER_ID } from '../server/db.js';
import { StorageCatalog } from '../server/storage-catalog.js';
import { StorageChunkStore } from '../server/storage-chunks.js';
import { storagePolicy, STORAGE_DAY } from '../server/storage-lifecycle-policy.js';
import { StorageAntigravityLifecycle, inspectAgyDatabase } from '../server/storage-antigravity.js';
import { agyRoot, lockAgyProfile } from '../server/storage-antigravity-paths.js';
import { resetPortableRecoveryProof } from '../server/storage-recovery-proof.js';
import { storageRoot } from '../server/storage-inventory.js';
import { safeStorageMember } from '../server/storage-file-lifecycle.js';
import { antigravityLaunch } from '../remote-worker/src/antigravity-runtime.js';
import type { StorageHost } from '../server/storage-host.js';

function fixture() {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-agy-storage-')),db=new AppDatabase(path.join(root,'data'),undefined,false);
 let now=Date.now();const account=crypto.randomUUID(),nativeId=crypto.randomUUID(),conversation=db.createConversation(crypto.randomUUID(),'AGY storage'),session=crypto.randomUUID();
 const profiles=path.join(root,'agent-accounts','antigravity'),profile=path.join(profiles,'profiles',account),native=path.join(profile,'.gemini','antigravity-cli');
 fs.mkdirSync(path.join(native,'conversations'),{recursive:true});fs.mkdirSync(path.join(native,'brain',nativeId),{recursive:true});fs.mkdirSync(path.join(native,'annotations'));fs.mkdirSync(path.join(native,'log'));
 fs.writeFileSync(path.join(profiles,'index.json'),JSON.stringify({accounts:[{id:account}],activeAccountId:account,version:1}));
 fs.writeFileSync(path.join(native,'antigravity-oauth-token'),'secret fixture never archived');
 const file=path.join(native,'conversations',nativeId+'.db'),n=new DatabaseSync(file);n.exec(`PRAGMA journal_mode=WAL;CREATE TABLE trajectory_meta(trajectory_id TEXT PRIMARY KEY,cascade_id TEXT);CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_payload BLOB);`);
 for(const table of ['battle_mode_infos','executor_metadata','gen_metadata','parent_references','trajectory_metadata_blob'])n.exec(`CREATE TABLE ${table}(id TEXT PRIMARY KEY,data BLOB)`);
 n.prepare('INSERT INTO trajectory_meta VALUES(?,?)').run(crypto.randomUUID(),nativeId);n.prepare('INSERT INTO steps VALUES(?,?)').run(1,Buffer.from('original context'));
 const summary=new DatabaseSync(path.join(native,'conversation_summaries.db'));summary.exec('CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,parent_conversation_id TEXT,winning_conversation_id TEXT,raw_summary BLOB)');summary.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?)').run(nativeId,'','',Buffer.from([0,255,1]));summary.close();n.close();
 fs.writeFileSync(path.join(native,'brain',nativeId,'result.txt'),'tool result');fs.writeFileSync(path.join(native,'annotations',nativeId+'.pbtxt'),'annotation');fs.writeFileSync(path.join(native,'log','cli-20261001_120000.log'),'audit');
 db.sqlite.prepare('INSERT INTO agent_engine_sessions VALUES(?,?,?,?,?,?,?)').run(session,conversation.id,'antigravity','local-host',account,nativeId,new Date(now).toISOString());
 const key=path.join(root,'key'),recipient=path.join(root,'recipient'),cloud=path.join(root,'cloud');fs.mkdirSync(cloud);execFileSync('age-keygen',['-o',key],{stdio:'ignore'});fs.writeFileSync(recipient,execFileSync('age-keygen',['-y',key]));
 const catalog=new StorageCatalog(db.sqlite,()=>now),policy={...storagePolicy({STORAGE_LIFECYCLE_ENABLED:'1',STORAGE_INSTANCE_ID:'test',STORAGE_REMOTE_ROOT:'/test',STORAGE_DRIVE_ID:'drive',STORAGE_AGE_RECIPIENT:recipient,STORAGE_AGE_IDENTITY:key}),chunkBytes:65536,scratchBytes:8*1024**2};
 const chunks=new StorageChunkStore(catalog,policy,path.join(root,'scratch'),{put:async(file,name)=>{fs.copyFileSync(file,path.join(cloud,path.basename(name)));},get:async(name,file)=>{fs.copyFileSync(path.join(cloud,path.basename(name)),file);}});
 const roots={dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),hostRootCodexHome:path.join(root,'host'),hostUserId:LEGACY_USER_ID,lifecycleRoot:path.join(root,'lifecycle')};
 const host={reader:{assertPresent:async()=>{}},db:db.sqlite,catalog,policy,chunks,roots,guardObject:()=>{},writeIndex:()=>{},source:(item:any)=>{const l=JSON.parse(item.locator_json);return safeStorageMember(storageRoot(catalog,roots,item.user_id,l.root),l.path);}} as unknown as StorageHost;
 const agy=new StorageAntigravityLifecycle(host);
 const publish=()=>{
   const nativeUnits=db.sqlite.prepare('SELECT id,user_id,manifest_sha256 FROM storage_native_units WHERE verified_at IS NOT NULL').all();
   const versions=db.sqlite.prepare('SELECT * FROM storage_versions WHERE verified_at IS NOT NULL').all().map(v=>({id:v.id,account:v.user_id,sha256:v.sha256,bytes:v.logical_bytes,manifestSha256:v.manifest_sha256,manifestJson:v.manifest_json,chunkIds:db.sqlite.prepare('SELECT chunk_id FROM storage_version_chunks WHERE version_id=? ORDER BY ordinal').all(v.id).map(r=>r.chunk_id)}));
   const directory=path.join(roots.lifecycleRoot,'portable-catalog');fs.mkdirSync(directory,{recursive:true});
   const body=JSON.stringify({format:'pp-portable-catalog-v1',completeSiteBackup:false,nativeUnits,versions});const sha=crypto.createHash('sha256').update(body).digest('hex');
   fs.writeFileSync(path.join(directory,'current.json'),body,{mode:0o600});
   fs.writeFileSync(path.join(directory,'state.json'),JSON.stringify({catalogSha256:sha,latestDescriptor:'/test/recovery/proof',lastPublishedAt:new Date().toISOString(),descriptorProof:{catalogSha256:sha,remote:'/test/recovery/proof',bytes:1,fileId:'fixture'}}),{mode:0o600});resetPortableRecoveryProof(host);
 };
 const archive=async()=>{
   try{return await agy.archive(account,nativeId);}catch(error){if(!/storage_(?:recovery_catalog_proof|native_recovery_manifest|version_recovery_manifest)_pending/.test(String(error)))throw error;}
   assert.ok(fs.existsSync(file),'mapping pending must leave original native DB in place');publish();return agy.archive(account,nativeId);
 };
 return {root,db,account,nativeId,conversation,session,profile,native,file,catalog,host,agy,cloud,archive,publish,advance:(days:number)=>{now+=days*STORAGE_DAY;},close:()=>{db.close();fs.rmSync(root,{recursive:true,force:true});}};
}
test('AGY complete unit encrypted roundtrip preserves ID, WAL history, brain and annotations; credentials untouched and inventory idempotent',async()=>{
 const f=fixture();try {
  assert.equal(f.agy.inventory().nativeFiles,3);const before=f.db.sqlite.prepare('SELECT count(*) n FROM storage_items').get()!.n;f.agy.inventory();assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_items').get()!.n,before);
  assert.equal(await f.agy.archive(f.account,f.nativeId),null);f.advance(16);
  const id=await f.archive();assert.ok(id);assert.equal(fs.existsSync(f.file),false);
  assert.equal(fs.readFileSync(path.join(f.native,'antigravity-oauth-token'),'utf8'),'secret fixture never archived');
  assert.ok(!f.db.sqlite.prepare("SELECT 1 FROM storage_items WHERE locator_json LIKE '%oauth%'").get());
  await assert.rejects(f.agy.purge(id!),/in_grace/);
  assert.throws(()=>agyRoot(f.catalog,f.host.roots,crypto.randomUUID(),f.account),/account_owner/);
  assert.throws(()=>agyRoot(f.catalog,f.host.roots,LEGACY_USER_ID,crypto.randomUUID()),/account_owner/);
  const lock=lockAgyProfile(f.native);try{await assert.rejects(f.agy.restore(LEGACY_USER_ID,id!),/runtime_active/);}finally{lock();}
  await f.agy.resume(LEGACY_USER_ID,f.conversation.id,f.session);
  inspectAgyDatabase(f.file,f.nativeId);assert.equal(fs.readFileSync(path.join(f.native,'brain',f.nativeId,'result.txt'),'utf8'),'tool result');
  const db=new DatabaseSync(f.file,{readOnly:true});assert.equal(Buffer.from(db.prepare('SELECT step_payload FROM steps').get()!.step_payload as Uint8Array).toString(),'original context');db.close();
  assert.equal(f.db.sqlite.prepare('SELECT native_id FROM agent_engine_sessions WHERE id=?').get(f.session)!.native_id,f.nativeId);
  await f.agy.resume(LEGACY_USER_ID,f.conversation.id,f.session);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_native_units').get()!.n,1);
 }finally{f.close();}
});
test('AGY failed cloud verification preserves originals; unknown schema and missing native fail closed',async()=>{
 const f=fixture();try{
  f.agy.inventory();f.advance(16);f.host.chunks.transport.get=async()=>{throw new Error('cloud unavailable');};
  await assert.rejects(f.agy.archive(f.account,f.nativeId),/cloud unavailable/);assert.ok(fs.existsSync(f.file));
  const db=new DatabaseSync(f.file);db.exec('CREATE TABLE unknown_secret_schema(id TEXT)');db.close();assert.throws(()=>inspectAgyDatabase(f.file,f.nativeId),/schema_unsupported/);
  const launch=antigravityLaunch(['--conversation',crypto.randomUUID()],{PPAGENT_NATIVE_LIFECYCLE_HOME:f.profile},'/usr/bin/true');
  assert.throws(()=>execFileSync(launch.command,launch.args,{stdio:'ignore'}));
 }finally{f.close();}
});
test('AGY real runtime flock prevents archive and idle checks; WAL commits enter the consistent archive',async()=>{
 const f=fixture();try{
  f.agy.inventory();f.advance(16);
  const child=spawn('flock',['--shared',path.join(f.profile,'.pp-agent-agy.lock'),'sh','-c','echo ready; read x'],{stdio:['pipe','pipe','ignore']});await new Promise<void>(resolve=>child.stdout.once('data',()=>resolve()));
  try{await assert.rejects(f.agy.archive(f.account,f.nativeId),/runtime_active/);}finally{child.stdin.end('x\n');await new Promise<void>(resolve=>child.once('exit',()=>resolve()));}
  const wal=new DatabaseSync(f.file);wal.exec('PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0');wal.prepare('INSERT INTO steps VALUES(?,?)').run(2,Buffer.from('WAL committed'));wal.close();
  const id=await f.archive();assert.ok(id);await f.agy.restore(LEGACY_USER_ID,id!);
  const db=new DatabaseSync(f.file);assert.equal(db.prepare('SELECT count(*) n FROM steps').get()!.n,2);db.close();
 }finally{f.close();}
});
test('AGY WAL changes after cloud proof abort before any family member is isolated',async()=>{
 const f=fixture();try{
  f.agy.inventory();f.advance(16);
  await assert.rejects(f.agy.archive(f.account,f.nativeId),/storage_(?:recovery_catalog_proof|native_recovery_manifest)_pending/);
  f.publish();
  // A process exit leaves committed WAL pages without checkpointing the DB.
  execFileSync(process.execPath,['-e',"const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA wal_autocheckpoint=0');db.prepare('INSERT INTO steps VALUES(?,?)').run(2,Buffer.from('after upload'));process.exit(0)",f.file],{stdio:'ignore'});
  assert.ok(fs.statSync(f.file+'-wal').size>0);
  await assert.rejects(f.agy.archive(f.account,f.nativeId),/source_changed/);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_replicas').get()!.n,0);
  assert.equal(fs.readFileSync(path.join(f.native,'brain',f.nativeId,'result.txt'),'utf8'),'tool result');
  const db=new DatabaseSync(f.file,{readOnly:true});assert.equal(db.prepare('SELECT count(*) n FROM steps').get()!.n,2);db.close();
  assert.equal(f.db.sqlite.prepare('SELECT state FROM storage_native_units').get()!.state,'stale');
 }finally{f.close();}
});
test('AGY cold unit survives a failed partial restore and reclaims only real expired isolation generations',async()=>{
 const f=fixture();try{
  f.agy.inventory();f.advance(16);const id=(await f.archive())!;
  const m=f.agy.manifest(id),victim=f.host.catalog.version(LEGACY_USER_ID,m.rollouts[1].versionId);
  const chunk=f.db.sqlite.prepare('SELECT c.* FROM storage_chunks c JOIN storage_version_chunks vc ON vc.chunk_id=c.id WHERE vc.version_id=? LIMIT 1').get(victim.id)!;
  const file=path.join(f.cloud,path.basename(String(chunk.remote_path))),body=fs.readFileSync(file);fs.writeFileSync(file,Buffer.from('corrupted ciphertext'));
  await assert.rejects(f.agy.restore(LEGACY_USER_ID,id));assert.equal(f.db.sqlite.prepare('SELECT state FROM storage_native_units WHERE id=?').get(id)!.state,'restoring');
  fs.writeFileSync(file,body);await f.agy.restore(LEGACY_USER_ID,id);await f.agy.resume(LEGACY_USER_ID,f.conversation.id,f.session);
  await assert.rejects(f.agy.purge(id),/in_grace/);
  f.advance(3);await assert.rejects(f.agy.purge(id,()=>{throw new Error('storage_yield_to_user');}),/yield_to_user/);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_replicas WHERE released_at IS NOT NULL').get()!.n,0);
  const released=await f.agy.purge(id);assert.ok(released>0);assert.ok(fs.existsSync(f.file));
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_replicas WHERE released_at IS NULL').get()!.n,0);
  assert.equal(f.db.sqlite.prepare("SELECT SUM(bytes) n FROM storage_audit WHERE action='physically_released'").get()!.n,released);
  assert.equal(await f.agy.purge(id),0);
 }finally{f.close();}
});
test('AGY parent family retains unbound children for recovery and queued continuation protects the account',async()=>{
 const f=fixture();try{
  const child=crypto.randomUUID(),childFile=path.join(f.native,'conversations',child+'.db');fs.copyFileSync(f.file,childFile);
  const db=new DatabaseSync(childFile);db.prepare('UPDATE trajectory_meta SET cascade_id=?').run(child);db.close();
  const index=new DatabaseSync(path.join(f.native,'conversation_summaries.db'));index.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?)').run(child,f.nativeId,'',Buffer.from('child'));index.close();
  f.agy.inventory();f.advance(16);assert.deepEqual(f.agy.family(f.account,f.nativeId),[f.nativeId,child].sort());
  assert.equal(await f.agy.archive(f.account,f.nativeId),null,'unbound child keeps its full recovery retention');
  f.advance(45);const job=f.db.createJob(crypto.randomUUID(),f.conversation.id,undefined,{model:'antigravity:gemini-test',reasoningEffort:'high'});
  await assert.rejects(f.agy.archive(f.account,f.nativeId),/job_active/);
  f.db.sqlite.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(job.id);
  const id=await f.archive();assert.ok(id);assert.equal(fs.existsSync(childFile),false);
  await f.agy.restore(LEGACY_USER_ID,id!);inspectAgyDatabase(childFile,child);inspectAgyDatabase(f.file,f.nativeId);
  f.db.sqlite.prepare('UPDATE conversations SET deleted_at=? WHERE id=?').run(new Date().toISOString(),f.conversation.id);f.agy.inventory();
  assert.ok(f.catalog.linked(LEGACY_USER_ID,'agy-native',`${f.account}:${f.nativeId}`).every(i=>i.retention_days===60));
  await assert.rejects(f.agy.resume(LEGACY_USER_ID,f.conversation.id,f.session),/session_owner/);
 }finally{f.close();}
});
test('AGY original logs keep their 30-day policy and require a portable cloud mapping before isolation',async()=>{
 const f=fixture();try{
  f.agy.inventory();const item=f.db.sqlite.prepare("SELECT * FROM storage_items WHERE scope='agy-log'").get() as any;
  const file=f.host.source(item);f.advance(16);await assert.rejects(f.agy.archiveLog(item),/not_due/);assert.ok(fs.existsSync(file));
  f.advance(15);await assert.rejects(f.agy.archiveLog(item),/storage_(?:recovery_catalog_proof|version_recovery_manifest)_pending/);assert.ok(fs.existsSync(file));
  f.publish();await f.agy.archiveLog(item);assert.equal(fs.existsSync(file),false);
  assert.equal(f.db.sqlite.prepare('SELECT retention_days FROM storage_items WHERE id=?').get(item.id)!.retention_days,30);
  await f.agy.files.restore(item.user_id,item.id,'user-read');assert.equal(fs.readFileSync(file,'utf8'),'audit');
 }finally{f.close();}
});
test('AGY missing family dependencies and absent discovery identity produce explicit blockers without moving originals',async()=>{
 const f=fixture();try{
  f.agy.inventory();f.advance(16);const child=crypto.randomUUID();
  const index=new DatabaseSync(path.join(f.native,'conversation_summaries.db'));index.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?)').run(child,f.nativeId,'',Buffer.from('missing child'));
  await assert.rejects(f.agy.archive(f.account,f.nativeId),/member_missing/);assert.ok(fs.existsSync(f.file));
  index.prepare('DELETE FROM conversation_summaries WHERE conversation_id=?').run(f.nativeId);index.close();
  await assert.rejects(f.agy.archive(f.account,f.nativeId),/summary_identity_missing/);assert.ok(fs.existsSync(f.file));
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_replicas').get()!.n,0);
 }finally{f.close();}
});

test('24h AGY final readback releases the whole family and snapshot; unchanged restore reuses unit, changed work is protected',async()=>{
 const f=fixture();try{
  activateStorage24h(f.catalog,'test','v9 isolated AGY test');f.host.agy=f.agy;f.host.files=f.agy.files;
  f.agy.inventory();f.advance(16);const id=(await f.archive())!;const original=f.agy.manifest(id);
  f.advance(1-1/STORAGE_DAY);assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).attempted,false);
  f.advance(1/STORAGE_DAY);let result=await runFinalVerification(f.host,()=>true,()=>{});assert.equal(result.error,undefined);assert.ok(result.releasedBytes>0);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_replicas WHERE released_at IS NULL').get()!.n,0);
  assert.ok(original.parts.every(p=>!fs.existsSync(f.host.source(f.catalog.item(LEGACY_USER_ID,p.itemId)))));
  f.advance(1/STORAGE_DAY);await f.agy.restore(LEGACY_USER_ID,id);f.advance(1);
  const count=f.db.sqlite.prepare('SELECT count(*) n FROM storage_versions').get()!.n;
  const put=f.host.chunks.transport.put;let uploads=0;f.host.chunks.transport.put=async(...a)=>{uploads++;return put(...a);};
  result=await runFinalVerification(f.host,()=>true,()=>{});assert.equal(result.error,undefined);assert.ok(!fs.existsSync(f.file));assert.equal(uploads,0);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_native_units').get()!.n,1);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_versions').get()!.n,count);
  f.advance(1/STORAGE_DAY);await f.agy.restore(LEGACY_USER_ID,id);
  const local=new DatabaseSync(f.file);local.prepare('INSERT INTO steps VALUES(?,?)').run(2,Buffer.from('new retained work'));local.close();
  f.agy.inventory();f.advance(1);await runFinalVerification(f.host,()=>true,()=>{});f.publish();f.advance(2/1440);
  result=await runFinalVerification(f.host,()=>true,()=>{});assert.equal(result.error,undefined);
  const next=f.db.sqlite.prepare('SELECT * FROM storage_native_units ORDER BY rowid DESC LIMIT 1').get()!;assert.notEqual(next.id,id);assert.ok(uploads>0);
  assert.equal(next.state,'isolated');assert.ok(f.db.sqlite.prepare('SELECT 1 FROM storage_replicas WHERE released_at IS NULL').get());
  f.advance(1-2/1440-1/STORAGE_DAY);assert.equal((await runFinalVerification(f.host,()=>true,()=>{})).releasedBytes,0);assert.ok(f.db.sqlite.prepare('SELECT 1 FROM storage_replicas WHERE released_at IS NULL').get());
  f.advance(1/STORAGE_DAY);result=await runFinalVerification(f.host,()=>true,()=>{});assert.equal(result.error,undefined);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM storage_replicas WHERE released_at IS NULL').get()!.n,0);
 }finally{f.close();}
});
