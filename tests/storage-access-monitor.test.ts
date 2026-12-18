import { heavySample } from './verification-samples.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';

test('real kernel file reads advance only the addressed task object; maintenance and unrelated jobs do not heat it',async t=>{
  const capability=/^CapEff:\s*([0-9a-f]+)/m.exec(fs.readFileSync('/proc/self/status','utf8'))?.[1];
  if(!capability || !(BigInt('0x'+capability)&(1n<<21n))){t.skip('Real fanotify acceptance requires the host CAP_SYS_ADMIN; isolated image builds do not have it.');return;}
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-access-test-')),file=path.join(root,'source'),markers=path.join(root,'markers');fs.writeFileSync(file,'actual content');
  const item=crypto.randomUUID(),job=crypto.randomUUID(),owner=crypto.randomUUID();
  const child=spawn('python3',['-u',path.join(process.cwd(),'deploy/storage-access-monitor.py'),markers],{stdio:['pipe','pipe','pipe']});
  const lines=readline.createInterface({input:child.stdout});let error='';child.stderr.on('data',data=>error+=String(data));
  try{
    const ready=new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('monitor_start_timeout:'+error)),5000);
      lines.on('line',line=>{if(JSON.parse(line).event==='ready'){clearTimeout(timer);resolve();}});
      child.once('exit',()=>{clearTimeout(timer);reject(new Error('monitor_exited:'+error));});
    });
    child.stdin.write(JSON.stringify({files:[{id:item,userId:owner,path:file}],jobs:{[job]:owner}})+'\n');await ready;
    const read=(env:NodeJS.ProcessEnv)=>new Promise<void>((resolve,reject)=>{
      const reader=spawn(process.execPath,['-e','require("node:fs").readFileSync(process.argv[1])',file],{env:{...process.env,...env},stdio:'ignore'});
      reader.once('exit',code=>code===0?resolve():reject(new Error('reader_failed')));
    });
    await read({CODEX_WEB_AUTOMATION_JOB_ID:crypto.randomUUID()});assert.equal(fs.existsSync(path.join(markers,item+'.json')),false);
    await read({CODEX_WEB_AUTOMATION_JOB_ID:job,PPAGENT_STORAGE_MAINTENANCE:'1'});assert.equal(fs.existsSync(path.join(markers,item+'.json')),false);
    await read({CODEX_WEB_AUTOMATION_JOB_ID:job,PPAGENT_STORAGE_MAINTENANCE:'0'});
    const used=JSON.parse(fs.readFileSync(path.join(markers,item+'.json'),'utf8'));
    assert.equal(used.itemId,item);assert.equal(used.jobId,job);assert.equal(used.evidence,'tool-read');assert.match(used.processIdentity,/^.+:\d+:\d+$/);
  }finally{
    if(child.exitCode===null && child.signalCode===null){const stopped=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.stdin.end();await stopped;}
    lines.close();fs.rmSync(root,{recursive:true,force:true});
  }
});

import {DatabaseSync} from 'node:sqlite';
import {StorageCatalog} from '../server/storage-catalog.js';
import {migrateStorageLifecycle} from '../server/storage-lifecycle-schema.js';
import {StorageAccessMonitor,openStorageUsageGap,closeStorageUsageGap,recordStorageUsage} from '../server/storage-access-monitor.js';

