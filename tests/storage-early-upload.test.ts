import test from 'node:test';
import {storageJobsActive,storageLocalExecutionActive,releaseItemIdle} from '../server/storage-release-scope.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {AppDatabase,LEGACY_USER_ID as user} from '../server/db.js';
import {StorageCatalog,type StorageItem} from '../server/storage-catalog.js';
import {StorageChunkStore} from '../server/storage-chunks.js';
import {StorageFileLifecycle} from '../server/storage-file-lifecycle.js';
import {activateStorage24h,activateImmediate} from '../server/storage-protection-policy.js';
import {storagePolicy,STORAGE_DAY as day,persistentStorageFile} from '../server/storage-lifecycle-policy.js';
import {itemForFile,storageRoot,enrollVoiceFiles} from '../server/storage-inventory.js';
import {runInventory} from '../server/storage-inventory-cycle.js';
import {VOICE_RECORDING_REMOTE_ROOT} from '../server/conversation-cold-storage.js';
import {importLegacyIsolation} from '../server/storage-legacy-isolation.js';
import {reconcileColdVoice,verifiedColdVoice} from '../server/storage-legacy-voice.js';
import {StorageHost} from '../server/storage-host.js';
import {backfillPersistentFiles,drainStorageRegistrations,queuePersistentFile,runEarlyUploads} from '../server/storage-early-upload.js';
import {releaseCommitted} from '../server/storage-final-queue.js';
import {withStorageTransfer} from '../server/storage-transfer-control.js';
import {runStorageMaintenance} from '../server/storage-maintenance.js';

function fixture(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-early-'));
  const roots={dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),hostRootCodexHome:path.join(root,'home'),
    hostUserId:user,lifecycleRoot:path.join(root,'lifecycle')};
  const key=path.join(root,'secret'),recipient=path.join(root,'recipient');
  execFileSync('age-keygen',['-o',key],{stdio:'ignore'});fs.writeFileSync(recipient,execFileSync('age-keygen',['-y',key]));
  const policy={...storagePolicy({STORAGE_LIFECYCLE_ENABLED:'1',STORAGE_INSTANCE_ID:'test',STORAGE_REMOTE_ROOT:'/test',
    STORAGE_DRIVE_ID:'test-drive',STORAGE_AGE_IDENTITY:key,STORAGE_AGE_RECIPIENT:recipient}),chunkBytes:4096,scratchBytes:1024**2};
  const cloud=new Map<string,Buffer>(),events={puts:0,gets:0,offline:false,busy:false,publish:true,interrupt:()=>{}};
  let now=Date.now()+60_000,db:AppDatabase,catalog:StorageCatalog,host:StorageHost;
  const open=()=>{
    db=new AppDatabase(roots.dataRoot,undefined,false);catalog=new StorageCatalog(db.sqlite,()=>now);
    activateStorage24h(catalog,'test','isolated');activateImmediate(catalog,'test','isolated');
    const chunks=new StorageChunkStore(catalog,policy,path.join(roots.lifecycleRoot,'scratch'),{
      put:async()=>assert.fail('not the readback policy'),
      commit:async(local,remote)=>{
        if(events.offline)throw Error('storage_cloud_api_network');
        events.puts++;cloud.set(remote,fs.readFileSync(local));events.interrupt();return path.basename(remote);
      },
      get:async(remote,local)=>{events.gets++;fs.writeFileSync(local,cloud.get(remote)!);},
    });
    const guard=()=>{if(events.busy)throw Error('storage_active_object_lease');};
    const files=new StorageFileLifecycle(catalog,chunks,path.join(roots.lifecycleRoot,'isolated'),(u,r)=>storageRoot(catalog,roots,u,r),guard);
    files.beforeIsolation=async(owner,id)=>{
      if(!events.publish)throw Error('storage_version_recovery_manifest_pending');
      db.sqlite.prepare("INSERT OR IGNORE INTO storage_backup_points(id,instance_id,created_at,manifest_json,manifest_sha256,verified_at,kind,state) VALUES('fixture','test',1,'{}','proof',1,'fixture','verified')").run();
      db.sqlite.prepare("INSERT OR IGNORE INTO storage_backup_materials VALUES('fixture',?,?,?,'fixture')").run(id,owner,id);
    };
    host={db:db.sqlite,catalog,policy,chunks,files,roots,source:StorageHost.prototype.source,
      guardObject:guard,writeIndex:StorageHost.prototype.writeIndex,inventory:()=>({}),legacyRoots:{},
      reader:{assertPresent:async(remote:string,bytes:number)=>assert.equal(cloud.get(remote)?.length,bytes)}} as unknown as StorageHost;
  };
  open();
  const cid=crypto.randomUUID();db!.createConversation(cid,'early');
  function add(kind:'upload'|'output',body:string,owner=user,conversation=cid){
    const id=crypto.randomUUID(),relative=kind==='output'?`deliverables/${id}/report.html`:`uploads/${id}.yaml`;
    const file=kind==='upload'?path.join(roots.tenantRoot,owner,'conversations',conversation,relative):path.join(roots.dataRoot,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body);
    db.addFile({id,conversation_id:conversation,kind,relative_path:relative,message_id:null,original_name:path.basename(file),mime_type:'text/plain',size:Buffer.byteLength(body),created_at:new Date(now).toISOString()});
    const item=()=>itemForFile(catalog,owner,id)!;
    return {id,file,item,version:()=>catalog.version(owner,item().current_version!)};
  }
  const early=async(slots=8)=>{
    const errors:string[]=[];
    const receipt=await runEarlyUploads(host,slots,{available:()=>true,attempt:()=>true,foreground:()=>{},
      blocked:(_scope,_id,_owner,e)=>errors.push((e as Error).message),release:(u,v)=>releaseCommitted(host,'file',u,v,()=>{})});
    return {...receipt,errors};
  };
  return {root,roots,events,cid,add,early,get db(){return db;},get host(){return host;},get catalog(){return catalog;},get now(){return now;},
    restart(){db.close();open();},advance(ms:number){now+=ms;},close(){db.close();fs.rmSync(root,{recursive:true,force:true});},
    drain:()=>runStorageMaintenance(host,{maxItems:8,reclaimOnly:true}),
    pending:()=>Number(db.sqlite.prepare('SELECT COUNT(*) n FROM storage_file_work').get()!.n)};
}

