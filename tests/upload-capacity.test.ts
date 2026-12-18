import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import test,{type TestContext} from 'node:test';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import sharp from 'sharp';
import {createApp} from '../server/app.js';
import {UploadCapacity} from '../server/upload-capacity.js';
import {storageUploadActive} from '../server/storage-release-scope.js';
import {StorageHost} from '../server/storage-host.js';
import {StorageCatalog} from '../server/storage-catalog.js';
import {enrollRegisteredFiles,itemForFile} from '../server/storage-inventory.js';
import {maintenanceLock} from '../server/storage-maintenance.js';
import {streamRemoteUpload} from '../server/remote-transfer.js';
import {heavySample} from './verification-samples.js';

const MiB=1024**2,heavy=heavySample('storage','transfer');
const sha=(body:Buffer)=>crypto.createHash('sha256').update(body).digest('hex');
async function fixture(t:TestContext,max=256*MiB){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'upload-capacity-')),password='fixture-upload';
  const instance=createApp({projectRoot:process.cwd(),dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),
    username:'uploader',passwordHash:bcrypt.hashSync(password,4),
    sessionSecret:'test-upload-capacity-at-least-32-bytes',queueAutoStart:false,storageLifecycleEnabled:true,
    minimumFreeDiskBytes:1*MiB,maxStoredBytesPerUser:max});
  t.after(()=>{instance.beginShutdown();instance.db.close();fs.rmSync(root,{recursive:true,force:true});});
  const a=request.agent(instance.app),login=await a.post('/api/auth/login').send({username:'uploader',password}).expect(200);
  const csrf=login.body.csrfToken,db=instance.db,config=instance.config,header={'X-CSRF-Token':csrf,'Tus-Resumable':'1.0.0'};
  const cid=(await a.post('/api/conversations').set('X-CSRF-Token',csrf).expect(201)).body.conversation.id as string;
  const prefix='/api/conversations/'+cid;
  const user=db.getConversation(cid)!.user_id,dir=path.join(config.tenantRoot,user,'conversations',cid,'uploads');
  db.sqlite.prepare("INSERT OR REPLACE INTO storage_scan_state VALUES('watermark',?,?)").run('{"level":"high"}',Date.now());
  const create=(n:number)=>a.post('/api/uploads').set(header).set('Upload-Length',String(n))
    .set('Upload-Metadata','conversationId '+Buffer.from(cid).toString('base64')+',filename '+Buffer.from('chunk.bin').toString('base64'));
  const patch=(location:string,payload:Buffer,offset:number)=>a.patch(location).set(header).set('Upload-Offset',String(offset))
    .set('Content-Type','application/offset+octet-stream').send(payload);
  const attach=(body:Buffer)=>a.post(prefix+'/draft/files').set(header).attach('files',body,'image.png');
  const count=()=>Number(db.sqlite.prepare('SELECT count(*) n FROM storage_upload_leases').get()!.n);
  return {root,db,config,user,cid,dir,a,prefix,create,patch,attach,header,count,instance};
}

test('logical high admits multipart images and attachments during a maintenance lock, keeps originals and accepts an in-progress follow-up',async t=>{
  const f=await fixture(t);
  const png=await sharp({create:{width:40,height:40,channels:3,background:'#358'}}).png().toBuffer();
  const sample=heavy?8*MiB:2048;
  const images=[sample-1,sample,sample+1].map(n=>Buffer.concat([png,Buffer.alloc(n-png.length)]));
  const release=maintenanceLock(path.join(f.root,'maintenance'));
  let files:{id:string;relative_path:string}[];
  try{
    const upload=f.a.post(f.prefix+'/draft/files').set(f.header);
    images.forEach((body,i)=>upload.attach('files',body,{filename:i+'.png',contentType:'image/png'}));
    files=(await upload.expect(201)).body.uploadedFiles;
    assert.equal(files.length,3);assert.equal(f.count(),0);
    const catalog=new StorageCatalog(f.db.sqlite),host=Object.assign(Object.create(StorageHost.prototype),{
      db:f.db.sqlite,catalog,roots:{dataRoot:f.config.dataRoot,tenantRoot:f.config.tenantRoot,hostUserId:f.user,hostRootCodexHome:f.root},
    }) as StorageHost;
    enrollRegisteredFiles(catalog,host.roots,files[0].id);
    const draft=itemForFile(catalog,f.user,files[0].id)!;
    assert.throws(()=>host.guardObject(draft,host.source(draft)),/storage_active_draft/);
    assert.equal((await f.a.get(f.prefix).expect(200)).body.composerDraft.files.length,3);
    for(const [i,file] of files.entries()){
      assert.equal(sha(fs.readFileSync(path.join(f.config.tenantRoot,f.user,'conversations',f.cid,file.relative_path))),sha(images[i]));
      assert.equal(sha((await f.a.get('/api/files/'+file.id).expect(200)).body),sha(images[i]));
    }
    await f.a.get('/api/files/'+files[2].id+'/thumbnail').expect(200);
    const submitted=await f.a.post(f.prefix+'/messages').set(f.header).field('message','first').field('useComposerDraft','true').expect(202);
    f.db.sqlite.prepare("UPDATE jobs SET status='running' WHERE id=?").run(submitted.body.job.id);
    assert.deepEqual(f.db.listMessages(f.cid)[0].files.map(file=>file.id),files.map(file=>file.id));
  }finally{release();}
  const next=await f.attach(images[2]).expect(201);
  const queued=await f.a.post(f.prefix+'/messages').set(f.header).field('message','later').field('useComposerDraft','true').expect(202);
  assert.equal(queued.body.pendingPrompt.files[0].id,next.body.uploadedFiles[0].id);
  assert.equal(f.db.listMessages(f.cid).length,1);assert.equal(f.count(),0);
});