test('replayed durable usage markers remain read-only under another real SQLite writer',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-marker-replay-')),file=path.join(root,'db.sqlite');
 const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1');migrateStorageLifecycle(db);
 const peer=new DatabaseSync(file);let now=Date.now();const catalog=new StorageCatalog(db,()=>now);
 const item=catalog.enroll({userId:'owner',scope:'test',sourceKey:'used',kind:'file',name:'used',locator:{path:'used'},trustedUsedAt:now-60*STORAGE_DAY});
 const usage={itemId:item.id,userId:'owner',at:now,evidence:'tool-read' as const,processIdentity:crypto.randomUUID()+':123:456',jobId:null};
 try {
  recordStorageUsage(catalog,usage);
  const before=db.prepare('SELECT last_used_at,usage_not_before FROM storage_items WHERE id=?').get(item.id);
  const lease=db.prepare('SELECT * FROM storage_leases WHERE item_id=?').get(item.id);
  const changes=db.prepare('SELECT total_changes() n').get()!.n;
  peer.exec('BEGIN IMMEDIATE');
  for(let i=0;i<100;i++)recordStorageUsage(catalog,usage);
  assert.equal(db.prepare('SELECT total_changes() n').get()!.n,changes);
  assert.deepEqual(db.prepare('SELECT last_used_at,usage_not_before FROM storage_items WHERE id=?').get(item.id),before);
  assert.deepEqual(db.prepare('SELECT * FROM storage_leases WHERE item_id=?').get(item.id),lease);
  now+=10*60_000;
  assert.throws(()=>recordStorageUsage(catalog,{...usage,at:now}),/locked/);
  assert.deepEqual(db.prepare('SELECT last_used_at,usage_not_before FROM storage_items WHERE id=?').get(item.id),before);
  peer.exec('COMMIT');recordStorageUsage(catalog,{...usage,at:now});
  assert.equal(catalog.item('owner',item.id).last_used_at,now);
  assert.equal(db.prepare('SELECT count(*) n FROM storage_leases WHERE item_id=?').get(item.id)!.n,1);
  assert.equal(db.prepare('SELECT expires_at FROM storage_leases WHERE item_id=?').get(item.id)!.expires_at,now+5*60_000);
 }finally{if(peer.isTransaction)peer.exec('ROLLBACK');peer.close();db.close();fs.rmSync(root,{recursive:true,force:true});}
});
import {STORAGE_DAY} from '../server/storage-lifecycle-policy.js';
import {reconcileStorageObjectLease,storageProcessIdentity} from '../server/storage-host.js';

test('observer retries real SQLite contention in order without losing readers or creating a false gap',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-monitor-busy-')),file=path.join(root,'db.sqlite'),helper=path.join(root,'helper.py');
 const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1');migrateStorageLifecycle(db);
 db.exec('CREATE TABLE users(id TEXT); CREATE TABLE jobs(id TEXT,conversation_id TEXT); CREATE TABLE conversations(id TEXT,user_id TEXT)');
 const user=crypto.randomUUID();db.prepare('INSERT INTO users VALUES(?)').run(user);
 const catalog=new StorageCatalog(db),item=catalog.enroll({userId:user,scope:'test',sourceKey:'file',kind:'file',name:'file',locator:{root:'native',path:'file'},trustedUsedAt:Date.now()-60*STORAGE_DAY});fs.writeFileSync(path.join(root,'file'),'fixture');
 const events=path.join(root,'events.json');fs.writeFileSync(helper,`import sys,json,os\nfor line in sys.stdin:\n c=json.loads(line)\n if os.path.exists(${JSON.stringify(events)}):\n  for e in json.load(open(${JSON.stringify(events)})): print(json.dumps(e),flush=True)\n print(json.dumps(dict(event='ready',watched=len(c['files']),items=[f['id'] for f in c['files']])),flush=True)\n`);
 const peer=new DatabaseSync(file);let failures=0;
 const monitor=new StorageAccessMonitor(catalog,{dataRoot:root,tenantRoot:root,hostRootCodexHome:root,hostUserId:user},path.join(root,'markers'),helper,()=>failures++);
 const until=async(check:()=>boolean)=>{const end=Date.now()+5000;while(!check()){if(Date.now()>end)throw Error('observer_test_timeout');await delay(20);}};
 try{
  monitor.start();await until(()=>Boolean(db.prepare("SELECT 1 FROM storage_scan_state WHERE name='access-monitor'").get()));
  const first=Date.now()-100,last=Date.now(),identities=[crypto.randomUUID()+':12:34',crypto.randomUUID()+':56:78'];
  const values=identities.map((processIdentity,n)=>({event:'used',itemId:item.id,userId:user,at:n?last:first,evidence:'tool-read',processIdentity,jobId:null}));
  fs.writeFileSync(events,JSON.stringify(values));
  const before=db.prepare("SELECT updated_at FROM storage_scan_state WHERE name='access-monitor'").get()!.updated_at;
  peer.exec('BEGIN IMMEDIATE');monitor.refresh();await delay(700);
  assert.equal(failures,0,'transient contention must not kill the helper');
  assert.equal(catalog.item(user,item.id).last_used_at,item.last_used_at);
  assert.equal(db.prepare("SELECT updated_at FROM storage_scan_state WHERE name='access-monitor'").get()!.updated_at,before,'ready cannot overtake queued usage');
  peer.exec('COMMIT');await until(()=>catalog.item(user,item.id).last_used_at===last);
  await until(()=>db.prepare('SELECT count(*) n FROM storage_leases WHERE item_id=?').get(item.id)!.n===2);
  assert.equal(failures,0);assert.equal(catalog.item(user,item.id).usage_not_before,0);
  assert.equal(db.prepare("SELECT 1 FROM storage_scan_state WHERE name='access-gap'").get(),undefined);
  assert.equal(Number(db.prepare('PRAGMA busy_timeout').get()!.timeout),1,'short attempts restore the original setting');
 }finally{if(peer.isTransaction)peer.exec('ROLLBACK');await monitor.stop();peer.close();db.close();fs.rmSync(root,{recursive:true,force:true});}
});