test('files outbox is atomic, skips runtime/staging, commits an upload, report and voice while hot and restores exact bytes at expiry',async()=>{
  const f=fixture();try{
    f.db.sqlite.exec('BEGIN IMMEDIATE');f.add('output','rollback');assert.equal(f.pending(),1);
    f.db.sqlite.exec('ROLLBACK');assert.equal(f.pending(),0);
    const upload=f.add('upload','first: yes'),report=f.add('output','<h1>final</h1>');
    const voice=crypto.randomUUID(),relative=`voice-recordings/${user}/${voice}.opus`,recording=path.join(f.roots.dataRoot,relative);
    fs.mkdirSync(path.dirname(recording),{recursive:true});fs.writeFileSync(recording,'voice');
    f.db.createVoiceTranscription({id:voice,userId:user,conversationId:f.cid,createdAt:new Date(f.now).toISOString(),rawText:'fixture',promptVersion:'fixture',model:'fixture',
      audio:{relativePath:relative,bytes:5,mimeType:'audio/ogg',sha256:crypto.createHash('sha256').update('voice').digest('hex')}});
    assert.equal(f.pending(),3);
    for(const name of ['.runtime/jobs/x/input','uploads/partial.part','outputs/mid.tmp','outputs/.cache/temp','outputs/.pp-storage-index.json']){
      const item=f.catalog.enroll({userId:user,scope:'conversation:'+f.cid,sourceKey:name,kind:'file',name,locator:{root:'conversation:'+f.cid,path:name}});
      assert.equal(persistentStorageFile(item),false);
    }
    const receipt=await f.early();assert.deepEqual(receipt.errors,[]);assert.equal(receipt.published,3);assert.equal(receipt.releasedBytes,0);
    assert.equal(f.events.puts,3);assert.equal(f.pending(),0);
    for(const file of [upload,report]){
      assert.ok(fs.existsSync(file.file));assert.equal(file.version().restored_at,null);assert.equal(file.version().early_published_at,f.now);
      assert.equal(f.catalog.finalDeadline(file.item(),file.version()),f.now+15*day);
      assert.equal(file.item().last_used_at,f.now);assert.equal(file.item().usage_not_before,f.now+15*day);
    }
    assert.ok(fs.existsSync(recording));assert.equal((await f.drain()).operationsAttempted,0);
    f.advance(day);f.catalog.touch(user,upload.item().id,'user-read');
    assert.equal(upload.item().usage_not_before,f.now+15*day);
    f.advance(14*day-1);assert.equal((await f.drain()).releasedBytes,0);assert.ok(fs.existsSync(report.file));
    f.advance(1);assert.ok((await f.drain()).releasedBytes>0);
    assert.equal(fs.existsSync(report.file),false);assert.ok(fs.existsSync(upload.file));assert.ok(!fs.existsSync(recording));
    assert.equal(f.events.gets,0);assert.equal(f.events.puts,3);
    assert.ok(fs.existsSync(path.join(path.dirname(report.file),'.pp-storage-index.json')));
    f.advance(day);assert.ok((await f.drain()).releasedBytes>0);assert.equal((await f.drain()).operationsAttempted,0);
    await f.host.files.restore(user,upload.item().id,'user-read');assert.equal(fs.readFileSync(upload.file,'utf8'),'first: yes');assert.equal(f.events.gets,1);
    assert.ok((await f.drain()).releasedBytes>0,'actual rewarm retains the old immediate release contract');
  }finally{f.close();}
});

test('submission restarts, deduplicates per owner, preserves uncommitted and changed versions and respects active usage',async()=>{
  const f=fixture();try{
    const other=crypto.randomUUID(),cid=crypto.randomUUID(),date=new Date(f.now).toISOString();
    f.db.createUser({id:other,username:'other',display_name:'Other',password_hash:'x',role:'member',status:'active',created_at:date,updated_at:date});
    f.db.createConversation(cid,'other',undefined,other);
    const first=f.add('output','version one');
    f.events.offline=true;assert.deepEqual((await f.early()).errors,['storage_cloud_api_network']);
    assert.ok(fs.existsSync(first.file));assert.equal(first.item().current_version,null);assert.equal(f.pending(),1);
    f.restart();f.events.offline=false;assert.equal((await f.early()).committed,0);
    f.events.publish=false;f.advance(60_001);
    assert.deepEqual((await f.early()).errors,['storage_version_recovery_manifest_pending']);assert.equal(f.events.puts,1);
    assert.equal(first.version().early_published_at,null);assert.ok(fs.existsSync(first.file));
    f.restart();f.events.publish=true;f.advance(120_001);assert.equal((await f.early()).published,1);assert.equal(f.events.puts,1);
    const firstVersion=first.version();
    queuePersistentFile(f.catalog,first.item());queuePersistentFile(f.catalog,first.item());assert.equal(f.pending(),1);
    f.add('upload','version one');const foreign=f.add('upload','version one',other,cid);
    const done=await f.early();assert.equal(done.reused,1);assert.equal(done.published,2);assert.equal(f.events.puts,2);
    assert.throws(()=>f.catalog.version(user,foreign.version().id),/not_found/);
    f.advance(3*day);fs.writeFileSync(first.file,'version two');f.catalog.touch(user,first.item().id,'write');
    f.events.busy=true;assert.deepEqual((await f.early()).errors,['storage_active_object_lease']);
    f.events.busy=false;f.advance(60_001);assert.equal((await f.early()).published,1);assert.notEqual(first.version().id,firstVersion.id);
    f.advance(12*day);await f.drain();assert.equal(fs.readFileSync(first.file,'utf8'),'version two');
    f.advance(3*day);assert.ok((await f.drain()).releasedBytes>0);await f.host.files.restore(user,first.item().id,'user-read');
    assert.equal(fs.readFileSync(first.file,'utf8'),'version two');
  }finally{f.close();}
});

test('early outbox honors the maintenance slot, interruption and an observation hold, then releases overdue commits in the same turn',async()=>{
 const f=fixture();try{
  const file=f.add('upload','old file');
  const run=()=>{f.db.sqlite.prepare("INSERT OR REPLACE INTO storage_scan_state VALUES('maintenance-phase',?,?)")
    .run('{"next":"early-upload"}',f.now);return runStorageMaintenance(f.host,{maxItems:1});};
  f.events.interrupt=()=>{fs.writeFileSync(file.file,'rewritten!');f.events.interrupt=()=>{};};
  const interrupted=await run();assert.equal(interrupted.operationsAttempted,1);assert.equal(interrupted.releasedBytes,0);
  assert.ok(interrupted.blocked.some(b=>b.reason.includes('source_changed')));assert.equal(file.item().current_version,null);
  f.advance(16*day);
  f.db.sqlite.prepare('UPDATE storage_items SET usage_not_before=? WHERE id=?').run(f.now+day,file.item().id);
  const more=f.add('output','also old');drainStorageRegistrations(f.host,()=>true,()=>assert.fail());
  f.advance(16*day);
  f.db.sqlite.prepare('UPDATE storage_items SET usage_not_before=? WHERE id=?').run(f.now+day,file.item().id);
  const receipt=await f.early();assert.equal(receipt.published,2);assert.ok(receipt.releasedBytes>0);
  assert.equal(fs.existsSync(more.file),false);assert.equal(fs.existsSync(file.file),true);
  f.advance(day-1);assert.equal((await f.drain()).releasedBytes,0);
  f.advance(1);assert.ok((await f.drain()).releasedBytes>0);
  await f.host.files.restore(user,file.item().id,'user-read');assert.equal(fs.readFileSync(file.file,'utf8'),'rewritten!');
 }finally{f.close();}
});