test('tus keeps its offset across interruption, publishes the exact complete file despite high utilization and does not double register',async t=>{
  const f=await fixture(t),size=heavy?64*MiB:128*1024,chunk=heavy?8*MiB:16*1024;
  const location=(await f.create(size).expect(201)).headers.location;
  const hash=crypto.createHash('sha256');
  for(let i=0;i<size;i+=chunk){
    if(i===chunk){
      await f.instance.resumableUploads.recover();
      await f.a.head(location).set(f.header).expect(200).expect('Upload-Offset',String(chunk));
      await f.patch(location,Buffer.from('stale'),0).expect(409);
    }
    const data=Buffer.alloc(chunk,i/chunk+1);hash.update(data);
    await f.patch(location,data,i).expect(204).expect('Upload-Offset',String(i+chunk));
  }
  const file=(await f.a.get(location+'/result').expect(200)).body.uploadedFiles[0];
  assert.equal(file.size,size);assert.equal(file.sha256,hash.digest('hex'));
  assert.equal(sha(fs.readFileSync(path.join(f.config.tenantRoot,f.user,'conversations',f.cid,file.relative_path))),file.sha256);
  await f.a.get(location+'/result').expect(200);
  assert.equal(f.db.listFiles(f.cid).length,1);assert.equal(f.count(),0);
});

test('actual disk floor applies only to outstanding bytes and cross-process reservations, separately from quota and measurement failure',async t=>{
  const f=await fixture(t,64*MiB),db=f.db.sqlite;
  let free=22*MiB,broken=false;
  const statfs=fs.statfsSync;
  t.mock.method(fs,'statfsSync',(root:string)=>{
    if(broken)throw new Error('statfs unavailable');
    return {...statfs(root),bsize:1,blocks:100*MiB,bavail:free};
  });
  const both=await Promise.all([f.create(10*MiB),f.create(10*MiB)]);
  assert.deepEqual(both.map(r=>r.status).sort(),[201,507]);
  assert.equal(both.find(r=>r.status===507)!.body.code,'DISK_WATERMARK');
  const location=both.find(r=>r.status===201)!.headers.location;
  await f.patch(location,Buffer.alloc(4*MiB),0).expect(204);free-=4*MiB;
  // 18 MiB free - 6 MiB remaining - 10 MiB floor = exactly 2 MiB.
  const second=await f.create(2*MiB).expect(201);
  assert.equal((await f.create(1).expect(507)).body.code,'DISK_WATERMARK');
  await f.a.delete(second.headers.location).set(f.header).expect(204);
  await f.a.delete(location).set(f.header).expect(204);
  assert.equal(f.db.sumActiveResumableBytesForUser(f.user),0);
  assert.deepEqual(fs.readdirSync(f.instance.resumableUploads.root),[]);
  free=22*MiB; // Both temporary uploads have been removed.
  const one=new UploadCapacity(db,f.config),another=new UploadCapacity(db,f.config);
  let written=0;
  const live=one.begin('multipart',12*MiB,()=>written);
  assert.ok(storageUploadActive(db));assert.throws(()=>another.check(1),/预留/);
  written=9*MiB;free-=written;assert.doesNotThrow(()=>one.check());
  live.finish();live.finish();assert.equal(f.count(),0);
  free=MiB-1;
  assert.equal((await f.attach(Buffer.from('a')).expect(507)).body.code,'DISK_WATERMARK');
  broken=true;
  assert.equal((await f.create(100).expect(503)).body.code,'DISK_CAPACITY_UNAVAILABLE');
  assert.equal((await f.attach(Buffer.from('b')).expect(503)).body.code,'DISK_CAPACITY_UNAVAILABLE');
  broken=false;free=90*MiB;
  assert.equal((await f.create(65*MiB).expect(413)).body.code,'USER_STORAGE_LIMIT');
  assert.equal(f.count(),0);assert.deepEqual(fs.readdirSync(f.dir),[]);
  assert.deepEqual(fs.readdirSync(f.instance.resumableUploads.root),[]);
});

test('real Worker streams signal foreground activity through completion and release on failure',async t=>{
  const f=await fixture(t),db=f.db.sqlite,capacity=new UploadCapacity(db,f.config);
  const data=Buffer.from('worker file');
  const source=()=>Readable.from((async function*(){
    assert.ok(storageUploadActive(db));yield data;
  })());
  const target=path.join(f.root,'worker.part');
  const result=await streamRemoteUpload(source(),target,data.length,capacity);
  assert.equal(result.sha256,sha(data));assert.equal(f.count(),0);
  fs.rmSync(target);await assert.rejects(streamRemoteUpload(source(),target,data.length+1,capacity));
  assert.equal(f.count(),0);assert.ok(!fs.existsSync(target));
});

test('multipart sets the foreground marker before writing and releases its reservation and temporary files on ENOSPC',async t=>{
  const f=await fixture(t);
  const open=fs.promises.open;
  let calls=0;
  t.mock.method(fs.promises,'open',async(name:string,flags:string)=>{
    if(typeof name==='string' && name.startsWith(f.dir+'/')){
      assert.ok(storageUploadActive(f.db.sqlite));calls++;
      if(calls===2)throw Object.assign(new Error('no space'),{code:'ENOSPC'});
    }
    return open(name,flags);
  });
  const result=await f.a.post(f.prefix+'/draft/files').set(f.header)
    .attach('files',Buffer.from('first'),'a.bin').attach('files',Buffer.from('second'),'b.bin').expect(507);
  assert.equal(result.body.code,'DISK_FULL');assert.equal(calls,2);assert.equal(f.count(),0);
  assert.deepEqual(fs.readdirSync(f.dir),[]);
  assert.equal(f.db.listFiles(f.cid).length,0);
});