const observerStress = heavySample('storage','sqlite');
for(const heldMs of (observerStress ? [500,47_000] : [500]))test(`startup contention ${heldMs}ms keeps the real gap start and never announces ready before reconciliation`,{timeout:70_000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-monitor-start-busy-')),file=path.join(root,'db.sqlite'),helper=path.join(root,'helper.py');
 fs.writeFileSync(helper,"import sys,json\nfor line in sys.stdin:\n print(json.dumps(dict(event='ready',watched=0,items=[])),flush=True)\n");
 const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1');migrateStorageLifecycle(db);db.exec('CREATE TABLE jobs(id TEXT,conversation_id TEXT); CREATE TABLE conversations(id TEXT,user_id TEXT)');
 const catalog=new StorageCatalog(db),item=catalog.enroll({userId:'owner',scope:'test',sourceKey:'event',kind:'events',name:'event',locator:{root:'events',path:'event'},trustedUsedAt:Date.now()-60*STORAGE_DAY});
 db.prepare("INSERT INTO storage_scan_state VALUES('access-monitor',?,?)").run(JSON.stringify({ready:false,items:[item.id]}),Date.now());
 const peer=new DatabaseSync(file);let failures=0;const start=Date.now();
 const monitor=new StorageAccessMonitor(catalog,{dataRoot:root,tenantRoot:root,hostRootCodexHome:root,hostUserId:crypto.randomUUID()},path.join(root,'markers'),helper,()=>failures++);
 try{
  peer.exec('BEGIN IMMEDIATE');monitor.start();await delay(heldMs);assert.equal(failures,0);
  assert.equal(JSON.parse(String(db.prepare("SELECT value_json FROM storage_scan_state WHERE name='access-monitor'").get()!.value_json)).ready,false);
  peer.exec('COMMIT');const end=Date.now()+5000;
  while(!JSON.parse(String(db.prepare("SELECT value_json FROM storage_scan_state WHERE name='access-monitor'").get()!.value_json)).ready){if(Date.now()>end)throw Error('startup_retry_timeout');await delay(20);}
  const gap=JSON.parse(String(db.prepare("SELECT details_json FROM storage_audit WHERE item_id=? AND action='usage_observation_gap'").get(item.id)!.details_json));
  assert.ok(gap.from>=start&&gap.from<start+100,'gap begins at actual start, not after writer release');
  assert.ok(gap.to>start+400);assert.equal(catalog.item('owner',item.id).last_used_at,item.last_used_at);assert.equal(failures,0);
 }finally{if(peer.isTransaction)peer.exec('ROLLBACK');await monitor.stop();peer.close();db.close();fs.rmSync(root,{recursive:true,force:true});}
});

