import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {AppDatabase,LEGACY_USER_ID} from '../server/db.js';
import {StorageCatalog} from '../server/storage-catalog.js';
import {StorageChunkStore,sha256Path} from '../server/storage-chunks.js';
import {StorageFileLifecycle} from '../server/storage-file-lifecycle.js';
import {storagePolicy} from '../server/storage-lifecycle-policy.js';
import {enrollRegisteredFiles,itemForFile,storageRoot} from '../server/storage-inventory.js';
import {defaultColdStorageRoots} from '../server/conversation-cold-storage.js';
import {importLegacyConversation} from '../server/storage-legacy-import.js';
import {StorageNativeLifecycle,verifiedLegacyNativeOnly,legacyNativeRolloutPaths,validateLegacyNativeRollouts} from '../server/storage-native-lifecycle.js';
import {StorageHost} from '../server/storage-host.js';
import {collectConversationLineage} from '../server/conversation-lineage.js';
import type {ColdManifest} from '../server/conversation-cold-storage.js';

test('legacy conversion is one streaming pass; reopening one small planning file downloads only that file object',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-legacy-import-')),db=new AppDatabase(path.join(root,'data'),undefined,false);
  try{
    const cid=crypto.randomUUID(),tid=crypto.randomUUID(),old='2026-08-01T00:00:00Z',owner=LEGACY_USER_ID;
    db.createConversation(cid,'legacy');db.sqlite.prepare('UPDATE conversations SET last_active_at=?,codex_thread_id=? WHERE id=?').run(old,tid,cid);
    const project=crypto.randomUUID();db.sqlite.prepare('INSERT INTO projects(id,user_id,name,root_path,executor_id,is_default,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,0,0,?,?)').run(project,owner,'fixture',root,'tenant-local',old,old);
    db.sqlite.prepare('UPDATE conversations SET project_id=? WHERE id=?').run(project,cid);
    const roots={dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),hostRootCodexHome:path.join(root,'host'),hostUserId:crypto.randomUUID()};
    const workspace=path.join(roots.tenantRoot,owner,'conversations',cid),stage=path.join(root,'stage'),cloud=path.join(root,'cloud');
    fs.mkdirSync(workspace,{recursive:true});fs.mkdirSync(stage);fs.mkdirSync(cloud);
    const smallId=crypto.randomUUID(),largeId=crypto.randomUUID();
    const files=[{id:smallId,relative:'outputs/plan.txt',body:Buffer.from('Keep this small plan independently recoverable.')},
      {id:largeId,relative:'outputs/large.bin',body:crypto.randomBytes(3*1024**2+100)}];
    const entries=files.map(f=>{
      const target=path.join(stage,'file',f.relative);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,f.body);
      db.addFiles([{id:f.id,conversation_id:cid,message_id:null,original_name:path.basename(f.relative),relative_path:f.relative,mime_type:'application/octet-stream',size:f.body.length,kind:'output',created_at:old}]);
      return {root:'conversation' as const,kind:'file' as const,relativePath:f.relative,size:f.body.length,sha256:sha256Path(target),mode:0o600,uid:process.getuid!(),gid:process.getgid!()};
    });
    const rollout=`sessions/rollout-${tid}.jsonl`,nativeSource=path.join(stage,'rollout',rollout);
    fs.mkdirSync(path.dirname(nativeSource),{recursive:true});fs.writeFileSync(nativeSource,JSON.stringify({type:'session_meta',payload:{id:tid,source:'exec'}})+'\n');
    const nativeEntry={root:'codexHome',kind:'rollout',relativePath:rollout,size:fs.statSync(nativeSource).size,sha256:sha256Path(nativeSource)};
    const manifest=JSON.stringify({format:'conversation-cold-storage-v2',conversationId:cid,userId:owner,threadId:tid,generation:1,createdAt:old,plaintextBytes:entries.reduce((n,e)=>n+e.size,nativeEntry.size),entries:[...entries,nativeEntry]});
    const hash=crypto.createHash('sha256').update(manifest).digest('hex');fs.writeFileSync(path.join(stage,'manifest.json'),manifest);
    const key=path.join(root,'key'),recipient=path.join(root,'recipient'),plain=path.join(root,'legacy.tar'),encrypted=path.join(root,'legacy.age');
    execFileSync('age-keygen',['-o',key],{stdio:'ignore'});fs.writeFileSync(recipient,execFileSync('age-keygen',['-y',key]));
    execFileSync('tar',['-cf',plain,'-C',stage,'.']);execFileSync('age',['-R',recipient,'-o',encrypted,plain]);
    db.sqlite.prepare(`UPDATE conversation_storage SET state='cold',generation=1,manifest_json=?,manifest_sha256=?,archive_sha256=?,archive_bytes=?,remote_path='/legacy/package.age',remote_drive_id='drive',verified_at=? WHERE conversation_id=?`)
      .run(manifest,hash,sha256Path(encrypted),fs.statSync(encrypted).size,old,cid);
    let clock=Date.now();
    const catalog=new StorageCatalog(db.sqlite,()=>clock),policy={...storagePolicy({STORAGE_LIFECYCLE_ENABLED:'1',STORAGE_INSTANCE_ID:'test',STORAGE_REMOTE_ROOT:'/test',STORAGE_DRIVE_ID:'drive',STORAGE_AGE_RECIPIENT:recipient,STORAGE_AGE_IDENTITY:key}),chunkBytes:1024**2,scratchBytes:16*1024**2};
    let downloads=0,downloadBytes=0,legacyReads=0;
    const chunks=new StorageChunkStore(catalog,policy,path.join(root,'scratch'),{
      put:async(file,remote)=>{const destination=path.join(cloud,path.basename(remote));if(!fs.existsSync(destination))fs.copyFileSync(file,destination);},
      get:async(remote,file)=>{const source=path.join(cloud,path.basename(remote));downloads++;downloadBytes+=fs.statSync(source).size;fs.copyFileSync(source,file);},
    });
    enrollRegisteredFiles(catalog,roots);
    const input={catalog,chunks,roots,conversationId:cid,legacyRoots:defaultColdStorageRoots({...roots,databasePath:path.join(roots.dataRoot,'codex-web.sqlite'),isolationRoot:path.join(root,'legacy-isolation')}),
      read:async()=>{legacyReads++;return fs.createReadStream(encrypted);}};
    assert.equal((await importLegacyConversation(input)).members,3);assert.equal(legacyReads,1);
    assert.equal((await importLegacyConversation(input)).alreadyImported,true);assert.equal(legacyReads,1);
    const home=path.join(roots.tenantRoot,owner,'codex-home');fs.mkdirSync(home,{recursive:true});
    const executorId=String(db.sqlite.prepare('SELECT executor_id FROM projects WHERE id=(SELECT project_id FROM conversations WHERE id=?)').get(cid)!.executor_id);
    const lineage=collectConversationLineage(db.sqlite,{conversationId:cid,userId:owner,executorId,codexHome:home});
    const legacy=JSON.parse(manifest) as ColdManifest;
    assert.equal(verifiedLegacyNativeOnly(catalog,legacy,1,home,'fixture',lineage,tid),true);
    assert.equal(db.sqlite.prepare('SELECT count(*) n FROM storage_native_units').get()!.n,0);
    const nativeVersion=String(db.sqlite.prepare("SELECT version_id FROM storage_legacy_members WHERE subject_id=? AND member=?").get(cid,`rollout/${rollout}`)!.version_id);
    db.sqlite.prepare('UPDATE storage_versions SET verified_at=NULL WHERE id=?').run(nativeVersion);
    assert.throws(()=>verifiedLegacyNativeOnly(catalog,legacy,1,home,'fixture',lineage,tid),/member_mapping_required/);
    db.sqlite.prepare('UPDATE storage_versions SET verified_at=? WHERE id=?').run(Date.now(),nativeVersion);
    db.sqlite.prepare("UPDATE storage_legacy_imports SET archive_sha256=? WHERE subject_id=?").run('0'.repeat(64),cid);
    assert.throws(()=>verifiedLegacyNativeOnly(catalog,legacy,1,home,'fixture',lineage,tid),/import_required/);
    db.sqlite.prepare("UPDATE storage_legacy_imports SET archive_sha256=? WHERE subject_id=?").run(sha256Path(encrypted),cid);
    fs.mkdirSync(path.join(home,'sessions'));fs.copyFileSync(nativeSource,path.join(home,rollout));
    assert.equal(verifiedLegacyNativeOnly(catalog,legacy,1,home,'fixture',lineage,tid),false);
    assert.equal(legacyReads,1); // Coverage reuses full validation, never redownloads successful packages.
    const item=itemForFile(catalog,owner,smallId)!;assert.equal(catalog.version(owner,item.current_version!).state,'cold');
    const before={downloads,downloadBytes};
    const lifecycle=new StorageFileLifecycle(catalog,chunks,path.join(root,'isolation'),(u,r)=>storageRoot(catalog,roots,u,r),()=>undefined);
    fs.unlinkSync(path.join(home,rollout));
    const host=Object.assign(Object.create(StorageHost.prototype),{db:db.sqlite,catalog,chunks,roots,native:{files:lifecycle,restore:async()=>false},importConversation:()=>importLegacyConversation(input)}) as StorageHost;
    await host.preheatConversation(owner,cid,tid);
    assert.equal(sha256Path(path.join(home,rollout)),nativeEntry.sha256);
    assert.equal(fs.existsSync(path.join(home,'state_5.sqlite')),false);
    assert.throws(()=>legacyNativeRolloutPaths(legacy,crypto.randomUUID()),/thread_unavailable/);
    validateLegacyNativeRollouts(home,tid,new Set([rollout]));
    assert.throws(()=>validateLegacyNativeRollouts(home,crypto.randomUUID(),new Set([rollout])),/metadata_mismatch/);
    before.downloads=downloads;before.downloadBytes=downloadBytes;
    const restored=await lifecycle.restore(owner,item.id,'user-read');assert.deepEqual(fs.readFileSync(restored),files[0].body);
    assert.equal(downloads-before.downloads,1);assert.ok(downloadBytes-before.downloadBytes<1024);assert.equal(legacyReads,1);
    assert.equal(fs.existsSync(path.join(workspace,files[1].relative)),false);
    // Production v2 packages often kept the real index row after their rollout
    // went cold. Rejoin that row to the verified member without downloading or
    // re-uploading it; the resulting consistent unit must genuinely restore.
    fs.unlinkSync(path.join(home,rollout));
    const index=new DatabaseSync(path.join(home,'state_5.sqlite'));
    index.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,source TEXT)');
    index.prepare('INSERT INTO threads VALUES(?,?,?)').run(tid,path.join(home,rollout),'exec');index.close();
    clock+=100*86400000;
    const native=new StorageNativeLifecycle(catalog,chunks,roots,path.join(root,'native-isolation'),()=>undefined),beforeArchive=downloads;
    const unit=await native.archive(cid,'fixture',tid);assert.ok(unit);assert.equal(downloads,beforeArchive);
    const stored=JSON.parse(String(db.sqlite.prepare('SELECT manifest_json FROM storage_native_units WHERE id=?').get(unit!)!.manifest_json));
    assert.equal(stored.rollouts[0].versionId,nativeVersion);assert.deepEqual(stored.lineage.threads[0].paths,[rollout]);
    assert.equal(await native.restore(owner,cid,tid),true);assert.equal(sha256Path(path.join(home,rollout)),nativeEntry.sha256);
    assert.equal(legacyReads,1);
    assert.equal(fs.readdirSync(chunks.scratch).length,0);
  }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('a retained verified generation converts after current state resets, without replacing an active newer original',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'legacy-retained-')),db=new AppDatabase(path.join(root,'data'),undefined,false);
 try{
  const cid=crypto.randomUUID(),owner=LEGACY_USER_ID;db.createConversation(cid,'fixture');
  const roots={dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),hostRootCodexHome:path.join(root,'host'),hostUserId:crypto.randomUUID(),lifecycleRoot:path.join(root,'lifecycle')};
  const stage=path.join(root,'stage'),relative='outputs/fixture.txt';fs.mkdirSync(path.join(stage,'file','outputs'),{recursive:true});
  const original=path.join(stage,'file',relative);fs.writeFileSync(original,'historical bytes');
  const native=path.join(stage,'rollout','sessions','fixture.jsonl');fs.mkdirSync(path.dirname(native),{recursive:true});fs.writeFileSync(native,'old native');
  const manifest=JSON.stringify({format:'conversation-cold-storage-v2',conversationId:cid,userId:owner,generation:1,createdAt:new Date().toISOString(),plaintextBytes:26,
   entries:[{kind:'file',root:'conversation',relativePath:relative,size:16,sha256:sha256Path(original)},{kind:'rollout',root:'codexHome',relativePath:'sessions/fixture.jsonl',size:10,sha256:sha256Path(native)}]});
  fs.writeFileSync(path.join(stage,'manifest.json'),manifest);
  const key=path.join(root,'key'),recipient=path.join(root,'recipient'),archive=path.join(root,'old.age');execFileSync('age-keygen',['-o',key],{stdio:'ignore'});fs.writeFileSync(recipient,execFileSync('age-keygen',['-y',key]));
  execFileSync('tar',['-cf',path.join(root,'old.tar'),'-C',stage,'.']);execFileSync('age',['-R',recipient,'-o',archive,path.join(root,'old.tar')]);
  const current=db.sqlite.prepare('SELECT * FROM conversation_storage WHERE conversation_id=?').get(cid);
  db.sqlite.prepare(`INSERT INTO storage_legacy_generations(kind,subject_id,generation,user_id,manifest_json,manifest_sha256,remote_drive,remote_path,archive_sha256,archive_bytes,verified_at)
    VALUES('conversation',?,1,?,?,?,'fixture','/old.age',?,?,?)`).run(cid,owner,manifest,crypto.createHash('sha256').update(manifest).digest('hex'),sha256Path(archive),fs.statSync(archive).size,Date.now());
  const active=path.join(roots.tenantRoot,owner,'conversations',cid,relative);fs.mkdirSync(path.dirname(active),{recursive:true});fs.writeFileSync(active,'newer active local original');const activeHash=sha256Path(active);
  const catalog=new StorageCatalog(db.sqlite),cloud=new Map<string,Buffer>();const policy={...storagePolicy({STORAGE_LIFECYCLE_ENABLED:'1',STORAGE_INSTANCE_ID:'test',STORAGE_REMOTE_ROOT:'/test',STORAGE_DRIVE_ID:'fixture',STORAGE_AGE_IDENTITY:key,STORAGE_AGE_RECIPIENT:recipient}),chunkBytes:1024**2,scratchBytes:16*1024**2};
  const chunks=new StorageChunkStore(catalog,policy,path.join(root,'scratch'),{put:async(f,p)=>{cloud.set(p,fs.readFileSync(f));},get:async(p,f)=>{fs.writeFileSync(f,cloud.get(p)!);}});
  const missing=catalog.enroll({userId:owner,scope:'native-rollout',sourceKey:'sessions/fixture.jsonl',kind:'native-history',name:'later original',locator:{root:'native',path:'sessions/fixture.jsonl'},trustedUsedAt:Date.now()});
  let reads=0;const input={catalog,chunks,roots,conversationId:cid,generation:1,legacyRoots:defaultColdStorageRoots({...roots,databasePath:path.join(roots.dataRoot,'codex-web.sqlite'),isolationRoot:path.join(root,'isolation')}),read:async()=>{reads++;return fs.createReadStream(archive);}};
  const cache=path.join(roots.lifecycleRoot,'legacy-cipher-cache',owner,sha256Path(archive)+'.age');fs.mkdirSync(path.dirname(cache),{recursive:true});fs.writeFileSync(cache,'not an age archive');
  await assert.rejects(importLegacyConversation(input));assert.equal(reads,0);assert.equal(db.sqlite.prepare('SELECT verified_at FROM storage_legacy_imports WHERE subject_id=?').get(cid)!.verified_at,null);
  fs.copyFileSync(archive,cache);
  assert.equal((await importLegacyConversation(input)).members,2);assert.equal(reads,0,'existing ciphertext must not be downloaded again');
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM conversation_storage WHERE conversation_id=?').get(cid),current);
  assert.equal(sha256Path(active),activeHash);assert.equal(catalog.item(owner,missing.id).current_version,null,'missing later native item must not be promoted to old bytes');
  const oldNative=db.sqlite.prepare("SELECT version_id,item_id FROM storage_legacy_members WHERE subject_id=? AND member='rollout/sessions/fixture.jsonl'").get(cid)!;assert.equal(oldNative.item_id,missing.id);assert.ok(catalog.version(owner,String(oldNative.version_id)).verified_at);const item=catalog.linked(owner,'conversation',cid)[0];assert.equal(item.current_version,null);
  const member=db.sqlite.prepare('SELECT version_id FROM storage_legacy_members WHERE subject_id=?').get(cid)!;assert.ok(catalog.version(owner,String(member.version_id)).verified_at);
  assert.equal((await importLegacyConversation(input)).alreadyImported,true);assert.equal(reads,0);
  db.sqlite.prepare("UPDATE conversations SET deleted_at=? WHERE id=?").run(new Date().toISOString(),cid);
  await assert.rejects(importLegacyConversation(input),/owner/);assert.equal(reads,0);
 }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});