test('legacy backfill checkpoints a bounded page, joins unlinked business files and never erases a newer event or retry',()=>{
 const f=fixture();try{
  const add=(n:number)=>f.catalog.enroll({userId:user,scope:'library',sourceKey:'member-'+n,kind:'library',name:'member',
    locator:{root:'library',path:'member-'+n},trustedUsedAt:f.now-40*day});
  let first:StorageItem;
  f.catalog.transaction(()=>{for(let n=0;n<603;n++)first=add(n);});
  f.add('upload','not inventoried');f.db.sqlite.exec('DELETE FROM storage_file_work');
  assert.ok(backfillPersistentFiles(f.catalog,()=>true,1).pending);
  assert.equal(f.pending(),257);
  const changed=add(900);f.catalog.touch(user,changed.id,'write');const seq=()=>f.db.sqlite.prepare("SELECT revision FROM storage_file_work WHERE subject_id=?").get(changed.id)!.revision;
  assert.equal(seq(),2);f.restart();assert.equal(backfillPersistentFiles(f.catalog,()=>false).added,0);
  assert.equal(backfillPersistentFiles(f.catalog,()=>true).pending,false);assert.equal(seq(),2);
  assert.equal(f.pending(),605);assert.equal(backfillPersistentFiles(f.catalog,()=>true).added,0);assert.equal(f.pending(),605);
  assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) n FROM storage_file_work WHERE priority=0").get()!.n,603);
  assert.equal(f.catalog.item(user,first!.id).last_used_at,f.now-40*day);
 }finally{f.close();}
});

test('scoped passes skip same-conversation and unknown jobs, transfer unrelated items during remote execution and yield to foreground arrivals',async()=>{
  const f=fixture();try{
    const worker=crypto.randomUUID(),project=crypto.randomUUID(),cid=crypto.randomUUID(),job=crypto.randomUUID();
    f.db.registerRemoteWorker({id:worker,machine_name:'fixture',platform:'linux',protocol_version:5,worker_version:'fixture',worker_commit:null,
      worker_release:null,worker_update_capable:0,codex_version:'fixture',capacity:1});
    f.db.createProject(project,user,'remote','/test','remote:'+worker);
    f.db.createConversation(cid,'remote',undefined,user,project);f.db.createJob(job,cid);
    f.db.sqlite.prepare("UPDATE jobs SET status='running' WHERE id=?").run(job);
    const active=f.add('upload','not yet',user,cid),idle=f.add('output','unrelated');
    const register=await runStorageMaintenance(f.host,{preupload:'register',maxItems:32});
    assert.equal(register.early?.registered,2);assert.equal(f.events.puts,0);
    const run=()=>runStorageMaintenance(f.host,{preupload:'copy',maxItems:8});
    const busy=await runStorageMaintenance(f.host,{maxItems:8});
    assert.equal(busy.early?.published,1);assert.ok(idle.version().early_published_at);
    assert.equal(active.item().current_version,null);assert.ok(fs.existsSync(active.file));
    f.db.sqlite.prepare("UPDATE remote_workers SET status='offline' WHERE id=?").run(worker);
    const queued=f.add('output','later');assert.equal((await run()).yieldedToUser,true);
    f.db.sqlite.prepare("UPDATE remote_workers SET status='online' WHERE id=?").run(worker);
    const other=crypto.randomUUID();
    f.events.interrupt=()=>{
      f.db.createJob(other,f.cid);
      f.db.sqlite.prepare("UPDATE jobs SET status='running' WHERE id=?").run(other);
      f.events.interrupt=()=>{};
    };
    const interrupted=await run();assert.equal(interrupted.yieldedToUser,true);assert.ok(fs.existsSync(queued.file));
    assert.equal(queued.item().current_version,null);
    f.db.sqlite.prepare("UPDATE jobs SET status='completed'").run();
    f.db.sqlite.prepare(`INSERT INTO resumable_uploads(id,user_id,conversation_id,file_id,original_name,mime_type,size,offset,storage_name,final_name,state,created_at,updated_at,expires_at)
      VALUES(?,?,?,?,'fixture','text/plain',55,1,'temp','final','uploading',?,?,?)`)
      .run(crypto.randomUUID(),user,f.cid,crypto.randomUUID(),new Date().toISOString(),new Date().toISOString(),new Date(Date.now()+day).toISOString());
    f.advance(120_001);assert.equal((await run()).yieldedToUser,true);assert.equal(f.events.puts,2);
    f.db.sqlite.prepare("UPDATE resumable_uploads SET state='cancelled'").run();
    const done=await run();assert.equal(done.early?.published,2);assert.equal(f.events.puts,3);assert.equal(f.pending(),0);
    await assert.rejects(runStorageMaintenance(f.host,{preupload:'copy',conservative:true}),/immediate_policy_required/);
  }finally{f.close();}
});

test('path changes before publication never drop a newer event and a stale deadline cannot release a rewritten copy',async()=>{
  const f=fixture();try{
    const doc=f.add('output','original');
    const proof=f.host.files.beforeIsolation!;
    f.host.files.beforeIsolation=async(u,id)=>{
      await proof(u,id);
      fs.writeFileSync(doc.file,'new contents');
      f.catalog.touch(user,doc.item().id,'write',f.now);
      f.host.files.beforeIsolation=proof;
    };
    const first=await f.early();
    assert.equal(first.published,0);assert.equal(f.pending(),1);
    const old=doc.version().id;
    assert.equal((await f.early()).published,1);assert.notEqual(doc.version().id,old);
    assert.equal(f.pending(),0);assert.equal(fs.readFileSync(doc.file,'utf8'),'new contents');
    // Emulate the older observer writing only the existing usage fields.
    f.advance(2*day);
    f.db.sqlite.prepare("UPDATE storage_items SET last_used_at=?,time_basis='tool-read',revision=revision+1 WHERE id=?").run(f.now,doc.item().id);
    assert.equal(doc.item().usage_not_before,f.now+15*day);
    f.db.sqlite.prepare('UPDATE storage_items SET usage_not_before=0 WHERE id=?').run(doc.item().id);
    assert.equal(doc.item().usage_not_before,f.now+15*day);
    f.advance(15*day);
    fs.writeFileSync(doc.file,'new content!');
    const result=await f.drain();assert.ok(result.blocked.some(x=>x.reason==='storage_early_source_changed'));
    assert.equal(result.releasedBytes,0);assert.ok(fs.existsSync(doc.file));
    assert.equal(f.pending(),1);
  }finally{f.close();}
});

test('foreground admission interrupts an in-flight copy before the transfer idle deadline',async()=>{
  let attempts=0;
  await assert.rejects(withStorageTransfer(signal=>new Promise((_resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  }),200,()=>{attempts++;throw Error('storage_yield_to_user');}),/storage_yield_to_user/);
  assert.equal(attempts,1);
});

test('a due early upload that fails keeps its retry and does not re-enter ordinary archive in the same tick',async()=>{
  const f=fixture();try{
    const doc=f.add('upload','offline retry');
    drainStorageRegistrations(f.host,()=>true,()=>assert.fail('registration failed'));
    const then=f.now-16*day;
    fs.utimesSync(doc.file,new Date(then),new Date(then));
    f.db.sqlite.prepare('UPDATE storage_items SET last_used_at=? WHERE id=?').run(then,doc.item().id);
    let uploads=0;
    const put=f.host.chunks.transport.commit!;
    f.host.chunks.transport.commit=async(...args)=>{uploads++;return put(...args);};
    f.events.offline=true;
    const first=await runStorageMaintenance(f.host,{maxItems:8});
    assert.equal(first.early?.published,0);assert.equal(uploads,1);assert.ok(!first.blocked.some(e=>e.scope==='archive'));
    assert.equal(first.blocked.filter(e=>e.reason==='storage_cloud_api_network').length,1);
    assert.equal(doc.item().current_version,null);assert.ok(fs.existsSync(doc.file));
    f.events.offline=false;f.advance(60_001);
    const retried=await runStorageMaintenance(f.host,{maxItems:8});
    assert.equal(retried.early?.published,1);assert.ok(retried.releasedBytes>0);
    assert.equal(f.events.puts,1);assert.equal(f.pending(),0);
  }finally{f.close();}
});

