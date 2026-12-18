import { heavySample } from './verification-samples.js';
import { withSqliteWriter } from './with-sqlite-writer.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { AppDatabase, LEGACY_USER_ID } from '../server/db.js';
import { SqliteJobEventQueue } from '../server/sqlite-job-events.js';
import { JobEventSpool, applySpoolEntry } from '../server/job-event-spool.js';
import { recoverJobCallbacks } from '../server/job-callback-recovery.js';
import { bindEngineSession } from '../server/agent-engine-sessions.js';

function fixture(t: { after(fn: () => void): void }) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'progress-journal-')), db=new AppDatabase(root,undefined,false);
 const c=db.createConversation(crypto.randomUUID(),'fixture'),j=db.createJob(crypto.randomUUID(),c.id);
 const binding=bindEngineSession(db.sqlite,{conversationId:c.id,jobId:j.id,engine:'codex',executorId:'tenant-local',accountId:'codex-default',legacyCodexThreadId:null});
 const directory=path.join(root,'job-event-spool'), identity={directory,jobId:j.id,userId:LEGACY_USER_ID};
 const event=(n:number)=>({kind:'progress',data:{kind:'update',detail:`step ${n}`},sessionId:binding.session.id,engine:'codex',executorId:'tenant-local'});
 t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
 return {root,db,c,j,identity,event};
}

const longWriter = heavySample('queue', 'sqlite');
test(longWriter
 ? 'a real external write lock exceeds 30 seconds: durable progress drains once and the event loop stays live'
 : 'a real external write lock: durable progress drains once and the event loop stays live',
 {timeout:50_000},async t=>{
 const {root,db,j,identity,event}=fixture(t); const queue=new SqliteJobEventQueue(db.sqlite,{journal:identity}); t.after(()=>queue.close());
 let wait!:Promise<string>;
 await withSqliteWriter(path.join(root,'codex-web.sqlite'), longWriter ? 32_000 : 600, async()=>{
  let ticks=0;const timer=setInterval(()=>ticks++,50);t.after(()=>clearInterval(timer));
  queue.enqueue(()=>db.appendEvent(j.id,'progress',event(1).data),event(1));
  queue.enqueue(()=>db.appendEvent(j.id,'progress',event(2).data),event(2));
  wait=queue.waitFor(Promise.resolve('one execution'));
  await delay(longWriter ? 30_500 : 550);
  assert.ok(ticks > (longWriter ? 400 : 7), `event loop made only ${ticks} ticks while locked`);
  assert.equal(db.listEvents(j.id).length,0);
  assert.equal(fs.readdirSync(identity.directory).filter(x=>x.endsWith('.sqlite')).length,1);
 });
 assert.equal(await wait,'one execution');
 assert.deepEqual(db.listEvents(j.id).map(e=>JSON.parse(e.payload).detail),['step 1','step 2']);
 assert.equal(fs.readdirSync(identity.directory).length,0);
});

test('commit before journal acknowledgement replays no duplicate, then cancellation/restart preserves remaining progress',async t=>{
 const {root,db,j,identity,event}=fixture(t),spool=JobEventSpool.create(identity);
 const seq=spool.append(event(1),Date.now());spool.append(event(2),Date.now());
 applySpoolEntry(db.sqlite,spool,seq,()=>db.appendEvent(j.id,'progress',event(1).data));spool.close();
 assert.equal(recoverJobCallbacks(db,root).retained,0);
 assert.deepEqual(db.listEvents(j.id).map(e=>JSON.parse(e.payload).detail),['step 1','step 2']);
 assert.equal(recoverJobCallbacks(db,root).recovered,0);
 assert.equal(db.getJob(j.id)?.status,'queued','persistence replay cannot dispatch a job');
});

