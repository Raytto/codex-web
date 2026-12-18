import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {AppDatabase,LEGACY_USER_ID} from '../server/db.js';
import {StorageCatalog} from '../server/storage-catalog.js';
import type {StorageHost} from '../server/storage-host.js';
import {UploadCapacity} from '../server/upload-capacity.js';
import {disjointStorageRoots,measureStorage} from '../server/storage-metrics.js';

test('physical metrics exclude absent isolation intents, avoid root overlap and backup material duplication, and keep logical watermarks separate from upload safety',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-metric-')),dataRoot=path.join(root,'data'),db=new AppDatabase(dataRoot,undefined,false);
 try{
  const now=Date.now(),catalog=new StorageCatalog(db.sqlite,()=>now),lifecycle=path.join(root,'lifecycle'),tenantRoot=path.join(root,'tenants');fs.mkdirSync(lifecycle);
  const host={db:db.sqlite,catalog,roots:{dataRoot,tenantRoot,lifecycleRoot:lifecycle,hostUserId:LEGACY_USER_ID,hostRootCodexHome:path.join(root,'native')},
   legacyRoots:{isolationRoot:path.join(root,'legacy'),voiceIsolationRoot:path.join(root,'voice-old')},policy:{highBytes:32*1024**3,softBytes:24*1024**3,hotBytes:8*1024**3},source:()=>{throw new Error('not materialized');}} as unknown as StorageHost;
  const item=catalog.enroll({userId:LEGACY_USER_ID,scope:'backup-material',sourceKey:'db',kind:'recovery',locator:{root:'backup-material',path:'db'},name:'db'});
  const version=catalog.registerVersion(LEGACY_USER_ID,item.id,{sha256:'a'.repeat(64),bytes:99999,fingerprint:'old'});
  db.sqlite.prepare(`INSERT INTO storage_replicas(id,user_id,version_id,path,purpose,created_at,verified_at,allocated_bytes,state) VALUES('intent',?,?,?,'isolation',?,?,999999,'planned')`)
   .run(LEGACY_USER_ID,version.id,path.join(lifecycle,'isolated',LEGACY_USER_ID,'absent'),now,now);
  const materialized=path.join(lifecycle,'materialized',LEGACY_USER_ID,'events');fs.mkdirSync(materialized,{recursive:true});fs.writeFileSync(path.join(materialized,'old.jsonl'),Buffer.alloc(100000));
  assert.deepEqual(disjointStorageRoots([root,lifecycle,root,dataRoot]),[root]);
  const report=measureStorage(host,{stateRoot:root,sharedRoots:[dataRoot]}) as any,account=report.accounts.find((r:any)=>r.id===LEGACY_USER_ID);
  assert.equal(account.isolatedAllocatedBytes,0);assert.equal(account.currentLogicalBytes,0);assert.ok(account.localAllocatedBytes>=100000);assert.ok(report.shared.sharedAllocatedBytes>0);
  db.sqlite.prepare("UPDATE storage_scan_state SET value_json=?,updated_at=? WHERE name='watermark'").run(JSON.stringify({level:'high'}),now);
  const admission=new UploadCapacity(db.sqlite,{dataRoot:root,tenantRoot:root,minimumFreeDiskBytes:1,storageLifecycleEnabled:true});
  const disk=fs.statfsSync(root),check=()=>admission.check(10*1024**2);
  for(const at of [now,now-31*60_000]){
    db.sqlite.prepare("UPDATE storage_scan_state SET updated_at=? WHERE name='watermark'").run(at);
    if(disk.bavail*disk.bsize-10*1024**2<disk.blocks*disk.bsize*.1)assert.throws(check,/安全余量/);
    else assert.doesNotThrow(check);
  }
 }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('measurement publishes complete samples atomically and ignores interrupted historical account rows',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-metric-batch-')),stateRoot=path.join(root,'state');
 const dataRoot=path.join(stateRoot,'data'),db=new AppDatabase(dataRoot,undefined,false);
 const lifecycle=path.join(stateRoot,'lifecycle'),summary=path.join(lifecycle,'last-measurement.json');
 const day=86_400_000;
 let now=Date.UTC(2026,11,19,12);
 const catalog=new StorageCatalog(db.sqlite,()=>now);
 const host={db:db.sqlite,catalog,roots:{dataRoot,tenantRoot:path.join(stateRoot,'tenants'),lifecycleRoot:lifecycle,
    hostUserId:LEGACY_USER_ID,hostRootCodexHome:path.join(stateRoot,'native')},
    legacyRoots:{isolationRoot:path.join(root,'legacy'),voiceIsolationRoot:path.join(root,'voice-old')},
    policy:{highBytes:32*1024**3,softBytes:24*1024**3,hotBytes:8*1024**3}} as unknown as StorageHost;
 const stored=(at:number)=>Number(db.sqlite.prepare('SELECT COUNT(*) n FROM storage_measurements WHERE at=?').get(at)!.n);
 const watermark=()=>db.sqlite.prepare("SELECT updated_at,value_json FROM storage_scan_state WHERE name='watermark'").get();
 try{
  fs.mkdirSync(lifecycle,{recursive:true});
  const old=now-8*day,partial=old+1000;
  const insert=db.sqlite.prepare('INSERT INTO storage_measurements VALUES(?,?,?)');
  insert.run(old,LEGACY_USER_ID,JSON.stringify({localAllocatedBytes:500}));
  insert.run(old,'__shared__',JSON.stringify({totalAllocatedBytes:800}));
  insert.run(partial,LEGACY_USER_ID,JSON.stringify({localAllocatedBytes:900}));
  const first=measureStorage(host,{stateRoot}) as any;
  const account=first.accounts.find((v:{id:string})=>v.id===LEGACY_USER_ID);
  assert.deepEqual(account.growth['7Days'],{from:old,allocatedBytes:account.localAllocatedBytes-500});
  assert.equal(stored(old),2);assert.equal(stored(partial),1);
  assert.equal(stored(now),first.accounts.length+1);
  const previous=watermark(),report=fs.readFileSync(summary,'utf8');
  assert.equal(JSON.parse(report).at,now);assert.equal(fs.statSync(summary).mode&0o777,0o600);
  now+=1000;
  const interrupted=()=>{
   assert.equal(stored(now),0);assert.deepEqual(watermark(),previous);
   assert.equal(fs.readFileSync(summary,'utf8'),report);assert.equal(db.sqlite.isTransaction,false);
  };
  // The shared root is checked after every per-account survey.
  const alias=path.join(root,'bad-alias');
  fs.symlinkSync(stateRoot,alias,'dir');
  assert.throws(()=>measureStorage(host,{stateRoot,sharedRoots:[alias]}),/storage_metrics_path_alias/);
  interrupted();
  // Refuse the last write in the batch, after account rows and total were staged.
  db.sqlite.exec(`CREATE TRIGGER stop_watermark BEFORE UPDATE ON storage_scan_state
    WHEN NEW.name='watermark' BEGIN SELECT RAISE(ABORT,'injected_measure_failure'); END`);
  assert.throws(()=>measureStorage(host,{stateRoot}),/injected_measure_failure/);
  interrupted();
  db.sqlite.exec('DROP TRIGGER stop_watermark');
  const next=measureStorage(host,{stateRoot}) as any;
  assert.equal(stored(now),next.accounts.length+1);assert.equal(watermark()?.updated_at,now);
  assert.equal(JSON.parse(fs.readFileSync(summary,'utf8')).at,now);
  assert.deepEqual(fs.readdirSync(lifecycle).filter(v=>v.startsWith('last-measurement.')),['last-measurement.json']);
 }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});