test('ordinary multipart bytes discovered before acceptance require a committed business row even under the final filename',async()=>{
  const f=fixture();try{
    const id=crypto.randomUUID(),relative=`uploads/${id}.pdf`;
    const file=path.join(f.roots.tenantRoot,user,'conversations',f.cid,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'not accepted');
    const root='conversation:'+f.cid;
    const item=f.catalog.enroll({userId:user,scope:root,sourceKey:relative,kind:'file',name:'file',locator:{root,path:relative}});
    assert.equal((await f.early()).published,0);assert.equal(f.events.puts,0);assert.equal(f.pending(),0);
    fs.writeFileSync(file,'final');
    f.db.addFile({id,conversation_id:f.cid,kind:'upload',relative_path:relative,message_id:null,
      original_name:'file.pdf',mime_type:'application/pdf',size:5,created_at:new Date(f.now).toISOString()});
    assert.equal((await f.early()).published,1);assert.equal(f.events.puts,1);
    assert.equal(itemForFile(f.catalog,user,id)?.id,item.id);assert.ok(fs.existsSync(file));
  }finally{f.close();}
});

test('ordinary tick preserves due release, inventory and a valid restore while fresh uploads keep arriving',async()=>{
  const f=fixture();
  try{
    const setup=()=>{
      f.host.inventory=StorageHost.prototype.inventory.bind(f.host);
      Object.assign(f.host,{agy:{candidates:()=>[]}});
    };
    setup();
    const original='full regular cycle',doc=f.add('output',original);
    const tick=()=>runStorageMaintenance(f.host,{maxItems:4,budgetMs:120_000});
    const first=await tick();
    assert.equal(first.early?.published,1);assert.equal(first.releasedBytes,0);
    assert.ok((first.inventory as ReturnType<StorageHost['inventory']>).registered>0);
    const blocks=fs.lstatSync(doc.file).blocks*512;
    assert.ok(blocks>0);assert.equal(f.events.puts,1);
    f.advance(15*day);f.restart();setup();
    f.events.busy=true;
    const protectedTick=await tick();
    assert.equal(protectedTick.releasedBytes,0);assert.ok(fs.existsSync(doc.file));
    assert.ok(protectedTick.blocked.some(e=>e.reason==='storage_active_object_lease'));
    f.events.busy=false;f.advance(60_001);
    const newer=Array.from({length:10},(_,n)=>f.add('output','more work '+n));
    const next=await tick();
    assert.equal(next.releasedBytes,blocks);
    assert.equal(fs.existsSync(doc.file),false);assert.ok(fs.existsSync(path.join(path.dirname(doc.file),'.pp-storage-index.json')));
    assert.ok(newer.every(v=>fs.existsSync(v.file)));
    assert.ok((next.inventory as ReturnType<StorageHost['inventory']>).rows>0);
    assert.ok(next.early?.published);assert.ok(next.operationsAttempted<=4);
    assert.equal(f.events.gets,0);
    await f.host.files.restore(user,doc.item().id,'user-read');
    assert.equal(fs.readFileSync(doc.file,'utf8'),original);assert.equal(f.events.gets,1);
  }finally{f.close();}
});


test('an interrupted remote result protects its original files without holding other conversations',async()=>{
  const f=fixture();
  try{
    const id=crypto.randomUUID(), job=crypto.randomUUID();
    f.db.createConversation(id,'delivery',undefined,user);
    f.db.createJob(job,id);
    const active=f.add('upload','pending return',user,id);
    const other=f.add('output','idle');
    const sql=f.db.sqlite;
    sql.prepare("UPDATE jobs SET status='delivering' WHERE id=?").run(job);
    const register=await runStorageMaintenance(f.host,{preupload:'register',maxItems:32});
    assert.equal(register.early?.registered,2);
    assert.ok(storageJobsActive(sql));
    assert.equal(storageLocalExecutionActive(sql),false);
    assert.equal(releaseItemIdle(sql,active.item()),false);
    assert.equal(releaseItemIdle(sql,other.item()),true);
    sql.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(job);
    assert.equal(releaseItemIdle(sql,active.item()),true);
  } finally { f.close(); }
});

test('scoped metadata resumes during remote execution and offline delivery without opening the local archive lane',async()=>{
  const f=fixture();
  try{
    const remote=crypto.randomUUID(),project=crypto.randomUUID(),cid=crypto.randomUUID(),job=crypto.randomUUID();
    f.db.registerRemoteWorker({id:remote,machine_name:'fixture',platform:'linux',protocol_version:5,worker_version:'fixture',worker_commit:null,
      worker_release:null,worker_update_capable:0,codex_version:'fixture',capacity:1});
    f.db.createProject(project,user,'remote','/test','remote:'+remote);
    f.db.createConversation(cid,'remote',undefined,user,project);
    f.db.createJob(job,cid);
    f.db.sqlite.prepare("UPDATE jobs SET status='running' WHERE id=?").run(job);
    const busy=f.add('upload','protected',user,cid);
    const idleOriginal=f.catalog.enroll({userId:user,scope:'library',sourceKey:'old',kind:'library',name:'old',
      locator:{root:'library',path:'old'},trustedUsedAt:f.now-45*day});
    const file=f.host.source(idleOriginal);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'retained');
    f.catalog.transaction(()=>{
      for(let n=0;n<530;n++)f.catalog.enroll({userId:user,scope:'recovery',sourceKey:String(n),kind:'recovery',name:'metadata',
        locator:{root:'library',path:'not-local-'+n},trustedUsedAt:f.now-70*day});
    });
    const tick=async()=>{
      f.host.inventory=StorageHost.prototype.inventory.bind(f.host);
      const result=await runStorageMaintenance(f.host,{maxItems:4});
      const page=result.inventory as ReturnType<StorageHost['inventory']>;
      assert.ok(page&&page.rows<=256);assert.equal(result.operationsAttempted,0);
      assert.equal(result.releasedBytes,0);assert.equal(f.events.puts,0);
      return page;
    };
    const first=await tick();
    assert.ok(first.rows>0&&first.pending);assert.equal(first.cycle,1);
    assert.ok(busy.item());assert.equal(releaseItemIdle(f.db.sqlite,busy.item()),false);
    f.db.sqlite.prepare("UPDATE jobs SET status='delivering' WHERE id=?").run(job);
    f.db.sqlite.prepare("UPDATE remote_workers SET status='offline' WHERE id=?").run(remote);
    const change=crypto.randomUUID();
    f.db.sqlite.prepare("INSERT INTO storage_inventory_changes(kind,subject,user_id) VALUES('root',?,?)").run('conversation:'+cid,user);
    const registered=f.add('upload','second',user,cid);
    const mid=await tick();assert.equal(mid.changes,1);assert.equal(mid.cycle,1);
    assert.ok(registered.item());assert.equal(releaseItemIdle(f.db.sqlite,registered.item()),false);
    let page=mid;
    for(let n=0;page.pending&&n<24;n++)page=await tick();
    assert.equal(page.phase,'done');assert.ok(!page.pending);
    assert.equal((await tick()).unchanged,true);
    assert.equal(fs.readFileSync(file,'utf8'),'retained');assert.ok(fs.existsSync(busy.file));
    assert.equal(f.catalog.item(user,idleOriginal.id).current_version,null);
    // The reclaim command must never enroll a queued change, even while idle.
    f.db.sqlite.prepare("INSERT INTO storage_inventory_changes(kind,subject,user_id) VALUES('root',?,?)").run('conversation:'+change,user);
    assert.equal((await f.drain()).inventory,null);
    assert.ok(f.db.sqlite.prepare("SELECT 1 FROM storage_inventory_changes WHERE subject=?").get('conversation:'+change));
  }finally{f.close();}
});