test('exhausted durable deadline retains original inputs, no partial callback or receipt survives rollback',async t=>{
 const {root,db,j,identity,event}=fixture(t),peer=new DatabaseSync(path.join(root,'codex-web.sqlite'));
 const queue=new SqliteJobEventQueue(db.sqlite,{journal:identity,durableTimeoutMs:60,retryMs:10});
 peer.exec('BEGIN IMMEDIATE');queue.enqueue(()=>db.appendEvent(j.id,'progress',event(1).data),event(1));
 await assert.rejects(queue.drain(),/数据库持续繁忙/);queue.close();peer.exec('ROLLBACK');peer.close();
 assert.equal(recoverJobCallbacks(db,root).recovered,1);assert.equal(db.listEvents(j.id).length,1);
 const spool=JobEventSpool.create(identity),seq=spool.append(event(2),Date.now());
 assert.throws(()=>applySpoolEntry(db.sqlite,spool,seq,()=>{db.appendEvent(j.id,'progress',event(2).data);throw new Error('after insert');}),/after insert/);
 assert.equal(db.listEvents(j.id).length,1);spool.close();assert.equal(recoverJobCallbacks(db,root).recovered,1);assert.equal(db.listEvents(j.id).length,2);
});

test('overflow fails closed, retained progress is isolated from another owner and startup never executes a turn',async t=>{
 const {root,db,j,identity,event}=fixture(t),peer=new DatabaseSync(path.join(root,'codex-web.sqlite'));
 const queue=new SqliteJobEventQueue(db.sqlite,{journal:identity,maxEntries:1});
 peer.exec('BEGIN IMMEDIATE');queue.enqueue(()=>db.appendEvent(j.id,'progress',event(1).data),event(1));queue.enqueue(()=>{},event(2));
 await assert.rejects(queue.drain(),/积压/);queue.close();peer.exec('ROLLBACK');peer.close();
 const file=fs.readdirSync(identity.directory).find(n=>n.endsWith('.sqlite'))!;
 assert.equal(fs.statSync(path.join(identity.directory,file)).mode & 0o077,0);
 const journal=new DatabaseSync(path.join(identity.directory,file));journal.prepare('UPDATE identity SET user_id=?').run(crypto.randomUUID());journal.close();
 assert.equal(recoverJobCallbacks(db,root).recovered,0);assert.equal(db.listEvents(j.id).length,0);assert.equal(db.getJob(j.id)?.status,'queued');
});

test('process restart recovers persisted thread and progress before startup interruption, with no model replay',async t=>{
 const {root,db,c,j,identity,event}=fixture(t);db.updateJob(j.id,'running');
 const spool=JobEventSpool.create(identity),base=event(1),thread=crypto.randomUUID();
 spool.append({...base,kind:'thread',data:thread},Date.now());spool.append(base,Date.now());spool.close();
 const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',`import {AppDatabase} from './server/db.ts';const d=new AppDatabase(process.argv[1]);d.close();`,root],{stdio:['ignore','pipe','pipe']});
 let err='';child.stderr.on('data',x=>err+=x);const [code]=await once(child,'exit');assert.equal(code,0,err);
 assert.equal(db.getJob(j.id)?.status,'interrupted');
 assert.equal(db.sqlite.prepare('SELECT native_id FROM agent_engine_sessions WHERE id=?').get(base.sessionId)!.native_id,thread);
 assert.equal(db.listEvents(j.id).filter(x=>x.event_type==='progress').length,1);
 assert.ok(db.getJobRecoveryCheckpoint(j.id));assert.equal(fs.readdirSync(identity.directory).length,0);
});

test('terminal recovery retains accepted-input evidence without resurrecting attempt state or a turn',t=>{
 const {root,db,c,j,identity,event}=fixture(t),base=event(1),thread=crypto.randomUUID();
 db.finishJob(j.id,c.id,'failed','fixture interrupted');
 const spool=JobEventSpool.create(identity);
 spool.append({...base,kind:'thread',data:thread},Date.now());
 spool.append({...base,data:{kind:'input_accepted',threadId:thread,turnId:'original-turn'}},Date.now());spool.close();
 assert.equal(recoverJobCallbacks(db,root).retained,0);
 assert.equal(db.getJobRecoveryCheckpoint(j.id)?.inputAccepted,true);
 assert.equal(db.getJobAttemptState(j.id),undefined);assert.equal(db.getJob(j.id)?.status,'failed');
});

// Cleanup can be retried after an unlink/fsync failure without masking the job.
test('journal close is idempotent after cleanup',t=>{
 const {identity}=fixture(t),spool=JobEventSpool.create(identity);spool.remove();assert.doesNotThrow(()=>spool.close());
});
