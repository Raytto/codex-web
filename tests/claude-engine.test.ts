import {contextUsageForModel} from '../src/agent-model-options.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {AppDatabase,LEGACY_USER_ID} from '../server/db.js';
import {bindEngineSession,recordEngineNativeId} from '../server/agent-engine-sessions.js';
import {engineForModel} from '../server/agent-engine.js';
import {mergeEngineOptions,repairAgentSelection,resolveAgentSelection,type AgentOptions} from '../server/model-options.js';
import {liveSteeringUnavailableReason} from '../src/agent-steering-capability.js';

test('Claude namespace cannot become Codex or Antigravity when login disappears',()=>{
 assert.equal(engineForModel('claude:sonnet'),'claude');assert.equal(engineForModel('antigravity:claude-opus'),'antigravity');
 const codex:AgentOptions={models:[{id:'codex-test',label:'Codex',description:'',reasoningEfforts:['high']}],reasoningEfforts:[{id:'high',label:'high'}],defaults:{model:'codex-test',reasoningEffort:'high'}};
 assert.deepEqual(repairAgentSelection(codex,'claude:sonnet','medium'),{model:'claude:sonnet',reasoningEffort:'medium'});
 assert.throws(()=>resolveAgentSelection(codex,'claude:sonnet','medium'));
 const claude:AgentOptions={...codex,models:[{id:'claude:sonnet',engineId:'claude',label:'Claude',description:'',reasoningEfforts:['medium']}]};
 assert.deepEqual(mergeEngineOptions(codex,null,claude).models.map(m=>m.id),['codex-test','claude:sonnet']);
 assert.deepEqual(mergeEngineOptions(codex,claude).models.map(m=>m.id),['codex-test']);
 assert.equal(liveSteeringUnavailableReason({agent_model:'claude:sonnet'}),null);
 assert.match(liveSteeringUnavailableReason({agent_model:'claude:sonnet',reasoning_effort:'high'},{agent_model:'claude:sonnet',reasoning_effort:'low'})!,/队列/);
});

test('real schema supports three engines, native resume, account rebinding and unchanged legacy Codex identity',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-session-'));const db=new AppDatabase(root,undefined,false);t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
 const c=db.createConversation(randomUUID(),'engine fixture',undefined,LEGACY_USER_ID);const old=randomUUID();db.updateConversation(c.id,{codexThreadId:old});
 const run=(engine:'codex'|'antigravity'|'claude',accountId=engine)=>{const jobId=randomUUID();db.createJob(jobId,c.id,undefined,{model:engine==='codex'?'codex-test':engine+':sonnet',reasoningEffort:'high'});const bound=bindEngineSession(db.sqlite,{conversationId:c.id,jobId,engine,executorId:'host:test',accountId,legacyCodexThreadId:old});db.updateJob(jobId,'completed');return bound;};
 assert.equal(run('codex').session.native_id,old);assert.equal(run('antigravity').handoff,true);
 const first=run('claude');const native=randomUUID();recordEngineNativeId(db.sqlite,first.session.id,native);assert.equal(run('claude').session.native_id,native);
 assert.equal(db.getConversation(c.id)!.codex_thread_id,old);assert.equal(run('claude','claude-other' as 'claude').session.native_id,null);assert.equal(run('codex').handoff,true);
 assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('engine constraint migration preserves all previously persisted account/session bindings and is repeatable',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-migrate-'));let db=new AppDatabase(root,undefined,false);
 try{
  const c=db.createConversation(randomUUID(),'migration fixture',undefined,LEGACY_USER_ID);const jobId=randomUUID();db.createJob(jobId,c.id,undefined,{model:'antigravity:test',reasoningEffort:'high'});
  const bound=bindEngineSession(db.sqlite,{conversationId:c.id,jobId,engine:'antigravity',executorId:'remote:test',accountId:'existing-owner',legacyCodexThreadId:null});recordEngineNativeId(db.sqlite,bound.session.id,'old-native');
  const sessions=db.sqlite.prepare('SELECT * FROM agent_engine_sessions').all(),bindings=db.sqlite.prepare('SELECT * FROM agent_job_sessions').all();
  db.sqlite.prepare('DELETE FROM schema_migrations WHERE version=2026111901').run();db.close();db=new AppDatabase(root,undefined,false);
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM agent_engine_sessions').all(),sessions);assert.deepEqual(db.sqlite.prepare('SELECT * FROM agent_job_sessions').all(),bindings);assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
  db.close();db=new AppDatabase(root,undefined,false);assert.deepEqual(db.sqlite.prepare('SELECT * FROM agent_engine_sessions').all(),sessions);
 }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('context and quota identities never reuse another engine segment',()=>{
 const claude={engineId:'claude',inputTokens:17};
 assert.equal(contextUsageForModel('claude:sonnet',claude),claude);
 assert.equal(contextUsageForModel('antigravity:sonnet',claude),null);
 assert.equal(contextUsageForModel('gpt-test',claude),null);
 assert.equal(contextUsageForModel('claude:sonnet',{inputTokens:99}),null);
});