test('metadata yields to real delivery I/O, restores, uploads and local work while an offline receipt only protects its conversation',async()=>{
  const f=fixture();
  try{
    const cid=crypto.randomUUID(),job=crypto.randomUUID(),message=crypto.randomUUID(),sql=f.db.sqlite;
    f.db.createConversation(cid,'delivery',undefined,user);
    f.db.createJob(job,cid);
    sql.prepare("UPDATE jobs SET status='delivering' WHERE id=?").run(job);
    f.db.addMessage({id:message,role:'assistant',content:'fixture',conversation_id:cid,created_at:new Date(f.now).toISOString()});
    sql.prepare(`INSERT INTO remote_result_deliveries(job_id,worker_id,user_id,project_id,delivery_id,message_id,state,total,payload,expires_at)
      VALUES(?,?,?,?,?,?,'sending',1,'{}',?)`).run(job,crypto.randomUUID(),user,crypto.randomUUID(),crypto.randomUUID(),message,Date.now()+60_000);
    f.host.inventory=StorageHost.prototype.inventory.bind(f.host);
    const first=f.add('upload','first',user,cid),second=f.add('upload','second',user,cid);
    const tick=()=>runStorageMaintenance(f.host,{maxItems:4});
    assert.equal((await tick()).inventory,null);
    sql.prepare("UPDATE remote_result_deliveries SET state='verifying' WHERE job_id=?").run(job);
    assert.equal((await tick()).inventory,null);
    sql.prepare("UPDATE remote_result_deliveries SET state='offline' WHERE job_id=?").run(job);
    const local=crypto.randomUUID();
    f.db.createJob(local,f.cid);sql.prepare("UPDATE jobs SET status='running' WHERE id=?").run(local);
    assert.equal((await tick()).inventory,null);
    sql.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(local);
    sql.prepare("INSERT INTO storage_restores(user_id,kind,subject_id,attempt_id,state,stage,started_at,updated_at) VALUES(?,'file','fixture','attempt','restoring','downloading',?,?)")
      .run(user,Date.now(),Date.now());
    assert.equal((await tick()).inventory,null);sql.exec('DELETE FROM storage_restores');
    assert.ok(!first.item()&&!second.item());
    const enroll=f.catalog.enroll.bind(f.catalog);let admitted=0;
    f.catalog.enroll=input=>{
      if(++admitted===1)sql.prepare("INSERT INTO storage_upload_leases VALUES('foreground','multipart','tenant',1,0,?)").run(Date.now()+60_000);
      return enroll(input);
    };
    const interrupted=await tick();
    assert.ok(interrupted.yieldedToUser);assert.equal(admitted,1);assert.equal(interrupted.operationsAttempted,0);
    assert.equal((await tick()).inventory,null);
    sql.exec('DELETE FROM storage_upload_leases');
    const resumed=await tick();
    assert.ok(resumed.inventory);assert.ok(first.item()&&second.item());
    assert.equal(f.events.puts,0);assert.equal(resumed.releasedBytes,0);
  }finally{f.close();}
});

test('a deferred native check keeps its cursor and cannot starve later metadata sweeps during prolonged offline delivery',async()=>{
  const f=fixture();
  try{
    const job=crypto.randomUUID(),account=crypto.randomUUID(),native=crypto.randomUUID();
    f.db.createJob(job,f.cid);
    f.db.sqlite.prepare("UPDATE jobs SET status='delivering' WHERE id=?").run(job);
    const registry=path.join(f.root,'agent-accounts','antigravity');
    const profile=path.join(registry,'profiles',account,'.gemini','antigravity-cli','conversations');
    fs.mkdirSync(profile,{recursive:true});
    fs.writeFileSync(path.join(registry,'index.json'),JSON.stringify({accounts:[{id:account}]}));
    fs.writeFileSync(path.join(profile,native+'.db'),'fixture');
    let inspections=0;
    Object.assign(f.host,{agy:{inventory:()=>{inspections++;return {nativeFiles:1,logs:0,blocked:0};}}});
    f.host.inventory=StorageHost.prototype.inventory.bind(f.host);
    const tick=async()=>(await runStorageMaintenance(f.host,{maxItems:4})).inventory as ReturnType<StorageHost['inventory']>;
    const first=await tick();
    assert.equal(first.phase,'agy');assert.ok(first.pending);assert.equal(first.nextFullAt,f.now+day);
    assert.equal(inspections,0);
    f.advance(day);
    const second=await tick();
    assert.equal(second.cycle,first.cycle+1);assert.equal(second.phase,'agy');assert.ok(second.pending);
    assert.equal(inspections,0);
    f.db.sqlite.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(job);
    const idle=f.host.inventory();
    assert.equal(inspections,1);assert.equal(idle.phase,'done');assert.ok(!idle.pending);
  }finally{f.close();}
});

test('mapping retry precedes untouched backlog after a restart without losing a new report or bypassing retry time',async()=>{
  const f=fixture();try{
    const old=[f.add('upload','previous 1'),f.add('output','previous 2')];
    f.host.files.beforeIsolation=async()=>{throw Error('storage_yield_to_user');};
    const first=await f.early(2);
    assert.equal(first.committed,2);assert.equal(first.published,0);assert.equal(f.pending(),2);
    assert.ok(old.every(x=>!x.version().early_published_at && fs.existsSync(x.file)));
    f.restart();
    const next=Array.from({length:36},(_,i)=>f.add('output','incoming '+i));
    const held=await f.early(1);
    assert.equal(held.committed,1);assert.equal(held.reused,0);
    assert.ok(old.every(x=>!x.version().early_published_at),'original claim and backoff still apply');
    f.advance(60_001);
    const retry=await f.early(3);
    assert.equal(retry.reused,2);assert.equal(retry.committed,1);assert.equal(retry.published,3);
    assert.equal(f.events.puts,4);assert.equal(f.events.gets,0);
    assert.ok(old.every(x=>x.version().early_published_at && fs.existsSync(x.file)));
    assert.equal(next.filter(x=>x.item().current_version).length,2);
    assert.equal(f.pending(),34);
  }finally{f.close();}
});