for(const heldMs of (observerStress ? [11_000,47_000] : [1_000]))test(`real observer retains kernel access events through a ${heldMs}ms writer`,{timeout:70_000},async t=>{
 const capability=/^CapEff:\s*([0-9a-f]+)/m.exec(fs.readFileSync('/proc/self/status','utf8'))?.[1];
 if(!capability || !(BigInt('0x'+capability)&(1n<<21n))){t.skip('Real observer contention requires host CAP_SYS_ADMIN');return;}
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-observer-live-busy-')),file=path.join(root,'db.sqlite'),source=path.join(root,'original');fs.writeFileSync(source,'isolated acceptance fixture');
 const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10000');migrateStorageLifecycle(db);
 db.exec('CREATE TABLE users(id TEXT); CREATE TABLE jobs(id TEXT,conversation_id TEXT); CREATE TABLE conversations(id TEXT,user_id TEXT)');
 const user=crypto.randomUUID(),cid=crypto.randomUUID(),job=crypto.randomUUID();db.prepare('INSERT INTO users VALUES(?)').run(user);db.prepare('INSERT INTO jobs VALUES(?,?)').run(job,cid);db.prepare('INSERT INTO conversations VALUES(?,?)').run(cid,user);
 const catalog=new StorageCatalog(db),item=catalog.enroll({userId:user,scope:'test',sourceKey:'original',kind:'file',name:'fixture',locator:{root:'native',path:'original'},trustedUsedAt:Date.now()-60*STORAGE_DAY});
 // The same bounded, isolated kernel test can verify the installed production
 // module after deployment, without locking or changing the production DB.
 const Monitor=process.env.PP_STORAGE_MONITOR_PROBE_MODULE?(await import(process.env.PP_STORAGE_MONITOR_PROBE_MODULE)).StorageAccessMonitor:StorageAccessMonitor;
 const peer=new DatabaseSync(file);let failures=0;
 const monitor=new Monitor(catalog,{dataRoot:root,tenantRoot:root,hostRootCodexHome:root,hostUserId:user},path.join(root,'markers'),process.env.PP_STORAGE_MONITOR_PROBE_HELPER??path.join(process.cwd(),'deploy/storage-access-monitor.py'),()=>failures++);
 const until=async(check:()=>boolean)=>{const end=Date.now()+5000;while(!check()){if(Date.now()>end)throw Error('real_observer_timeout');await delay(20);}};
 try{
  monitor.start();await until(()=>JSON.parse(String(db.prepare("SELECT value_json FROM storage_scan_state WHERE name='access-monitor'").get()?.value_json??'{}')).ready===true);
  const acquired=Date.now();peer.exec('BEGIN IMMEDIATE');
  for(let i=0;i<2;i++){
   const reader=spawn(process.execPath,['-e','require("node:fs").readFileSync(process.argv[1])',source],{env:{...process.env,CODEX_WEB_AUTOMATION_JOB_ID:job,PPAGENT_STORAGE_MAINTENANCE:'0'},stdio:'ignore'});
   const [code]=await once(reader,'exit');assert.equal(code,0);
  }
  await delay(Math.max(0,heldMs-(Date.now()-acquired)));
  assert.equal(failures,0,'the writer must not restart the observer');
  const marker=JSON.parse(fs.readFileSync(path.join(root,'markers',item.id+'.json'),'utf8'));
  assert.equal(catalog.item(user,item.id).last_used_at,item.last_used_at);
  peer.exec('COMMIT');await until(()=>db.prepare('SELECT count(*) n FROM storage_leases WHERE item_id=?').get(item.id)!.n===2);
  assert.equal(catalog.item(user,item.id).last_used_at,marker.at);assert.equal(catalog.item(user,item.id).usage_not_before,0);
  assert.equal(db.prepare("SELECT count(*) n FROM storage_audit WHERE action='usage_observation_gap'").get()!.n,0);
  assert.equal(failures,0);console.info(JSON.stringify({event:'observer_real_writer_acceptance',writerHeldMs:Date.now()-acquired,readersPreserved:2,falseGaps:0,failures}));
 }finally{if(peer.isTransaction)peer.exec('ROLLBACK');await monitor.stop();peer.close();db.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('fanotify notification backpressure cannot hold a real SQLite writer behind a file permission request',{timeout:20_000},async t=>{
 const capability=/^CapEff:\s*([0-9a-f]+)/m.exec(fs.readFileSync('/proc/self/status','utf8'))?.[1];
 if(!capability || !(BigInt('0x'+capability)&(1n<<21n))){t.skip('Real fanotify contention requires host CAP_SYS_ADMIN');return;}
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-pipe-lock-')),database=path.join(root,'db.sqlite');
 const db=new DatabaseSync(database);db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=50; CREATE TABLE probe(n INTEGER)');
 const files=Array.from({length:4096},(_,i)=>{const file=path.join(root,'watch-'+i);fs.writeFileSync(file,'x');return {id:crypto.randomUUID(),userId:crypto.randomUUID(),path:file};});
 const helper=spawn('python3',['-u','-c',"import socket,sys,runpy;s=socket.socket(fileno=1);s.setsockopt(socket.SOL_SOCKET,socket.SO_SNDBUF,4096);s.detach();sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')",path.join(process.cwd(),'deploy/storage-access-monitor.py'),path.join(root,'markers')],{stdio:['pipe','pipe','pipe']});
 let writer:ReturnType<typeof spawn>|undefined;
 // Deliberately never consume helper.stdout: the parent's DB callback is
 // blocked. The ready notification is larger than the actual pipe capacity.
 let helperError='';helper.stderr.on('data',data=>{helperError=(helperError+String(data)).slice(-2000);});
 // Large configuration writes are asynchronous. Observe pipe failures instead
 // of letting teardown emit an unhandled EPIPE after a failed readiness probe.
 helper.stdin.on('error',()=>undefined);
 try{
  await new Promise<void>((resolve,reject)=>helper.stdin.write(JSON.stringify({files,jobs:{}})+'\n',error=>error?reject(error):resolve()));
  const deadline=Date.now()+8000;let marked=false;
  while(Date.now()<deadline){
   assert.equal(helper.exitCode,null,'monitor exited: '+helperError);
   for(const fd of fs.readdirSync(`/proc/${helper.pid}/fdinfo`)){
    let info:string;
    try{info=fs.readFileSync(`/proc/${helper.pid}/fdinfo/${fd}`,'utf8');}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
    if((info.match(/fanotify ino:/g)??[]).length===files.length)marked=true;
   }
   if(marked)break;await delay(20);
  }
  assert.ok(marked,'all real inode marks installed');
  writer=spawn(process.execPath,['--input-type=module','-e',`
    import fs from 'node:fs';import {DatabaseSync} from 'node:sqlite';
    const db=new DatabaseSync(process.argv[1]);db.exec('BEGIN IMMEDIATE');process.stdout.write('locked\\n');
    fs.readFileSync(process.argv[2]);db.exec('INSERT INTO probe VALUES(1); COMMIT');db.close();
  `,database,files[0].path],{stdio:['ignore','pipe','ignore']});
  const exited=new Promise<boolean>(resolve=>writer!.once('exit',code=>resolve(code===0)));
  await once(writer.stdout!,'data');
  const finished=await Promise.race([exited,delay(3000).then(()=>false)]);
  let writerBlocked=false;try{db.prepare('INSERT INTO probe VALUES(0)').run();}catch(error){writerBlocked=(error as {errcode?:number}).errcode===5;}
  console.info(JSON.stringify({event:'fanotify_backpressure_probe',writerFinished:finished,sqliteWriterBlocked:writerBlocked}));
  assert.equal(finished,true,'reader holding SQLite must finish even while the observer pipe is full');
  db.prepare('INSERT INTO probe VALUES(2)').run();assert.equal(db.prepare('SELECT count(*) n FROM probe').get()!.n,3);
 }finally{
  const stopped=new Promise<void>(resolve=>{if(helper.exitCode!==null||helper.signalCode!==null)resolve();else{helper.once('exit',()=>resolve());helper.kill('SIGTERM');}});await stopped;
  if(writer&&writer.exitCode===null&&writer.signalCode===null)await new Promise<void>(resolve=>{writer!.once('exit',()=>resolve());writer!.kill('SIGTERM');});
  db.close();fs.rmSync(root,{recursive:true,force:true});
 }
});

test('large observation gaps commit bounded pages and never change last-used timestamps',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-gap-pages-')),file=path.join(root,'db.sqlite');
 const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL');migrateStorageLifecycle(db);
 const peer=new DatabaseSync(file);peer.exec('PRAGMA busy_timeout=1');
 const catalog=new StorageCatalog(db),ids:string[]=[];
 try{
  for(let i=0;i<600;i++)ids.push(catalog.enroll({userId:'owner',scope:'test',sourceKey:String(i),kind:'file',name:'test',locator:{path:String(i)},trustedUsedAt:Date.now()-60*STORAGE_DAY}).id);
  const before=db.prepare('SELECT id,last_used_at FROM storage_items ORDER BY id').all();openStorageUsageGap(catalog,ids);
  const original=db.exec.bind(db);let previous=0,commits=0;
  db.exec=(sql:string)=>{original(sql);if(sql==='COMMIT'){
    const count=Number(peer.prepare('SELECT count(*) n FROM storage_items WHERE usage_not_before>0').get()!.n);
    assert.ok(count-previous<=128);previous=count;commits++;
    peer.prepare("INSERT OR REPLACE INTO storage_scan_state VALUES('peer','{}',1)").run();
  }};
  closeStorageUsageGap(catalog);assert.equal(previous,600);assert.ok(commits>=5);
  assert.deepEqual(db.prepare('SELECT id,last_used_at FROM storage_items ORDER BY id').all(),before);
  assert.equal(db.prepare("SELECT 1 FROM storage_scan_state WHERE name='access-gap'").get(),undefined);
 }finally{peer.close();db.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('a successful observer restart resolves its stopped-process issue after the helper becomes ready',async()=>{
 const db=new DatabaseSync(':memory:');migrateStorageLifecycle(db);db.exec('CREATE TABLE jobs(id TEXT,conversation_id TEXT); CREATE TABLE conversations(id TEXT,user_id TEXT)');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-monitor-restart-')),helper=path.join(root,'helper.py');
 fs.writeFileSync(helper,"import sys,json\nfor line in sys.stdin:\n json.loads(line)\n print(json.dumps(dict(event='ready',watched=0,items=[])),flush=True)\n");
 const catalog=new StorageCatalog(db),roots={dataRoot:root,tenantRoot:root,hostRootCodexHome:root,hostUserId:crypto.randomUUID()};
 let monitor:StorageAccessMonitor|undefined;
 try{
  for(let i=0;i<2;i++){
   monitor=new StorageAccessMonitor(catalog,roots,path.join(root,'markers'),helper);monitor.start();
   const until=Date.now()+5000;
   while(!JSON.parse(String(db.prepare("SELECT value_json FROM storage_scan_state WHERE name='access-monitor'").get()?.value_json??'{}')).ready){
    if(Date.now()>until)throw new Error('observer_ready_timeout');await new Promise(r=>setTimeout(r,10));
   }
   assert.equal(db.prepare("SELECT 1 FROM storage_issues WHERE scope='access-monitor' AND source_key='process' AND resolved_at IS NULL").get(),undefined);
   await monitor.stop();monitor=undefined;
   assert.ok(db.prepare("SELECT 1 FROM storage_issues WHERE scope='access-monitor' AND source_key='process' AND resolved_at IS NULL").get());
  }
 }finally{await monitor?.stop();db.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('monitor gaps defer only the affected objects once, preserve true use dates, and reconcile expired live-shell leases',()=>{
 const db=new DatabaseSync(':memory:');migrateStorageLifecycle(db);db.exec('CREATE TABLE jobs(id TEXT,status TEXT)');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-lease-')),file=path.join(root,'file');fs.writeFileSync(file,'sample');
 try{
  let now=Date.now();const c=new StorageCatalog(db,()=>now);
  const item=c.enroll({userId:'owner',scope:'test',sourceKey:'x',kind:'file',locator:{root:'test',path:'file'},name:'file',trustedUsedAt:now-100*STORAGE_DAY});
  const other=c.enroll({userId:'owner',scope:'test',sourceKey:'y',kind:'file',locator:{root:'test',path:'other'},name:'other',trustedUsedAt:now-100*STORAGE_DAY});
  openStorageUsageGap(c,[item.id]);now+=5000;closeStorageUsageGap(c);
  assert.equal(c.item('owner',item.id).last_used_at,item.last_used_at);assert.equal(c.due(c.item('owner',item.id)),false);assert.equal(c.due(other),true);
  const until=c.item('owner',item.id).usage_not_before;now+=STORAGE_DAY;closeStorageUsageGap(c);assert.equal(c.item('owner',item.id).usage_not_before,until);
  now+=15*STORAGE_DAY;assert.equal(c.due(c.item('owner',item.id)),true);
  const identity=storageProcessIdentity(),lease=c.acquireLease('owner',item.id,{processIdentity:identity,purpose:'read',ttlMs:1000});now+=2000;
  const fd=fs.openSync(file,'r');assert.equal(reconcileStorageObjectLease(lease,db,file,now),'live');fs.closeSync(fd);
  assert.equal(reconcileStorageObjectLease(lease,db,file,now),'dead');c.releaseLease('owner',lease.id);
  now+=1000;recordStorageUsage(c,{itemId:item.id,userId:'owner',at:now,evidence:'tool-read',processIdentity:identity,jobId:null});
  assert.equal(db.prepare('SELECT count(*) n FROM storage_leases WHERE released_at IS NULL').get()!.n,1);
 }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('refresh resumes the contended item without replaying already scanned roots',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-refresh-cursor-')),file=path.join(root,'db.sqlite'),helper=path.join(root,'helper.py');
 fs.writeFileSync(helper,"import sys,json\nfor line in sys.stdin:\n print(json.dumps(dict(event='ready',watched=0,items=[])),flush=True)\n");
 const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=1');migrateStorageLifecycle(db);
 db.exec('CREATE TABLE jobs(id TEXT,conversation_id TEXT); CREATE TABLE conversations(id TEXT,user_id TEXT)');
 const catalog=new StorageCatalog(db),peer=new DatabaseSync(file),ids:string[]=[];
 for(let i=0;i<160;i++)ids.push(catalog.enroll({userId:'owner',scope:'fixture',sourceKey:String(i),kind:'file',name:'fixture',locator:{root:'conversation:'+crypto.randomUUID(),path:'absent'},trustedUsedAt:Date.now()}).id);
 const issue=catalog.issue.bind(catalog),seen=new Map<string,number>();let injected=false,failures=0,unlock:ReturnType<typeof setTimeout>|undefined;
 catalog.issue=(scope,key,user,reason)=>{
  seen.set(key,(seen.get(key)??0)+1);
  if(key===ids[150]&&!injected){injected=true;peer.exec('BEGIN IMMEDIATE');unlock=setTimeout(()=>peer.exec('COMMIT'),350);}
  issue(scope,key,user,reason);
 };
 const monitor=new StorageAccessMonitor(catalog,{dataRoot:root,tenantRoot:root,hostRootCodexHome:root,hostUserId:crypto.randomUUID()},path.join(root,'markers'),helper,()=>failures++);
 try{
  monitor.start();const end=Date.now()+10000;
  while(!JSON.parse(String(db.prepare("SELECT value_json FROM storage_scan_state WHERE name='access-monitor'").get()?.value_json??'{}')).ready){if(Date.now()>end)throw Error('refresh_cursor_timeout');await delay(20);}
  assert.ok(injected);assert.ok((seen.get(ids[150])??0)>1);
  for(const id of ids.filter((_,i)=>i!==150))assert.equal(seen.get(id),1,'completed item must not be replayed');
  assert.equal(failures,0);assert.equal(db.prepare("SELECT count(*) n FROM storage_issues WHERE scope='access-monitor' AND resolved_at IS NULL").get()!.n,160);
 }finally{if(unlock)clearTimeout(unlock);if(peer.isTransaction)peer.exec('ROLLBACK');await monitor.stop();peer.close();db.close();fs.rmSync(root,{recursive:true,force:true});}
});
