import assert from 'node:assert/strict';
import {randomUUID as uuid,createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {AppDatabase,LEGACY_USER_ID as user} from '../server/db.js';
import {StorageHost} from '../server/storage-host.js';
import {StorageCatalog} from '../server/storage-catalog.js';
import {STORAGE_DAY as day} from '../server/storage-lifecycle-policy.js';
import {inventoryStatus,assertCheckpointCoverage} from '../server/storage-inventory-cycle.js';
import {runStorageMaintenance} from '../server/storage-maintenance.js';
import {itemForFile,storageRoot} from '../server/storage-inventory.js';

function fixture(){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'pp-inventory-cycle-')),cid=uuid();
  const roots={dataRoot:base+'/data',tenantRoot:base+'/tenants',hostUserId:user,hostRootCodexHome:base+'/home',lifecycleRoot:base+'/lifecycle'};
  let now=Date.now()+60_000,app:AppDatabase,host:StorageHost;
  const open=()=>{
    app=new AppDatabase(roots.dataRoot,undefined,false);
    host=Object.assign(Object.create(StorageHost.prototype),{db:app.sqlite,roots,catalog:new StorageCatalog(app.sqlite,()=>now)});
  };
  open();
  const project=app!.createProject(uuid(),user,'local',base,'local-host');
  app!.createConversation(cid,'isolated',undefined,user,project.id);
  const workspace=path.join(roots.tenantRoot,user,'conversations',cid);
  const add=(name:string)=>{
    const id=uuid(),relative='uploads/'+name,file=path.join(workspace,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'sample');
    app.addFile({id,conversation_id:cid,message_id:null,kind:'upload',relative_path:relative,original_name:name,
      size:6,mime_type:'application/octet-stream',created_at:new Date(now).toISOString()});
    return {file,id,item:()=>itemForFile(host.catalog,user,id)};
  };
  const drain=(maxRows=7)=>{
    let n=0;
    while(++n<300){
      const receipt=host.inventory(false,{maxRows});
      assert.ok(receipt.rows<=maxRows);
      if(!receipt.pending)return n;
    }
    assert.fail('bounded inventory did not complete');
  };
  return {get host(){return host;},get app(){return app;},get db(){return app.sqlite;},get now(){return now;},
    add,cid,workspace,drain,advance:(ms:number)=>{now+=ms;},restart(){app.close();open();},
    close(){app.close();fs.rmSync(base,{force:true,recursive:true});}};
}

test('daily repair resumes after an upload, a hard budget stop and a database reopen, including renamed entries before a lexical cursor',async()=>{
  const f=fixture();
  try{
    const library=storageRoot(f.host.catalog,f.host.roots,user,'library');
    fs.mkdirSync(library,{recursive:true});
    for(let i=0;i<96;i++)fs.writeFileSync(path.join(library,`p-${String(i).padStart(3,'0')}.bin`),String(i));
    fs.symlinkSync('p-004.bin',path.join(library,'linked.bin'));
    const enroll=f.host.catalog.enroll.bind(f.host.catalog);
    let admitted=0;
    f.host.catalog.enroll=input=>{
      if(++admitted===3)f.db.prepare("INSERT INTO storage_upload_leases VALUES('foreground','multipart','tenant',1,0,?)").run(Date.now()+60_000);
      return enroll(input);
    };
    const interrupted=await runStorageMaintenance(f.host,{maxItems:8,budgetMs:10000});
    assert.ok(interrupted.yieldedToUser);assert.equal(interrupted.operationsAttempted,0);assert.equal(admitted,3);
    const status=inventoryStatus(f.host).cycle!;
    assert.equal(status.stage,'library');assert.ok(status.walk);assert.ok(status.processed>0);
    const noTime=f.host.inventory(false,{maxMs:0});
    assert.equal(noTime.rows,0);assert.equal(noTime.pending,true);
    assert.deepEqual(inventoryStatus(f.host).cycle,status);f.restart();
    assert.deepEqual(inventoryStatus(f.host).cycle,status);
    assert.equal((await runStorageMaintenance(f.host,{maxItems:8})).operationsAttempted,0);
    f.db.exec('DELETE FROM storage_upload_leases');
    fs.writeFileSync(path.join(library,'before.bin'),'after the first page');
    fs.unlinkSync(path.join(library,'p-090.bin'));
    const late=f.add('unopened.bin');
    assert.ok(f.drain()>10);
    const done=inventoryStatus(f.host).cycle!;
    assert.equal(done.number,1);assert.equal(done.stage,'done');assert.equal(done.nextFullAt,f.now+day);
    assert.ok(late.item());assert.equal(f.host.catalog.linked(user,'path','library/before.bin').length,1);
    assert.equal(f.db.prepare("SELECT COUNT(*) n FROM storage_items WHERE kind='library'").get()!.n,96);
    assert.equal(f.db.prepare("SELECT COUNT(*) n FROM storage_issues WHERE scope='tree' AND reason='unmapped_symlink'").get()!.n,1);
    f.advance(day-1);
    const unchanged=f.host.inventory();assert.equal(unchanged.rows,0);assert.equal(unchanged.unchanged,true);
    const missed=f.add('missing.bin');
    f.db.prepare("DELETE FROM storage_file_work WHERE kind='file' AND subject_id=?").run(missed.id);
    assert.ok(!missed.item());assert.equal(f.host.inventory().rows,0);
    f.advance(1);f.drain();
    assert.ok(missed.item());assert.equal(inventoryStatus(f.host).cycle?.number,2);
    assert.equal(f.host.catalog.linked(user,'path','library/before.bin')[0].last_used_at,f.now-day);
    assert.equal(f.db.isTransaction,false);
  }finally{f.close();}
});