test('mapping batch persists each checked entry before a foreground arrival interrupts its first due release',async()=>{
  const f=fixture();try{
    const docs=[f.add('upload','due one'),f.add('output','due two'),f.add('output','due three')];
    drainStorageRegistrations(f.host,()=>true,()=>assert.fail('registration failed'));
    f.advance(16*day);
    let foreground=false,releases=0,atFirst=0;
    const receipt=await runEarlyUploads(f.host,3,{
      available:()=>true,attempt:()=>true,foreground:()=>{if(foreground)throw Error('storage_yield_to_user');},
      blocked:()=>{},release:async()=>{
        releases++;atFirst=docs.filter(x=>x.version().early_published_at).length;
        foreground=true;throw Error('storage_yield_to_user');
      }
    });
    assert.equal(atFirst,3);assert.equal(receipt.published,3);assert.equal(releases,1);
    assert.equal(receipt.releasedBytes,0);assert.equal(f.pending(),0);
    assert.ok(docs.every(x=>fs.existsSync(x.file)));
    assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) n FROM storage_final_queue WHERE state='pending' AND kind='file'").get()!.n,3);
    f.restart();f.advance(60_001);
    assert.ok((await f.drain()).releasedBytes>0);assert.ok(docs.every(x=>!fs.existsSync(x.file)));
    assert.equal(f.events.puts,3);assert.equal(f.events.gets,0);
  }finally{f.close();}
});

test('mapping batch keeps remaining untouched early work out of individual archive calls in the same tick',async()=>{
  const f=fixture();try{
    const docs=Array.from({length:6},(_,i)=>f.add('output','pending '+i));
    drainStorageRegistrations(f.host,()=>true,()=>assert.fail('registration failed'));
    f.advance(16*day);
    f.db.sqlite.prepare("INSERT OR REPLACE INTO storage_scan_state VALUES('maintenance-phase',?,?)").run('{"next":"archive"}',f.now);
    const first=await runStorageMaintenance(f.host,{maxItems:4});
    assert.equal(first.early?.published,3);assert.equal(first.filesIsolated,0);
    assert.equal(f.events.puts,3);
    assert.equal(docs.filter(x=>!fs.existsSync(x.file)).length,3);
    const second=await runStorageMaintenance(f.host,{maxItems:4});
    assert.equal(second.early?.published,3);assert.equal(f.events.puts,6);
    assert.ok(docs.every(x=>!fs.existsSync(x.file)));
  }finally{f.close();}
});

test('mapping retry retains the obligation if the source goes missing before the receipt',async()=>{
  const f=fixture();try{
    const doc=f.add('upload','temporarily missing');
    f.events.publish=false;
    assert.equal((await f.early()).committed,1);
    fs.renameSync(doc.file,doc.file+'.held');
    f.events.publish=true;f.advance(60_001);
    const absent=await f.early();
    assert.deepEqual(absent.errors,['storage_early_original_not_local']);
    assert.equal(absent.published,0);assert.equal(f.pending(),1);
    assert.equal(doc.version().early_published_at,null);assert.equal(f.events.puts,1);
    fs.renameSync(doc.file+'.held',doc.file);
    f.advance(120_001);
    assert.equal((await f.early()).published,1);assert.equal(f.pending(),0);
    assert.equal(f.events.puts,1);assert.equal(fs.readFileSync(doc.file,'utf8'),'temporarily missing');
  }finally{f.close();}
});

test('mapping batch rechecks a new user read between another proof and the first scheduled release',async()=>{
  const f=fixture();try{
    const docs=[f.add('upload','read while mapping'),f.add('output','unrelated')];
    drainStorageRegistrations(f.host,()=>true,()=>assert.fail('registration failed'));
    f.advance(16*day);
    const verify=f.host.files.beforeIsolation!;
    let first='',proofs=0;
    f.host.files.beforeIsolation=async(u,id)=>{
      await verify(u,id);
      if(++proofs===1)first=id;
      if(proofs===2)f.catalog.touch(u,f.catalog.version(u,first).item_id,'user-read');
    };
    const receipt=await f.early();
    assert.equal(receipt.published,2);
    const read=docs.find(x=>x.version().id===first)!,other=docs.find(x=>x.version().id!==first)!;
    assert.ok(fs.existsSync(read.file));assert.ok(!fs.existsSync(other.file));
    assert.equal(read.item().usage_not_before,f.now+15*day);
    assert.equal(f.events.puts,2);
    f.advance(15*day-1);assert.equal((await f.drain()).releasedBytes,0);
    f.advance(1);assert.ok((await f.drain()).releasedBytes>0);
    assert.equal(f.events.puts,2);
  }finally{f.close();}
});

function coldVoice(f:ReturnType<typeof fixture>){
  const db=f.db.sqlite,id=crypto.randomUUID(),created=new Date(f.now-30*day).toISOString();
  const verified=new Date(f.now-20*day).toISOString(),month=created.slice(0,7);
  const audio=`voice-recordings/${user}/${month}/${id}.ogg`;
  const hash=(s:string)=>crypto.createHash('sha256').update(s).digest('hex');
  const archive=hash('encrypted voice'),remote=`${VOICE_RECORDING_REMOTE_ROOT}/${user}/${month}/${id}-${archive}.age`;
  const isolation=path.join(f.root,'old-voice');
  f.host.legacyRoots.voiceIsolationRoot=isolation;
  Object.assign(f.host.reader,{config:{allowedRoots:[VOICE_RECORDING_REMOTE_ROOT]}});
  f.db.createVoiceTranscription({id,userId:user,conversationId:f.cid,createdAt:created,rawText:'fixture',promptVersion:'fixture',model:'fixture',
    audio:{relativePath:audio,bytes:5,mimeType:'audio/ogg',sha256:hash('voice')}});
  const proof={audio_remote_drive_id:f.host.policy.driveId,audio_remote_path:remote,audio_verified_at:verified,
    audio_archive_sha256:archive,audio_archive_bytes:204};
  db.prepare(`UPDATE voice_transcriptions SET audio_generation=2,audio_storage_state='cold',audio_revision=4,
    audio_remote_drive_id=?,audio_remote_path=?,audio_verified_at=?,audio_archive_sha256=?,audio_archive_bytes=? WHERE id=?`)
    .run(proof.audio_remote_drive_id,remote,verified,archive,proof.audio_archive_bytes,id);
  const audit=db.prepare("INSERT INTO voice_recording_storage_audit VALUES(?,?,2,?,?,?,?,?,?)");
  audit.run(crypto.randomUUID(),id,2,'uploading','remote_verified','archive_remote_verified',JSON.stringify(proof),verified);
  audit.run(crypto.randomUUID(),id,4,'evicting','cold','local_evict_complete',
    JSON.stringify({audio_local_isolated_path:path.join(isolation,user,id,'2',id+'.ogg')}),new Date(f.now-19*day).toISOString());
  assert.equal(importLegacyIsolation(db,{kind:'voice',id,generation:2}).imported,1);
  db.prepare("UPDATE storage_legacy_generations SET released_at=? WHERE kind='voice' AND subject_id=?").run(f.now-10*day,id);
  drainStorageRegistrations(f.host,()=>true,()=>assert.fail('voice enrollment failed'));
  const get=()=>f.catalog.linked(user,'voice',id)[0];
  const work=()=>db.prepare("SELECT * FROM storage_file_work WHERE subject_id=? AND user_id=? AND kind='item'")
    .get(get().id,user) as {revision:number;queued_at:number;error:string|null;next_attempt_at:number;failures:number};
  return {id,get,work,hash};
}

test('cold voice acknowledges only the verified legacy work and daily inventory and archive do not report it missing',async()=>{
  const f=fixture();try{
    const v=coldVoice(f),db=f.db.sqlite,item=v.get();
    const state=()=>[db.prepare('SELECT * FROM storage_legacy_generations').all(),db.prepare('SELECT * FROM voice_transcriptions').all()];
    const original=state(),missing='storage_original_missing_archive_mapping_required';
    f.catalog.block(user,item.id,missing);
    for(const scope of ['archive','inventory-path'])f.catalog.issue(scope,item.id,user,missing);
    f.catalog.issue('early-upload',item.id,user,'storage_early_original_not_local');
    f.catalog.issue('other',item.id,user,missing);
    const receipt=await f.early(1);
    assert.equal(receipt.legacyVoice,1);assert.deepEqual(receipt.errors,[]);
    assert.equal(receipt.published+receipt.committed+receipt.reused+receipt.releasedBytes,0);
    assert.equal(f.events.puts+f.events.gets,0);assert.equal(f.pending(),0);
    assert.equal(v.get().current_version,null);assert.equal(v.get().last_used_at,item.last_used_at);
    assert.equal(v.get().blocked_reason,null);assert.equal(v.get().next_attempt_at,f.now+day);
    assert.deepEqual(db.prepare('SELECT scope FROM storage_issues WHERE resolved_at IS NULL').all().map(r=>r.scope),['other']);
    assert.equal(enrollVoiceFiles(f.catalog,v.id),1);assert.equal((await f.early()).legacyVoice,0);
    runInventory(f.host,false,{changesOnly:true});
    db.prepare("INSERT OR REPLACE INTO storage_scan_state VALUES('inventory-v2',?,?)")
      .run(JSON.stringify({number:1,stage:'roots',startedAt:f.now,after:0,processed:0}),f.now);
    const scan=runInventory(f.host,false,{maxRows:1,maxMs:1000});
    assert.equal(scan.roots.checked,1);assert.equal(scan.issues,0);
    f.advance(day+1);
    db.prepare("INSERT OR REPLACE INTO storage_scan_state VALUES('maintenance-phase',?,?)").run('{"next":"archive"}',f.now);
    const pass=await runStorageMaintenance(f.host,{maxItems:1});
    assert.equal(pass.blockedCount,0);assert.equal(pass.releasedBytes,0);assert.equal(v.get().next_attempt_at,f.now+day);
    assert.equal(db.prepare("SELECT count(*) n FROM storage_audit WHERE action='legacy_voice_work_reconciled' AND bytes=0").get()!.n,1);
    for(const table of ['storage_versions','storage_replicas','storage_final_queue','storage_legacy_imports'])
      assert.equal(db.prepare('SELECT COUNT(*) n FROM '+table).get()!.n,0);
    assert.deepEqual(state(),original);
  }finally{f.close();}
});

test('cold voice rejects incomplete, restored, rewritten or cross-account evidence and never certifies an absent original alone',async()=>{
  const f=fixture();try{
    const v=coldVoice(f),db=f.db.sqlite;
    assert.ok(verifiedColdVoice(f.host,v.get()));
    const changed=JSON.stringify({format:'pp-legacy-voice-v1',id:v.id,userId:user,size:5,generation:2,path:'other',sha256:v.hash('voice')});
    const cases=[
      "UPDATE voice_transcriptions SET audio_storage_state='restoring'",
      "UPDATE voice_transcriptions SET audio_storage_state='local'",
      "UPDATE voice_transcriptions SET audio_restored_at=created_at",
      "UPDATE voice_transcriptions SET audio_generation=3",
      "UPDATE voice_transcriptions SET audio_verified_at=NULL",
      "UPDATE voice_transcriptions SET audio_bytes=6",
      "UPDATE voice_transcriptions SET audio_sha256=printf('%064d',0)",
      "UPDATE voice_transcriptions SET audio_relative_path=audio_relative_path||'.tmp'",
      "UPDATE storage_legacy_generations SET user_id='other'",
      "UPDATE storage_legacy_generations SET archive_bytes=0",
      "UPDATE storage_legacy_generations SET remote_drive='other'",
      "UPDATE storage_legacy_generations SET remote_path=remote_path||'.bad'",
      "UPDATE storage_legacy_generations SET archive_sha256=printf('%064d',0)",
      "UPDATE storage_legacy_generations SET verified_at=0",
      "DELETE FROM storage_legacy_generations",
      "UPDATE storage_legacy_generations SET released_at=NULL",
      "UPDATE storage_legacy_generations SET manifest_sha256=printf('%064d',0)",
      "UPDATE storage_legacy_generations SET manifest_json='"+changed+"',manifest_sha256='"+v.hash(changed)+"'",
      "UPDATE voice_recording_storage_audit SET details_json='{}'",
      "DELETE FROM voice_recording_storage_audit",
      "UPDATE storage_items SET time_basis='write'",
      "UPDATE storage_items SET current_version='different'",
      "INSERT INTO storage_restores(user_id,kind,subject_id,attempt_id,state,stage,started_at,updated_at) SELECT user_id,'item',id,'new','restoring','downloading',1,1 FROM storage_items",
    ];
    for(const sql of cases){
      db.exec('SAVEPOINT corrupt');
      try{db.exec(sql);assert.equal(verifiedColdVoice(f.host,v.get()),false,sql);}
      finally{db.exec('ROLLBACK TO corrupt; RELEASE corrupt');}
    }
    f.host.reader.config.allowedRoots.length=0;
    assert.deepEqual((await f.early()).errors,['storage_early_original_not_local']);
    assert.equal(f.pending(),1);assert.equal(f.events.puts+f.events.gets,0);
  }finally{f.close();}
});

test('cold voice compare-and-set keeps a newer queue revision, unrelated issues and a source that reappears',async()=>{
  const f=fixture();try{
    const v=coldVoice(f),db=f.db.sqlite,stale=v.work(),item=v.get();
    f.catalog.issue('early-upload',item.id,user,'storage_early_original_not_local');
    db.prepare("UPDATE storage_file_work SET revision=revision+1 WHERE kind='item' AND subject_id=?").run(item.id);
    assert.equal(reconcileColdVoice(f.host,item,stale),'superseded');
    assert.equal(v.work().revision,stale.revision+1);
    const sameRevision=v.work();
    db.prepare("UPDATE storage_file_work SET queued_at=queued_at+1 WHERE kind='item' AND subject_id=?").run(item.id);
    assert.equal(reconcileColdVoice(f.host,item,sameRevision),'superseded');
    assert.equal(v.work().queued_at,sameRevision.queued_at+1);
    assert.equal(db.prepare("SELECT resolved_at FROM storage_issues WHERE scope='early-upload'").get()!.resolved_at,null);
    const file=f.host.source(item);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'rewrite');
    assert.equal(reconcileColdVoice(f.host,item,v.work()),false);
    assert.equal(fs.readFileSync(file,'utf8'),'rewrite');assert.equal(f.pending(),1);
    fs.unlinkSync(file);
    f.catalog.issue('early-upload',item.id,user,'storage_cloud_upload_network');
    assert.equal((await f.early()).legacyVoice,1);
    assert.equal(db.prepare("SELECT resolved_at FROM storage_issues WHERE scope='early-upload'").get()!.resolved_at,null);
  }finally{f.close();}
});