test('unopened changes, deletion, true usage and concurrent edits are reconciled without a second broad pass',()=>{
  const f=fixture();
  try{
    f.drain();
    const first=f.add('first.bin');
    const old=f.host.catalog.enroll.bind(f.host.catalog);let raced=false;
    f.host.catalog.enroll=input=>{
      if(!raced){raced=true;f.db.prepare('UPDATE files SET size=size+1 WHERE id=?').run(first.id);}
      return old(input);
    };
    const a=f.host.inventory();assert.equal(a.rows,1);assert.ok(a.pending);
    assert.equal(f.db.prepare("SELECT revision FROM storage_file_work WHERE kind='file' AND subject_id=?").get(first.id)!.revision,2);
    const next=f.host.inventory();assert.equal(next.registered,1);assert.ok(!next.pending);
    assert.equal(f.host.catalog.linked(user,'file',first.id).length,1);
    const enrolled=first.item()!,used=enrolled.last_used_at;
    f.advance(day-1);assert.equal(f.host.inventory().rows,0);
    assert.equal(first.item()!.last_used_at,used);
    f.host.catalog.touch(user,enrolled.id,'tool-read');
    const actual=first.item()!;assert.equal(actual.last_used_at,f.now);
    assert.equal(f.host.catalog.usageDeadline(actual),f.now+15*day);
    const row=f.db.prepare("EXPLAIN QUERY PLAN SELECT * FROM storage_items i WHERE kind!='native-history' AND scope!='backup-material' AND MAX(last_used_at+retention_days*86400000,next_attempt_at,usage_not_before)<=? ORDER BY MAX(last_used_at+retention_days*86400000,next_attempt_at,usage_not_before),last_used_at,id LIMIT 8").all(f.now);
    assert.match(JSON.stringify(row),/storage_due_files/);
    f.db.prepare("UPDATE files SET relative_path='uploads/elsewhere.bin' WHERE id=?").run(first.id);
    assert.ok(f.host.inventory().issues>0);
    assert.equal(first.item()!.locator_json,enrolled.locator_json);
    assert.throws(()=>f.host.guardObject(first.item()!,first.file),/storage_early_file_owner/);
    f.db.prepare('DELETE FROM files WHERE id=?').run(first.id);f.drain();
    assert.equal(f.db.prepare("SELECT COUNT(*) n FROM storage_issues WHERE scope='inventory-deleted' AND source_key=?").get(enrolled.id)!.n,1);
    assert.ok(fs.existsSync(first.file));assert.equal(f.host.catalog.item(user,enrolled.id).id,enrolled.id);
  }finally{f.close();}
});

test('checkpoint protects only its own workspace, survives malformed input, and replays a finished job output without opening the file',()=>{
  const f=fixture();
  try{
    f.drain();
    const job=uuid(),key='conversation:'+f.cid;
    f.app.createJob(job,f.cid);
    const filename=path.join(f.workspace,'outputs','answer.txt');
    fs.mkdirSync(path.dirname(filename),{recursive:true});fs.writeFileSync(filename,'result');
    f.db.prepare("INSERT INTO job_recovery_checkpoints VALUES(?,'bad json')").run(job);
    f.db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(job);
    assert.throws(()=>assertCheckpointCoverage(f.host,user,key),/registration_pending/);
    assert.doesNotThrow(()=>assertCheckpointCoverage(f.host,user,'conversation:'+uuid()));
    const first=f.host.inventory();assert.ok(first.issues>0);assert.equal(first.trees,1);
    assert.equal(f.host.catalog.linked(user,'path',key+'/outputs/answer.txt').length,1);
    assert.throws(()=>assertCheckpointCoverage(f.host,user,key),/registration_pending/);
    f.restart();
    const dependency=JSON.stringify({files:[filename],capturedAt:new Date(f.now).toISOString()});
    f.db.prepare('UPDATE job_recovery_checkpoints SET checkpoint_json=? WHERE job_id=?').run(dependency,job);
    const recovered=f.host.inventory();assert.equal(recovered.dependencies,1);assert.equal(recovered.pending,false);
    assert.equal(f.host.catalog.linked(user,'checkpoint',job)[0].retention_days,60);
    assert.doesNotThrow(()=>assertCheckpointCoverage(f.host,user,key));assert.equal(f.host.inventory().rows,0);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM storage_items').get()!.n,1);
  }finally{f.close();}
});