test('ordinary archive before a delayed cold voice retry preserves the queue until the exact due time and exports the receipt once',async()=>{
  const f=fixture();try{
    const v=coldVoice(f),db=f.db.sqlite,item=v.get(),missing='storage_early_original_not_local';
    f.catalog.issue('early-upload',item.id,user,missing);
    db.prepare("UPDATE storage_file_work SET next_attempt_at=?,failures=14,error=? WHERE kind='item' AND subject_id=?")
      .run(f.now+day,missing,item.id);
    const pending=v.work();
    const unresolved=()=>db.prepare("SELECT 1 FROM storage_issues WHERE scope='early-upload' AND resolved_at IS NULL").get();
    db.prepare("INSERT OR REPLACE INTO storage_scan_state VALUES('maintenance-phase',?,?)").run('{"next":"archive"}',f.now);
    const pass=await runStorageMaintenance(f.host,{maxItems:1});
    assert.equal(pass.operationsAttempted,1);assert.equal(pass.blockedCount,0);assert.equal(v.get().next_attempt_at,f.now+day);
    assert.deepEqual(v.work(),pending);assert.ok(unresolved());
    const copy=async()=>JSON.parse(JSON.stringify(await runStorageMaintenance(f.host,{preupload:'copy',maxItems:1}))).early;
    f.advance(day-1);assert.equal((await copy()).legacyVoice,0);
    assert.deepEqual(v.work(),pending);assert.ok(unresolved());
    f.advance(1);assert.equal((await copy()).legacyVoice,1);
    assert.equal(f.pending(),0);assert.equal(unresolved(),undefined);
    assert.equal((await copy()).legacyVoice,0);assert.equal(f.events.puts+f.events.gets,0);
  }finally{f.close();}
});

test('persistent missing evidence backs off for a day, but a real business change wakes it without waking cloud failures',async()=>{
  const f=fixture();try{
    const doc=f.add('output','regained'),db=f.db.sqlite;
    drainStorageRegistrations(f.host,()=>true,()=>assert.fail());
    fs.unlinkSync(doc.file);
    db.prepare("UPDATE storage_file_work SET failures=13,error='storage_early_original_not_local' WHERE kind='item'").run();
    assert.deepEqual((await f.early()).errors,['storage_early_original_not_local']);
    const work=()=>db.prepare("SELECT * FROM storage_file_work WHERE kind='item'").get()!;
    assert.equal(work().next_attempt_at,f.now+day);
    queuePersistentFile(f.catalog,doc.item(),true);assert.equal(work().next_attempt_at,f.now+day);
    fs.writeFileSync(doc.file,'regained');
    db.prepare("UPDATE files SET sha256=? WHERE id=?").run(crypto.createHash('sha256').update('regained').digest('hex'),doc.id);
    assert.equal((await f.early()).published,1);
    const other=f.add('output','offline');f.events.offline=true;
    assert.deepEqual((await f.early()).errors,['storage_cloud_api_network']);
    const offline=work();db.prepare('UPDATE files SET size=size+1 WHERE id=?').run(other.id);
    await f.early();assert.deepEqual(work(),offline);
  }finally{f.close();}
});

test('cold voice backlog reconciles 157 ready records in bounded preupload passes without spending transfer slots',async()=>{
  const f=fixture();try{
    f.catalog.transaction(()=>{for(let n=0;n<157;n++)coldVoice(f);});
    const db=f.db.sqlite;
    assert.equal(f.pending(),157);
    db.prepare("UPDATE storage_file_work SET priority=0,error='storage_early_original_not_local',failures=30,next_attempt_at=?")
      .run(f.now-1);
    const counts:number[]=[];
    for(let n=0;n<4;n++){
      const receipt=await runStorageMaintenance(f.host,{preupload:'copy',maxItems:32,budgetMs:90_000});
      assert.equal(receipt.operationsAttempted,0);assert.equal(receipt.blockedCount,0);
      assert.equal(receipt.releasedBytes,0);assert.ok(receipt.early);counts.push(receipt.early.legacyVoice);
    }
    assert.deepEqual(counts,[64,64,29,0]);assert.equal(f.pending(),0);
    assert.equal(db.prepare("SELECT count(DISTINCT item_id) n FROM storage_audit WHERE action='legacy_voice_work_reconciled' AND bytes=0").get()!.n,157);
    assert.equal(db.prepare("SELECT count(*) n FROM storage_legacy_generations WHERE released_at IS NOT NULL").get()!.n,157);
    assert.equal(db.prepare('SELECT count(*) n FROM storage_versions').get()!.n,0);
    assert.equal(f.events.puts+f.events.gets,0);
  }finally{f.close();}
});

test('persistent missing evidence from a detached business link wakes on relink or rediscovery, without resetting ordinary retries',async()=>{
  const f=fixture();try{
    const doc=f.add('output','pending relink'),db=f.db.sqlite;
    drainStorageRegistrations(f.host,()=>true,()=>assert.fail());
    const item=doc.item(),work=()=>db.prepare("SELECT * FROM storage_file_work WHERE kind='item' AND subject_id=?").get(item.id)!;
    db.prepare("UPDATE storage_file_work SET failures=13,error='storage_early_file_owner' WHERE kind='item'").run();
    db.prepare("UPDATE conversations SET deleted_at=? WHERE id=?").run(new Date(f.now).toISOString(),f.cid);
    assert.deepEqual((await f.early()).errors,['storage_early_file_owner']);assert.equal(work().next_attempt_at,f.now+day);
    db.prepare("UPDATE conversations SET deleted_at=NULL WHERE id=?").run(f.cid);
    db.prepare("UPDATE files SET sha256=? WHERE id=?").run(crypto.createHash('sha256').update('pending relink').digest('hex'),doc.id);
    drainStorageRegistrations(f.host,()=>true,()=>assert.fail());
    assert.equal(work().next_attempt_at,0);
    db.prepare("UPDATE storage_file_work SET failures=13,error='storage_early_original_not_local',next_attempt_at=? WHERE kind='item'").run(f.now+day);
    runInventory(f.host,false,{changesOnly:true});
    db.prepare("INSERT OR REPLACE INTO storage_scan_state VALUES('inventory-v2',?,?)")
      .run(JSON.stringify({number:1,stage:'roots',startedAt:f.now,after:0,processed:0}),f.now);
    runInventory(f.host,false,{maxRows:1,maxMs:1000});
    assert.equal(work().next_attempt_at,0);
    assert.equal((await f.early()).published,1);
  }finally{f.close();}
});