test('native review handles split UTF-8 headers and leaves both identity and age unchanged when idle',async()=>{
  const f=fixture();
  try{
    const id=uuid(),home=f.host.roots.hostRootCodexHome,dir=path.join(home,'sessions');
    f.db.prepare('UPDATE conversations SET codex_thread_id=? WHERE id=?').run(id,f.cid);
    fs.mkdirSync(dir,{recursive:true});const name=id+'.jsonl';
    const meta=JSON.stringify({type:'session_meta',payload:{prefix:'x'.repeat(4040)+'上下文'.repeat(3000),id}});
    fs.writeFileSync(path.join(dir,name),meta+'\n'+'x'.repeat(100_000));
    const run=async()=>{
      f.db.prepare("INSERT OR REPLACE INTO storage_scan_state VALUES('maintenance-phase',?,?)").run('{"next":"native"}',f.now);
      return runStorageMaintenance(f.host,{maxItems:1});
    };
    await run();
    const marker=()=>f.db.prepare('SELECT updated_at FROM storage_scan_state WHERE name=?').get('native-inventory:'+user)!.updated_at;
    const stamp=marker(),item=f.host.catalog.linked(user,'native-conversation',f.cid)[0];
    assert.ok(item);assert.equal(item.kind,'native-history');assert.equal(item.source_key,'sessions/'+name);
    f.advance(60_000);
    await run();assert.equal(marker(),stamp);
    assert.equal(f.host.catalog.item(user,item.id).last_used_at,item.last_used_at);
    f.advance(day);await run();assert.equal(marker(),f.now);
  }finally{f.close();}
});

test('legacy evidence can arrive out of order and detaching a voice path removes only its transfer work',()=>{
  const f=fixture();
  try{
    f.drain();
    const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
    const when=new Date(f.now).toISOString(),id=uuid(),relative=`voice-recordings/${user}/${id}.opus`;
    const source=path.join(f.host.roots.dataRoot,relative);
    fs.mkdirSync(path.dirname(source),{recursive:true});fs.writeFileSync(source,'voice');
    f.app.createVoiceTranscription({id,userId:user,conversationId:f.cid,createdAt:when,rawText:'test',model:'test',promptVersion:'test',
      audio:{relativePath:relative,bytes:5,mimeType:'audio/ogg',sha256:hash('voice')}});
    assert.equal(f.host.inventory().registered,1);
    const item=f.host.catalog.linked(user,'voice',id)[0];
    assert.ok(f.db.prepare("SELECT 1 FROM storage_file_work WHERE kind='item' AND subject_id=?").get(item.id));
    const record=(name:string,details:unknown)=>f.db.prepare(`INSERT INTO conversation_storage_audit(
      id,conversation_id,generation,revision,from_state,to_state,action,details_json,created_at)
      VALUES(?,?,1,1,'local','local',?,?,?)`).run(uuid(),f.cid,name,JSON.stringify(details),when);
    record('local_evict_complete',{local_isolated_path:f.workspace+'/old'});
    assert.equal(f.host.inventory().legacy,0);
    const manifest=JSON.stringify({format:'conversation-cold-storage-v3',conversationId:f.cid,generation:1,userId:user});
    const verified={manifest_json:manifest,manifest_sha256:hash(manifest),remote_drive_id:'fixture',remote_path:'/proof',
      archive_sha256:hash('encrypted'),archive_bytes:32};
    record('remote_verify',verified);assert.equal(f.host.inventory().legacy,1);
    record('remote_verify',verified);assert.equal(f.host.inventory().legacy,0);
    f.db.prepare('UPDATE voice_transcriptions SET audio_relative_path=NULL WHERE id=?').run(id);
    const receipt=f.host.inventory();assert.equal(receipt.changes,1);assert.equal(receipt.rows,1);
    assert.ok(!f.db.prepare("SELECT 1 FROM storage_file_work WHERE kind='item' AND subject_id=?").get(item.id));
    assert.equal(f.host.catalog.item(user,item.id).locator_json,item.locator_json);
    assert.equal(fs.readFileSync(source,'utf8'),'voice');
    assert.equal(f.host.inventory().rows,0);
  }finally{f.close();}
});
