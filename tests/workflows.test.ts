import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import test from 'node:test';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { AppDatabase } from '../server/db.js';
import { WorkflowStore, workflowCapacity } from '../server/workflow-store.js';
import { verifyWorkflowEvidence } from '../server/workflow-evidence.js';
import { createApp } from '../server/app.js';
import { createJobAutomationToken } from '../server/wake-automation.js';
const id=()=>crypto.randomUUID();
const selection={model:'gpt-6.1-sol',reasoningEffort:'high'} as const;
const evidence={kind:'artifact',summary:'verified result',functionalVerified:true,cleanupVerified:true,backgroundWorkFinished:true,checks:[{name:'real behavior',passed:true}]};

test('recovery diagnoses the actual blocker and CAS cannot settle an execution observed before a state change',t=>{
 const {db,job}=fixture(t),a=job(),b=job();db.updateJob(a.j.id,'running');
 const w=db.workflows.forConversation(a.c.id)!;
 assert.equal(db.workflows.recoveryStatus(w.id).phase,'executing');
 db.finishJob(a.j.id,a.c.id,'interrupted');db.workflows.executionUncertain(a.j.id,'lost transport');
 const status=db.workflows.recoveryStatus(w.id);
 assert.equal(status.phase,'exit_unverified');assert.equal(status.automaticReplay,false);
 assert.equal(db.workflows.admissionBlock(a.c.id)?.code,'workflow_exit_unverified');
 assert.equal(db.workflows.recoveryStatus(db.workflows.forConversation(b.c.id)!.id).phase,'waiting_capacity');
 assert.throws(()=>db.workflows.recover(w.id,'operator verified',{revision:status.revision-1,runIds:[a.j.id]}),/过期/);
 assert.throws(()=>db.workflows.recover(w.id,'operator verified',{revision:status.revision,runIds:[]}),/过期/);
 assert.equal(db.sqlite.prepare('SELECT settled FROM workflow_runs WHERE job_id=?').get(a.j.id)!.settled,0);
 db.workflows.recover(w.id,'local processes, remote worker and deployment verified stopped',{revision:status.revision,runIds:[a.j.id]});
 assert.equal(db.getJob(a.j.id)!.status,'interrupted');assert.equal(db.getJob(b.j.id)!.status,'queued');
 assert.equal(db.workflows.get(w.id)!.state,'blocked');assert.equal(db.workflows.recoveryStatus(w.id).phase,'ready_to_resume');
 assert.throws(()=>db.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);
});
function fixture(t:test.TestContext, capacity=1){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-'));
 const db=new AppDatabase(root);db.workflows.configure(capacity);
 t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
 function job(conversationId?:string){const c=conversationId?db.getConversation(conversationId)!:db.createConversation(id(),'modify');const j=db.createJob(id(),c.id,undefined,selection);return {c,j};}
 return {db,root,job};
}
function finish(db:AppDatabase,jobId:string){
 const w=db.workflows.assertJob(jobId);db.workflows.requestClose(jobId,w.revision,evidence);
 const j=db.getJob(jobId)!;db.finishJob(jobId,j.conversation_id,'completed');db.workflows.settled(jobId);
}
test('capacity accepts only explicit unlimited or positive integers',()=>{assert.equal(workflowCapacity(undefined),-1);assert.equal(workflowCapacity(''),-1);assert.equal(workflowCapacity(-1),-1);assert.equal(workflowCapacity('1'),1);for(const x of [0,-2,1.5,'bad',10001])assert.throws(()=>workflowCapacity(x));});
test('legacy stop controls release only empty never-started requests, external queue owners remain',t=>{
 const {db,job}=fixture(t);const a=job(),b=job();const external=db.workflows.external('external-wait',a.c.user_id,'external');
 db.cancelQueuedJob(a.j.id);db.workflows.reconcileUnstarted();
 assert.equal(db.workflows.forConversation(a.c.id)?.state,'aborted');assert.equal(db.workflows.get(external.id)?.state,'queued');
 db.updateJob(b.j.id,'running');db.finishJob(b.j.id,b.c.id,'cancelled');db.workflows.settled(b.j.id);db.workflows.reconcileUnstarted();
 assert.equal(db.workflows.forConversation(b.c.id)?.state,'blocked');
});
test('explicit resumption priority orders queued work without preempting the occupied slot',t=>{
 const {db,job}=fixture(t);const a=job(),b=job(),c=job();db.updateJob(a.j.id,'running');
 db.workflows.prioritize(db.workflows.forConversation(c.c.id)!.id,10,'用户要求先恢复已进入验收的任务');
 assert.throws(()=>db.workflows.prioritize(db.workflows.forConversation(a.c.id)!.id,20,'wrong'),/仅可/);
 assert.throws(()=>db.updateJob(c.j.id,'running'),/WORKFLOW_LIMIT/);finish(db,a.j.id);
 assert.throws(()=>db.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);db.updateJob(c.j.id,'running');finish(db,c.j.id);db.updateJob(b.j.id,'running');
});
test('a completed Job does not release whole-workflow capacity; same owner can resume',t=>{
 const {db,job}=fixture(t);const a=job(),b=job();db.updateJob(a.j.id,'running');db.finishJob(a.j.id,a.c.id,'completed');db.workflows.settled(a.j.id);
 assert.equal(db.workflows.forConversation(a.c.id)?.state,'blocked');assert.throws(()=>db.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);
 const next=job(a.c.id);db.updateJob(next.j.id,'running');finish(db,next.j.id);db.updateJob(b.j.id,'running');assert.equal(db.getJob(b.j.id)?.status,'running');
});
test('closing is retained until execution settles, duplicate settlement does not reopen',t=>{
 const {db,job}=fixture(t);const a=job(),b=job();db.updateJob(a.j.id,'running');const w=db.workflows.assertJob(a.j.id);db.workflows.requestClose(a.j.id,w.revision,evidence);
 db.finishJob(a.j.id,a.c.id,'completed');assert.throws(()=>db.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);
 db.workflows.settled(a.j.id);db.workflows.settled(a.j.id);assert.equal(db.workflows.get(w.id)?.state,'completed');db.updateJob(b.j.id,'running');
});
test('durable new-conversation wake belongs to original owner, not a second FIFO task',t=>{
 const {db,job}=fixture(t);const a=job(),b=job();db.updateJob(a.j.id,'running');
 const plan=db.createWakePlan({id:id(),conversationId:a.c.id,createdByJobId:a.j.id,mode:'time',label:'verify',deadlineAt:new Date(Date.now()+10000).toISOString(),successPrompt:'verify',failurePrompt:'verify',timeoutPrompt:'verify',selection,newConversation:true});
 assert.equal(db.workflows.forConversation(plan.conversation_id)?.id,db.workflows.forConversation(a.c.id)?.id);
 db.finishJob(a.j.id,a.c.id,'completed');db.workflows.settled(a.j.id);assert.throws(()=>db.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);
 const triggered=db.recordWakeEvent(plan.id,'event1','deadline',null,id());assert.equal(triggered.status,'triggered');
 const next=db.materializePendingPrompt(triggered.pendingPrompt!.id,id(),id())!;db.updateJob(next.id,'running');finish(db,next.id);db.updateJob(b.j.id,'running');
 assert.equal(db.recordWakeEvent(plan.id,'event1','deadline',null,id()).status,'duplicate');
});
for (const capacity of [1,-1]) test(`accepted inputs block closing and follow the same owner across restart (capacity ${capacity})`,t=>{
 const {db,root,job}=fixture(t,capacity);const a=job();db.updateJob(a.j.id,'running');const old=db.workflows.assertJob(a.j.id);
 const p=db.createPendingPrompt(id(),a.c.id,'first supplement',selection);
 assert.throws(()=>db.workflows.requestClose(a.j.id,old.revision,evidence),/状态已变化/);
 assert.throws(()=>finish(db,a.j.id),/待发/);
 const late=db.createPendingPrompt(id(),a.c.id,'second supplement',selection);
 assert.equal(db.workflows.forEntity('pending',p.id)?.id,old.id);
 assert.equal(db.workflows.forEntity('pending',late.id)?.id,old.id);
 db.finishJob(a.j.id,a.c.id,'completed');db.workflows.settled(a.j.id);db.workflows.settled(a.j.id);
 assert.equal(db.workflows.get(old.id)!.state,'active');
 const reopened=new AppDatabase(root,undefined,false);
 try {
   assert.deepEqual(reopened.listPendingPrompts(a.c.id).map(x=>x.content),['first supplement','second supplement']);
   const first=reopened.materializePendingPrompt(p.id,id(),id())!;
   reopened.updateJob(first.id,'running');assert.equal(reopened.workflows.assertJob(first.id).id,old.id);
   assert.throws(()=>finish(reopened,first.id),/待发/);
   reopened.finishJob(first.id,a.c.id,'completed');reopened.workflows.settled(first.id);
   const second=reopened.materializePendingPrompt(late.id,id(),id())!;
   reopened.updateJob(second.id,'running');assert.equal(reopened.workflows.assertJob(second.id).id,old.id);
   finish(reopened,second.id);
 }finally{reopened.close();}
 assert.equal(db.workflows.get(old.id)?.state,'completed');
 assert.equal(db.workflows.forConversation(a.c.id)?.id,old.id);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM workflows').get()?.n,1);
});
test('guidance actually delivered to the current execution invalidates completion',t=>{
 const {db,job}=fixture(t);const a=job();db.updateJob(a.j.id,'running');
 db.workflows.requestClose(a.j.id,db.workflows.assertJob(a.j.id).revision,evidence);
 const p=db.createPendingPrompt(id(),a.c.id,'current correction',selection);
 assert.ok(db.materializeSteeredPrompt(p.id,id()));
 assert.equal(db.workflows.assertJob(a.j.id).state,'active');
 assert.equal(db.workflows.assertJob(a.j.id).evidence,null);
 finish(db,a.j.id);
});
test('conversation ownership reopens at the FIFO tail while preserving proof, release history and epoch fencing',t=>{
 const {db,job}=fixture(t),a=job(),b=job();db.updateJob(a.j.id,'running');
 const receipt={instance:'fixture-app',requestId:123,sha:'a'.repeat(40)};
 db.workflows.trackRelease(a.j.id,receipt.instance,receipt.requestId,receipt.sha);
 const w=db.workflows.assertJob(a.j.id);
 const proof={...evidence,kind:'deployment',releases:[receipt]};
 db.workflows.requestClose(a.j.id,w.revision,proof);
 db.finishJob(a.j.id,a.c.id,'completed');
 assert.equal(db.workflows.canContinueAfter(a.c.id,a.j.id),false);
 db.workflows.settled(a.j.id);
 assert.equal(db.workflows.recoveryStatus(w.id).capacityRetained,false);
 assert.equal(db.workflows.canContinueAfter(a.c.id,a.j.id),true);
 assert.equal(db.workflows.canContinueAfter(b.c.id,a.j.id),false);
 const next=job(a.c.id);
 const waiting=db.workflows.forEntity('job',next.j.id)!;
 assert.equal(waiting.id,w.id);assert.equal(waiting.state,'queued');
 assert.equal(waiting.evidence,null);assert.equal(waiting.epoch,w.epoch);
 assert.equal(db.workflows.ownsJob(a.c.id,a.j.id),true);
 assert.equal(db.workflows.ownsJob(a.c.id,next.j.id),true);
 assert.equal(db.workflows.canContinueAfter(a.c.id,next.j.id),false);
 assert.throws(()=>db.updateJob(next.j.id,'running'),/WORKFLOW_LIMIT/);
 db.updateJob(b.j.id,'running');finish(db,b.j.id);db.updateJob(next.j.id,'running');
 db.workflows.settled(a.j.id);
 assert.equal(db.workflows.assertJob(next.j.id).epoch,w.epoch+1);
 assert.throws(()=>db.workflows.assertJob(a.j.id),/失效/);
 assert.deepEqual(JSON.parse(String(db.sqlite.prepare('SELECT evidence FROM workflow_prior_results WHERE workflow_id=?').get(w.id)?.evidence)),proof);
 assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM workflow_releases WHERE workflow_id=?').get(w.id)?.n,1);
 assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM workflow_open_releases WHERE workflow_id=?').get(w.id)?.n,0);
 assert.match(db.workflows.instructions(next.j.id),/仍沿用原任务/);
 assert.doesNotMatch(db.workflows.instructions(next.j.id),/自动独立登记|普通排队项独立/);
 finish(db,next.j.id);
 const third=job(a.c.id);db.updateJob(third.j.id,'running');
 assert.equal(db.workflows.assertJob(third.j.id).id,w.id);
 db.workflows.trackRelease(third.j.id,receipt.instance,receipt.requestId,receipt.sha);
 assert.throws(()=>finish(db,third.j.id),/缺少/);
 assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM workflow_prior_results WHERE workflow_id=?').get(w.id)?.n,2);
});
for (const remote of [false,true]) test(`accepted supplement during closing revokes success atomically including finalization replay (remote=${remote})`,t=>{
 const {db,job}=fixture(t),a=job();db.updateJob(a.j.id,'running');
 const w=db.workflows.assertJob(a.j.id);db.workflows.requestClose(a.j.id,w.revision,evidence);
 const message={id:id(),conversation_id:a.c.id,role:'assistant' as const,created_at:new Date().toISOString(),
   content:'[成功](#pp-status-success) First result\n\nBody preserved.'};
 const payload={message,files:[]};
 if(remote){
   db.updateJob(a.j.id,'delivering');
   db.addMessage({...message,content:'[处理中](#pp-status-pending) Waiting for delivery'});
   db.sqlite.prepare("UPDATE conversations SET latest_reply_message_id=?,latest_reply_status='pending' WHERE id=?").run(message.id,a.c.id);
   db.sqlite.prepare("INSERT INTO remote_result_deliveries(job_id,worker_id,user_id,project_id,delivery_id,message_id,state,total,received,expires_at) VALUES(?,?,?,?,?,?,'verifying',1,1,?)")
     .run(a.j.id,id(),a.c.user_id,id(),id(),message.id,Date.now()+60000);
   db.workflows.settled(a.j.id);
   assert.equal(db.workflows.canContinueAfter(a.c.id,a.j.id),false);
 }
 db.stageJobFinalization(a.j.id,payload);db.markJobFilesReady(a.j.id,payload);
 const p=db.createPendingPrompt(id(),a.c.id,'late supplement',selection);
 assert.equal(db.workflows.get(w.id)?.state,'active');
 assert.equal(db.workflows.get(w.id)?.evidence,null);
 assert.throws(()=>finish(db,a.j.id),remote?/失效/:/待发/);
 db.finalizeJob(a.j.id,a.c.id,payload,1024);db.finalizeJob(a.j.id,a.c.id,payload,1024);
 assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM remote_result_receipts WHERE job_id=?').get(a.j.id)?.n,Number(remote));
 const stored=db.getMessage(message.id)!.content;
 assert.match(stored,/^\[处理中\]\(#pp-status-pending\)/);assert.doesNotMatch(stored,/pp-status-success/);
 assert.match(stored,/First result\n\nBody preserved\.$/);
 assert.equal(JSON.parse(db.getJob(a.j.id)!.finalization_payload!).message.content,stored);
 assert.equal(db.getConversation(a.c.id)?.latest_reply_status,'pending');
 db.publishJobFinalization(a.j.id);db.workflows.settled(a.j.id);
 assert.equal(db.workflows.get(w.id)?.state,'active');
 const next=db.materializePendingPrompt(p.id,id(),id())!;
 db.updateJob(next.id,'running');assert.equal(db.workflows.assertJob(next.id).id,w.id);finish(db,next.id);
 assert.equal(db.workflows.get(w.id)?.state,'completed');
});
test('first recording is accepted before recognition but an unsent editor alone is not a task',t=>{
 const {db,job}=fixture(t),c=db.createConversation(id(),'recording');
 const p=db.materializeComposerDraftAsPending(id(),c.id,'text',selection,null,'editing');
 assert.equal(db.workflows.forConversation(c.id),undefined);
 const now=new Date().toISOString(),voice=id();
 db.sqlite.prepare("INSERT INTO voice_submissions(id,user_id,conversation_id,pending_prompt_id,client_recording_id,payload_hash,audio_json,state,created_at,updated_at,slot_at) VALUES(?,?,?,?,?,'hash','{}','queued',?,?,?)")
   .run(voice,c.user_id,c.id,p.id,id(),now,now,now);
 const w=db.workflows.forConversation(c.id)!;
 assert.equal(db.workflows.forEntity('pending',p.id)?.id,w.id);
 assert.equal(db.workflows.hasAcceptedInput(w.id),true);
 db.sqlite.prepare("UPDATE voice_submissions SET state='processing' WHERE id=?").run(voice);
 db.workflows.reconcileUnstarted();assert.equal(db.workflows.get(w.id)?.state,'queued');
 const follow=db.createPendingPrompt(id(),c.id,'next',selection);
 assert.equal(db.workflows.forEntity('pending',follow.id)?.id,w.id);
 db.sqlite.prepare("UPDATE voice_submissions SET state='failed' WHERE id=?").run(voice);
 assert.deepEqual(db.listDispatchablePendingPrompts(),[]);
 const other=job();db.updateJob(other.j.id,'running');finish(db,other.j.id);
 assert.equal(db.workflows.forConversation(c.id)?.id,w.id);
 assert.equal(db.workflows.hasAcceptedInput(w.id),true);
 db.sqlite.prepare("UPDATE voice_submissions SET state='completed' WHERE id=?").run(voice);
 db.sqlite.prepare("UPDATE pending_prompts SET status='queued' WHERE id=?").run(p.id);
 assert.equal(db.listDispatchablePendingPrompts()[0]?.id,p.id);
 const j=db.materializePendingPrompt(p.id,id(),id())!;
 db.updateJob(j.id,'running');assert.equal(db.workflows.assertJob(j.id).id,w.id);
 assert.throws(()=>finish(db,j.id),/待发/);
 db.finishJob(j.id,c.id,'completed');db.workflows.settled(j.id);
 const next=db.materializePendingPrompt(follow.id,id(),id())!;
 db.updateJob(next.id,'running');
 db.materializeComposerDraftAsPending(id(),c.id,'unsent',selection,null,'editing');
 assert.equal(db.workflows.hasAcceptedInput(w.id),false);finish(db,next.id);
 assert.equal(db.workflows.get(w.id)?.state,'completed');
});
test('an expired guide remains recoverable without blocking later sends or occupying idle capacity',t=>{
 const {db,job}=fixture(t),c=db.createConversation(id(),'held editor');
 const p=db.createPendingPrompt(id(),c.id,'earlier',selection);
 db.sqlite.prepare("UPDATE pending_prompts SET status='editing',steer_state='failed' WHERE id=?").run(p.id);
 const later=db.createPendingPrompt(id(),c.id,'later',selection);
 assert.deepEqual(db.listDispatchablePendingPrompts(),[]);
 const other=job();db.updateJob(other.j.id,'running');finish(db,other.j.id);
 db.sqlite.prepare('UPDATE pending_prompts SET steer_expired=1 WHERE id=?').run(p.id);
 assert.deepEqual(db.listDispatchablePendingPrompts().map(row=>row.id),[later.id]);
 assert.equal(db.workflows.admissionBlock(c.id),null);
 const j=db.materializePendingPrompt(later.id,id(),id())!;
 db.updateJob(j.id,'running');assert.throws(()=>finish(db,j.id),/待发/);
 assert.equal(db.getPendingPrompt(p.id)?.content,'earlier');
 const query=db.sqlite.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM workflow_admission_queue WHERE id=?").all(db.workflows.assertJob(j.id).id);
 const plan=query.map(row=>row.detail).join('\n');
 assert.match(plan,/SEARCH pending USING INDEX pending_prompts_queue_idx/);
 assert.doesNotMatch(plan,/SCAN (?:pending|blocked|voice|active|wake|held|jobs|voice_submissions|pending_prompts)\b/);
});
test('upgrade preserves historical job ownership and prior validation while rejecting a stale pending destination',t=>{
 const {db,job,root}=fixture(t),a=job();db.updateJob(a.j.id,'running');
 const old=db.workflows.assertJob(a.j.id);finish(db,a.j.id);
 const prior=db.workflows.get(old.id)!;
 const historical=id();
 db.sqlite.prepare("INSERT INTO workflows(id,user_id,title,state,created_at,updated_at) VALUES(?,?,?,'completed',?,?)")
   .run(historical,a.c.user_id,'history',prior.created_at,prior.updated_at);
 const current=job(),p=db.createPendingPrompt(id(),current.c.id,'legacy',selection);
 db.sqlite.prepare("UPDATE workflow_entities SET workflow_id=? WHERE entity_id=? AND kind='pending'").run(historical,p.id);
 db.cancelQueuedJob(current.j.id);
 db.sqlite.exec(`
   DROP TRIGGER workflow_attach_job;
   DROP TRIGGER workflow_attach_pending;
   DROP TRIGGER workflow_attach_pending_ready;
   DROP TRIGGER workflow_attach_wake;
   DROP TRIGGER workflow_attach_voice;
   DROP TRIGGER workflow_followup;
   DROP TRIGGER workflow_retrack_release;
   DROP VIEW workflow_admission_queue;
   CREATE VIEW workflow_admission_queue AS SELECT w.* FROM workflows w
     WHERE NOT EXISTS(SELECT 1 FROM workflow_validation_waits v WHERE v.workflow_id=w.id AND v.ready=0 AND w.state='queued');
   DROP VIEW workflow_dispatchable_prompts;
   DROP VIEW workflow_accepted_prompts;
   DROP VIEW workflow_open_releases;
   DROP TABLE workflow_prior_releases;
   DROP TABLE workflow_prior_results;
   DROP INDEX workflow_conversations_owner;
   DROP INDEX workflow_runs_owner;
   DELETE FROM schema_migrations WHERE version=2026121903;
   CREATE TRIGGER workflow_attach_job AFTER INSERT ON jobs
     BEGIN SELECT RAISE(ABORT,'legacy_trigger_was_not_replaced'); END;
 `);
 const next=new AppDatabase(root,undefined,false);
 try {
   assert.deepEqual(next.workflows.get(old.id),prior);
   assert.equal(next.workflows.forEntity('job',a.j.id)?.id,old.id);
   assert.equal(next.workflows.forEntity('pending',p.id)?.id,historical);
   assert.equal(next.workflows.get(historical)?.state,'completed');
   assert.equal(next.getPendingPrompt(p.id)?.content,'legacy');
   assert.deepEqual(next.listDispatchablePendingPrompts(),[]);
   assert.equal(next.materializePendingPrompt(p.id,id(),id()),undefined);
   const j=next.createJob(id(),a.c.id,undefined,selection);assert.equal(next.workflows.forEntity('job',j.id)?.id,old.id);
   next.updateJob(j.id,'running');
   const close=next.workflows.requestClose(j.id,next.workflows.assertJob(j.id).revision,evidence);
   const late=next.createJob(id(),a.c.id,undefined,selection);
   assert.equal(next.workflows.forEntity('job',late.id)?.id,old.id);
   assert.equal(next.workflows.get(old.id)?.state,'active');
   assert.throws(()=>next.workflows.requestClose(j.id,close.revision,evidence),/状态已变化/);
   assert.throws(()=>finish(next,j.id),/待发/);
   next.finishJob(j.id,a.c.id,'completed');next.workflows.settled(j.id);
   next.updateJob(late.id,'running');finish(next,late.id);
   assert.equal(next.workflows.forConversation(a.c.id)?.state,'completed');
   assert.deepEqual(next.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{next.close();}
});
test('cancelling an unstarted follow-up releases capacity and another question keeps the same identity',t=>{
 const {db,job}=fixture(t),a=job();db.updateJob(a.j.id,'running');
 const w=db.workflows.assertJob(a.j.id);finish(db,a.j.id);
 const follow=job(a.c.id);db.cancelQueuedJob(follow.j.id);db.workflows.reconcileUnstarted();
 assert.equal(db.workflows.get(w.id)?.state,'aborted');
 const retry=job(a.c.id);db.workflows.cancelQueued(w.id,a.c.user_id);
 assert.equal(db.getJob(retry.j.id)?.status,'cancelled');
 const other=job();db.updateJob(other.j.id,'running');finish(db,other.j.id);
 const next=job(a.c.id);db.updateJob(next.j.id,'running');
 assert.equal(db.workflows.assertJob(next.j.id).id,w.id);finish(db,next.j.id);
});
test('ownership refuses cross-tenant and unrelated anchors, unsettled executions and archived destinations',t=>{
 const {db,job}=fixture(t),a=job(),other=id(),now=new Date().toISOString();
 db.sqlite.prepare("INSERT INTO users(id,username,display_name,password_hash,status,role,created_at,updated_at) VALUES(?,?,?,'','active','member',?,?)").run(other,other,'other',now,now);
 db.updateJob(a.j.id,'running');
 for(const uid of [a.c.user_id,other]){
   const target=db.createConversation(id(),'unrelated',selection,uid);
   assert.equal(db.workflows.ownsJob(target.id,a.j.id),false);
   assert.throws(()=>db.createWakePlan({id:id(),conversationId:target.id,createdByJobId:a.j.id,mode:'time',label:'verify',
     deadlineAt:now,successPrompt:'verify',failurePrompt:'verify',timeoutPrompt:'verify',selection}),/WORKFLOW_OWNER_MISMATCH/);
   assert.equal(db.workflows.forConversation(target.id),undefined);
 }
 db.finishJob(a.j.id,a.c.id,'failed');assert.equal(db.workflows.canContinueAfter(a.c.id,a.j.id),false);
 db.workflows.settled(a.j.id);assert.equal(db.workflows.canContinueAfter(a.c.id,a.j.id),true);
 const next=job(a.c.id);db.updateJob(next.j.id,'running');finish(db,next.j.id);
 db.sqlite.prepare('UPDATE conversations SET archived_at=? WHERE id=?').run(now,a.c.id);
 assert.equal(db.workflows.canContinueAfter(a.c.id,next.j.id),false);
});
test('armed and triggered continuations still block closing, ordinary queued work stays intact',t=>{
 const {db,job}=fixture(t);const a=job();db.updateJob(a.j.id,'running');
 const plan=db.createWakePlan({id:id(),conversationId:a.c.id,createdByJobId:a.j.id,mode:'time',label:'verify',deadlineAt:new Date(Date.now()+10000).toISOString(),successPrompt:'verify',failurePrompt:'verify',timeoutPrompt:'verify',selection});
 const close=()=>db.workflows.requestClose(a.j.id,db.workflows.assertJob(a.j.id).revision,evidence);
 assert.throws(close,/本任务仍有续跑/);
 const triggered=db.recordWakeEvent(plan.id,'event1','deadline',null,id());
 assert.throws(close,/本任务仍有续跑/);
 const continuation=db.materializePendingPrompt(triggered.pendingPrompt!.id,id(),id())!;
 assert.throws(close,/本任务仍有续跑/);
 db.finishJob(a.j.id,a.c.id,'completed');db.workflows.settled(a.j.id);
 db.updateJob(continuation.id,'running');finish(db,continuation.id);
 assert.equal(db.workflows.forEntity('job',a.j.id)!.state,'completed');
});
test('unsuccessful execution never splits queued work or reports completion',t=>{
 const {db,job}=fixture(t);const a=job();db.updateJob(a.j.id,'running');const w=db.workflows.assertJob(a.j.id);
 const p=db.createPendingPrompt(id(),a.c.id,'next',selection);
 assert.throws(()=>db.workflows.requestClose(a.j.id,db.workflows.assertJob(a.j.id).revision,evidence),/待发/);
 db.finishJob(a.j.id,a.c.id,'failed');db.workflows.settled(a.j.id);
 assert.equal(db.workflows.get(w.id)!.state,'blocked');
 assert.equal(db.workflows.forEntity('pending',p.id)!.id,w.id);
});
test('second database connection cannot take a slot; restart preserves owner and requires exit reconciliation',t=>{
 const {db,root,job}=fixture(t);const a=job(),b=job();db.updateJob(a.j.id,'running');
 const other=new AppDatabase(root,undefined,false);try{assert.throws(()=>other.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);assert.ok(other.workflows.block(a.c.id));}finally{other.close();}
 db.finishJob(a.j.id,a.c.id,'interrupted');assert.throws(()=>db.workflows.requestClose(a.j.id,db.workflows.forConversation(a.c.id)!.revision,evidence),/./);
});
test('unlimited capacity runs independent workflows; finite capacity two and FIFO work without root exemption',t=>{
 const {db,job}=fixture(t,-1);const a=job(),b=job();db.updateJob(a.j.id,'running');db.updateJob(b.j.id,'running');assert.equal(db.workflows.list().filter(w=>w.state==='active').length,2);
 db.workflows.configure(2);const c=job();assert.throws(()=>db.updateJob(c.j.id,'running'),/WORKFLOW_LIMIT/);finish(db,a.j.id);db.updateJob(c.j.id,'running');
});
test('failed or cancelled attempts retain slot and cannot be archived; only unstarted task can directly cancel',t=>{
 const {db,job}=fixture(t);const a=job(),b=job();db.updateJob(a.j.id,'running');db.finishJob(a.j.id,a.c.id,'cancelled');db.workflows.settled(a.j.id);
 assert.throws(()=>db.workflows.cancelQueued(db.workflows.forConversation(a.c.id)!.id,a.c.user_id),/只有/);
 assert.throws(()=>db.sqlite.prepare('UPDATE conversations SET archived_at=? WHERE id=?').run(new Date().toISOString(),a.c.id),/先完成/);
 db.workflows.cancelQueued(db.workflows.forConversation(b.c.id)!.id,b.c.user_id);assert.equal(db.getJob(b.j.id)?.status,'cancelled');
});
test('completion requires all evidence, recorded deployments cannot masquerade as artifacts',t=>{
 const {db,job}=fixture(t);const a=job();db.updateJob(a.j.id,'running');let w=db.workflows.assertJob(a.j.id);
 assert.throws(()=>db.workflows.requestClose(a.j.id,w.revision,{...evidence,functionalVerified:false}),/必须全部/);
 db.workflows.trackRelease(a.j.id,'sample',123,'a'.repeat(40));w=db.workflows.assertJob(a.j.id);assert.throws(()=>db.workflows.requestClose(a.j.id,w.revision,evidence),/缺少/);
});
test('deployment evidence must match accepted and cleaned authoritative receipt',t=>{
 const {root}=fixture(t);const receipt={request:1,target_sha:'a'.repeat(40),phase:'cleaned',outcome:'accepted',evidence:{baseline_ok:true,functional_ok:true,session_revoked:true,cookie_rejected:true}};
 const proof={...evidence,kind:'deployment',releases:[{instance:'test',requestId:1,sha:'a'.repeat(40)}]};
 fs.writeFileSync(path.join(root,'1.json'),JSON.stringify(receipt));verifyWorkflowEvidence(proof,{test:root});
 fs.writeFileSync(path.join(root,'1.json'),JSON.stringify({...receipt,phase:'accepted'}));assert.throws(()=>verifyWorkflowEvidence(proof,{test:root}),/cleaned/);
 assert.throws(()=>verifyWorkflowEvidence(proof,{}),/未配置/);
});
test('external maintenance shares same slot and idempotency, no shadow queue',t=>{
 const {db,job}=fixture(t);const a=job();db.updateJob(a.j.id,'running');const e=db.workflows.external('external-key',a.c.user_id,'upgrade');assert.equal(e.state,'queued');assert.equal(db.workflows.external('external-key',a.c.user_id,'upgrade').id,e.id);
 finish(db,a.j.id);const claimed=db.workflows.external('external-key',a.c.user_id,'upgrade');assert.equal(claimed.state,'active');const b=job();assert.throws(()=>db.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);db.workflows.closeExternal(e.id,claimed.revision,evidence);db.updateJob(b.j.id,'running');
});
test('HTTP workflow status/close scoped to live Job; list requires authentication',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-api-'));const secret='workflow-test-secret-with-more-than-32-characters';
 const app=createApp({ basePath: "",projectRoot:process.cwd(),dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),queueAutoStart:false,sessionSecret:secret,maxActiveWorkflows:1,minimumFreeDiskBytes:1});
 t.after(()=>{app.beginShutdown();app.db.close();fs.rmSync(root,{recursive:true,force:true});});
 const c=app.db.createConversation(id(),'task');const j=app.db.createJob(id(),c.id,undefined,selection);app.db.updateJob(j.id,'running');
 const token=createJobAutomationToken(secret,j.id,c.id,Date.now(),86400000,app.db.workflows.assertJob(j.id).epoch);const url=`/api/automation/jobs/${j.id}/workflow`;
 await request(app.app).get('/api/workflows').expect(401);
 const status=await request(app.app).post(url).set('Authorization','Bearer '+token).send({action:'status'}).expect(200);
 assert.ok(status.body.completionSchema);
 assert.equal(status.body.workflow.id,app.db.workflows.assertJob(j.id).id);
 assert.equal(status.body.workflow.user_id,undefined);
 const blocked=await request(app.app).post(url).set('Authorization','Bearer '+token).send({action:'block',phase:'等待核验恢复'}).expect(200);
 assert.equal(blocked.body.workflow.state,'blocked');
 assert.equal(blocked.body.workflow.reason,'等待核验恢复');
 assert.equal(blocked.body.completionSchema,undefined);
 assert.equal(app.db.workflows.assertJob(j.id).reason,blocked.body.workflow.reason);
 const phase=await request(app.app).post(url).set('Authorization','Bearer '+token).send({action:'phase',phase:'核验通过'}).expect(200);
 assert.equal(phase.body.completionSchema,undefined);
 assert.ok(phase.body.workflow.revision>status.body.workflow.revision);
 const stale=await request(app.app).post(url).set('Authorization','Bearer '+token).send({action:'complete',revision:status.body.workflow.revision,evidence}).expect(409);
 assert.match(stale.body.error,/状态已变化/);
 const refreshed=await request(app.app).post(url).set('Authorization','Bearer '+token).send({action:'status'}).expect(200);
 assert.deepEqual(refreshed.body.completionSchema,status.body.completionSchema);
 assert.equal(refreshed.body.releaseRule,status.body.releaseRule);
 const closed=await request(app.app).post(url).set('Authorization','Bearer '+token).send({action:'complete',revision:refreshed.body.workflow.revision,evidence}).expect(200);
 assert.equal(closed.body.workflow.state,'closing');
 assert.equal(closed.body.workflow.closing_job,j.id);
 assert.equal(closed.body.workflow.evidence,undefined);
 assert.match(closed.body.releaseRule,/执行退出/);
 assert.deepEqual(JSON.parse(app.db.workflows.assertJob(j.id).evidence!),evidence);
 assert.ok(app.db.sqlite.prepare('SELECT 1 FROM workflow_events WHERE workflow_id=? AND action=?').get(status.body.workflow.id,'blocked'));
 assert.equal(app.db.workflows.forConversation(c.id)?.state,'closing');app.db.finishJob(j.id,c.id,'completed');app.db.workflows.settled(j.id);
 await request(app.app).post(url).set('Authorization','Bearer '+token).send({action:'status'}).expect(401);
});

test('same Job retry rejects an earlier run token before any automation side effects',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-epoch-'));const secret='workflow-test-secret-with-more-than-32-characters';
 const app=createApp({ basePath: "",projectRoot:process.cwd(),dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),queueAutoStart:false,sessionSecret:secret,maxActiveWorkflows:1,minimumFreeDiskBytes:1});
 t.after(()=>{app.beginShutdown();app.db.close();fs.rmSync(root,{recursive:true,force:true});});
 const c=app.db.createConversation(id(),'task');const j=app.db.createJob(id(),c.id,undefined,selection);app.db.updateJob(j.id,'running');
 const old=createJobAutomationToken(secret,j.id,c.id,Date.now(),86400000,app.db.workflows.assertJob(j.id).epoch);
 app.db.updateJob(j.id,'queued');app.db.workflows.settled(j.id);app.db.updateJob(j.id,'running');
 const fresh=createJobAutomationToken(secret,j.id,c.id,Date.now(),86400000,app.db.workflows.assertJob(j.id).epoch);const url=`/api/automation/jobs/${j.id}/workflow`;
 await request(app.app).post(url).set('Authorization','Bearer '+old).send({action:'phase',phase:'stale'}).expect(401);
 await request(app.app).post(url).set('Authorization','Bearer '+fresh).send({action:'status'}).expect(200);
});

test('active workflow permits draft editing but protects conversation deletion and archiving',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-controls-'));
 const app=createApp({ basePath: "",projectRoot:process.cwd(),dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),queueAutoStart:false,maxActiveWorkflows:1,username:'fixture',passwordHash:bcrypt.hashSync('Workflow-Test-Password-2026!',8),sessionSecret:'workflow-test-secret-with-more-than-32-characters',minimumFreeDiskBytes:1});
 t.after(()=>{app.beginShutdown();app.db.close();fs.rmSync(root,{recursive:true,force:true});});
 const agent=request.agent(app.app);const login=await agent.post('/api/auth/login').send({username:'fixture',password:'Workflow-Test-Password-2026!'}).expect(200);const csrf=login.body.csrfToken;
 const created=await agent.post('/api/conversations').set('X-CSRF-Token',csrf).expect(201);const c=created.body.conversation;
 const j=app.db.createJob(id(),c.id,undefined,selection);app.db.updateJob(j.id,'running');
 await agent.put(`/api/conversations/${c.id}/draft`).set('X-CSRF-Token',csrf).send({content:'补充要求'}).expect(200);
 await agent.delete(`/api/conversations/${c.id}`).set('X-CSRF-Token',csrf).expect(409);
 await agent.post(`/api/conversations/${c.id}/archive`).set('X-CSRF-Token',csrf).expect(409);
});

test('real queue pump retains closing owner until runner returns, then launches exactly one follower',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-pump-'));
 const app=createApp({ basePath: "",projectRoot:process.cwd(),dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),queueAutoStart:false,maxActiveWorkflows:1,minimumFreeDiskBytes:1});
 t.after(()=>{app.beginShutdown();app.db.close();fs.rmSync(root,{recursive:true,force:true});});
 const jobs=[0,1,2].map(()=>{const c=app.db.createConversation(id(),'modify');const m=id();app.db.addMessage({id:m,conversation_id:c.id,role:'user',content:'verify',created_at:new Date().toISOString()});return app.db.createJob(id(),c.id,m,selection);});
 const started:string[]=[];const exits=new Map<string,()=>void>();
 app.runner.run=async(jobId,conversationId)=>{started.push(jobId);const w=app.db.workflows.assertJob(jobId);app.db.workflows.requestClose(jobId,w.revision,evidence);app.db.finishJob(jobId,conversationId,'completed');await new Promise<void>(r=>exits.set(jobId,r));};
 await app.pumpQueue();assert.deepEqual(started,[jobs[0].id]);await app.pumpQueue();assert.equal(started.length,1);
 exits.get(jobs[0].id)!();for(let i=0;i<30&&started.length<2;i++)await new Promise(r=>setImmediate(r));assert.deepEqual(started,jobs.slice(0,2).map(j=>j.id));
 exits.get(jobs[1].id)!();for(let i=0;i<30&&started.length<3;i++)await new Promise(r=>setImmediate(r));assert.deepEqual(started,jobs.map(j=>j.id));
 exits.get(jobs[2].id)!();await app.waitForBackgroundTasks();assert.ok(jobs.every(j=>app.db.workflows.forEntity('job',j.id)?.state==='completed'));
});

test('thirty-minute durable wait retains capacity across restart and resumes its original workflow',t=>{
 const {db,root,job}=fixture(t);const a=job(),b=job();db.updateJob(a.j.id,'running');
 const owner=db.workflows.assertJob(a.j.id).id;
 const now=Date.now();
 const plan=db.createWakePlan({id:id(),conversationId:a.c.id,createdByJobId:a.j.id,mode:'time',label:'30-minute acceptance wait',deadlineAt:new Date(now+30*60_000).toISOString(),successPrompt:'verify',failurePrompt:'verify',timeoutPrompt:'verify',selection});
 db.finishJob(a.j.id,a.c.id,'completed');db.workflows.settled(a.j.id);
 const reopened=new AppDatabase(root,undefined,false);
 try {assert.equal(reopened.workflows.forConversation(a.c.id)!.id,owner);assert.throws(()=>reopened.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);}finally{reopened.close();}
 t.mock.timers.enable({apis:['Date'],now:now+31*60_000});
 assert.throws(()=>db.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);
 const triggered=db.recordWakeEvent(plan.id,'after-thirty-minutes','deadline',null,id());
 const resumed=db.materializePendingPrompt(triggered.pendingPrompt!.id,id(),id())!;db.updateJob(resumed.id,'running');
 assert.equal(db.workflows.assertJob(resumed.id).id,owner);finish(db,resumed.id);db.updateJob(b.j.id,'running');
});

test('transport loss never settles ownership or admits a replacement, including unlimited mode',t=>{
 const {db,job}=fixture(t,-1);const a=job(),b=job();db.updateJob(a.j.id,'running');
 const owner=db.workflows.assertJob(a.j.id).id;
 db.workflows.executionUncertain(a.j.id,'worker connection lost; exit unverified');
 db.finishJob(a.j.id,a.c.id,'interrupted');db.workflows.settled(a.j.id);
 const replacement=job(a.c.id);
 assert.ok(db.workflows.block(a.c.id));assert.throws(()=>db.updateJob(replacement.j.id,'running'),/WORKFLOW_EXECUTOR_UNSETTLED/);
 db.updateJob(b.j.id,'running'); // Independent work remains parallel.
 const reopenedRun=db.sqlite.prepare('SELECT settled FROM workflow_runs WHERE job_id=?').get(a.j.id);
 assert.equal(reopenedRun!.settled,0);
 db.workflows.recover(owner,'operator verified actual worker process and descendants exited');
 db.updateJob(replacement.j.id,'running');assert.ok(db.workflows.assertJob(replacement.j.id));
});

test('B migration number normalization preserves workflow rows and is idempotent',t=>{
 const {db,job}=fixture(t);const a=job();db.updateJob(a.j.id,'running');const w=db.workflows.assertJob(a.j.id);
 db.sqlite.prepare('DELETE FROM schema_migrations WHERE version=2026110701').run();
 db.sqlite.prepare('UPDATE schema_migrations SET version=2026110701 WHERE version=2026110802').run();
 WorkflowStore.normalizeLegacyMigration(db.sqlite);WorkflowStore.normalizeLegacyMigration(db.sqlite);
 assert.equal(db.workflows.assertJob(a.j.id).id,w.id);
 assert.equal(db.sqlite.prepare('SELECT name FROM schema_migrations WHERE version=2026110802').get()!.name,'durable-complete-workflows');
 assert.equal(db.sqlite.prepare('SELECT name FROM schema_migrations WHERE version=2026110701').get(),undefined);
});

test('unlimited mode rejects epochless credentials for new attempts but preserves adopted epoch-zero tokens',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-legacy-token-'));const secret='workflow-test-secret-with-more-than-32-characters';
 const app=createApp({ basePath: "",projectRoot:process.cwd(),dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),queueAutoStart:false,sessionSecret:secret,maxActiveWorkflows:-1,minimumFreeDiskBytes:1});
 t.after(()=>{app.beginShutdown();app.db.close();fs.rmSync(root,{recursive:true,force:true});});
 const c=app.db.createConversation(id(),'task'),j=app.db.createJob(id(),c.id,undefined,selection);app.db.updateJob(j.id,'running');
 const token=createJobAutomationToken(secret,j.id,c.id),url=`/api/automation/jobs/${j.id}/workflow`;
 await request(app.app).post(url).set('Authorization','Bearer '+token).send({action:'status'}).expect(401);
 // Model the persisted run adopted from a pre-upgrade Worker.
 app.db.sqlite.prepare('UPDATE workflows SET epoch=0 WHERE id=?').run(app.db.workflows.forEntity('job',j.id)!.id);
 app.db.sqlite.prepare('UPDATE workflow_runs SET epoch=0 WHERE job_id=?').run(j.id);
 await request(app.app).post(url).set('Authorization','Bearer '+token).send({action:'status'}).expect(200);
});

test('queue explanation names external owner without a fabricated conversation and preserves admission', t => {
 const {db,job}=fixture(t);const c=db.createConversation(id(),'排队验收');
 const external=db.workflows.external('queue-visibility-fixture',c.user_id,'外部同步验收');
 const queued=job(c.id);
 assert.equal(external.state,'active');
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM workflow_conversations WHERE workflow_id=?').get(external.id)!.n,0);
 assert.match(db.workflows.waitingFor(queued.c.id)!,/外部同步验收.*等待原所有者继续或验收.*外部维护/);
 assert.throws(()=>db.updateJob(queued.j.id,'running'),/WORKFLOW_LIMIT/);
 db.sqlite.prepare("UPDATE workflows SET state='blocked',reason='等待人工核验' WHERE id=?").run(external.id);
 assert.match(db.workflows.waitingFor(queued.c.id)!,/等待处理.*等待人工核验/);
 db.sqlite.prepare("UPDATE workflows SET state='closing' WHERE id=?").run(external.id);
 assert.match(db.workflows.waitingFor(queued.c.id)!,/正在收尾/);
 db.sqlite.prepare("UPDATE workflows SET state='completed' WHERE id=?").run(external.id);
 assert.equal(db.workflows.waitingFor(queued.c.id),null);
 db.updateJob(queued.j.id,'running');
});

test('queue explanation follows local running, durable waits and queued recovery without releasing ownership',t=>{
 const {db,job}=fixture(t);const owner=job(),next=job();db.updateJob(owner.j.id,'running');
 assert.match(db.workflows.waitingFor(next.c.id)!,/正在执行.*本地任务/);
 const plan=db.createWakePlan({id:id(),conversationId:owner.c.id,createdByJobId:owner.j.id,mode:'time',label:'验收',deadlineAt:new Date(Date.now()+3600000).toISOString(),successPrompt:'verify',failurePrompt:'verify',timeoutPrompt:'verify',selection,newConversation:false});
 db.finishJob(owner.j.id,owner.c.id,'completed');db.workflows.settled(owner.j.id);
 assert.match(db.workflows.waitingFor(next.c.id)!,/等待定时续跑/);
 const event=db.recordWakeEvent(plan.id,'queue-visible-deadline','deadline',null,id());
 const resumed=db.materializePendingPrompt(event.pendingPrompt!.id,id(),id())!;
 assert.match(db.workflows.waitingFor(next.c.id)!,/等待恢复执行/);
 assert.throws(()=>db.updateJob(next.j.id,'running'),/WORKFLOW_LIMIT/);
 db.updateJob(resumed.id,'running');finish(db,resumed.id);
 assert.equal(db.workflows.waitingFor(next.c.id),null);
});

test('queue explanations redact other-account owner metadata and disappear in unlimited mode',t=>{
 const {db,job}=fixture(t);
 const other=id();db.sqlite.prepare("INSERT INTO users(id,username,display_name,password_hash,status,role,created_at,updated_at) VALUES(?,?,?,'','active','member',?,?)").run(other,other,'other',new Date().toISOString(),new Date().toISOString());
 db.workflows.external('private-source',other,'PRIVATE-OWNER-TITLE');
 const next=job();
 assert.equal(db.workflows.waitingFor(next.c.id),'等待其他账号的前序任务完成并释放名额');
 db.workflows.configure(-1);assert.equal(db.workflows.waitingFor(next.c.id),null);
});

test('external coordinator advances FIFO after actual exit without another enqueue or status mutation',t=>{
 const {db,root,job}=fixture(t),a=job();db.updateJob(a.j.id,'running');
 const ext=db.workflows.external('auto-external',a.c.user_id,'external');const b=job();
 const before=db.workflows.get(ext.id);db.workflows.recoveryStatus(ext.id);db.workflows.waitingFor(b.c.id);
 assert.deepEqual(db.workflows.get(ext.id),before);assert.deepEqual(db.workflows.admitExternal(),[]);
 const w=db.workflows.assertJob(a.j.id);db.workflows.requestClose(a.j.id,w.revision,evidence);db.finishJob(a.j.id,a.c.id,'completed');
 assert.deepEqual(db.workflows.admitExternal(),[]);db.workflows.settled(a.j.id);
 const other=new AppDatabase(root,undefined,false);
 try {assert.deepEqual(other.workflows.admitExternal(),[ext.id]);assert.deepEqual(db.workflows.admitExternal(),[]);assert.equal(db.workflows.get(ext.id)!.epoch,1);assert.throws(()=>db.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);}
 finally{other.close();}
});

test('external coordinator respects pause, local FIFO positions and finite/unlimited capacity',t=>{
 const {db,job}=fixture(t),local=job();
 const ext=db.workflows.external('behind-local',local.c.user_id,'external');
 assert.deepEqual(db.workflows.admitExternal(),[]);db.workflows.configure(2);
 db.sqlite.prepare('UPDATE workflow_settings SET paused=1').run();assert.deepEqual(db.workflows.admitExternal(),[]);
 db.sqlite.prepare('UPDATE workflow_settings SET paused=0').run();assert.deepEqual(db.workflows.admitExternal(),[ext.id]);
 db.updateJob(local.j.id,'running');assert.equal(db.workflows.list().filter(w=>w.state==='active').length,2);
 const next=db.workflows.external('next',local.c.user_id,'next');assert.equal(next.state,'queued');db.workflows.configure(-1);assert.deepEqual(db.workflows.admitExternal(),[next.id]);
});

test('real queue pump admits external FIFO head with no local runnable job',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-external-pump-'));
 const app=createApp({projectRoot:process.cwd(),dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),queueAutoStart:false,maxActiveWorkflows:1,minimumFreeDiskBytes:1});
 t.after(()=>{app.beginShutdown();app.db.close();fs.rmSync(root,{recursive:true,force:true});});
 const c=app.db.createConversation(id(),'owner');const j=app.db.createJob(id(),c.id,undefined,selection);app.db.updateJob(j.id,'running');
 const ext=app.db.workflows.external('pump-external',c.user_id,'external');finish(app.db,j.id);
 await app.pumpQueue();assert.equal(app.db.workflows.get(ext.id)!.state,'active');
});

for (const early of [true,false]) test(`verification wait yields after exit and resumes in FIFO order (early=${early})`,t=>{
  const {db,root,job}=fixture(t);
  const a=job(), b=job();
  db.updateJob(a.j.id,'running');
  const plan=db.createWakePlan({id:id(),conversationId:a.c.id,createdByJobId:a.j.id,mode:'event_or_deadline',
    label:'check after receipt',deadlineAt:new Date(Date.now()+60000).toISOString(),successPrompt:'validate original version',
    failurePrompt:'diagnose',timeoutPrompt:'check receipt',selection});
  const original=db.workflows.assertJob(a.j.id);
  db.workflows.suspendValidation(a.j.id,plan.id,'original test object and acceptance steps',original.revision);
  const signal=()=>db.recordWakeEvent(plan.id,'receipt','success',null,id());
  const earlyPrompt=early?signal().pendingPrompt:null;
  assert.throws(()=>db.updateJob(b.j.id,'running'),/WORKFLOW_LIMIT/);
  db.finishJob(a.j.id,a.c.id,'completed');db.workflows.settled(a.j.id);
  db.updateJob(b.j.id,'running');
  const prompt=earlyPrompt??signal().pendingPrompt!;
  assert.equal(signal().status,'duplicate');
  const resumed=db.materializePendingPrompt(prompt.id,id(),id())!;
  const late=job();
  assert.throws(()=>db.updateJob(resumed.id,'running'),/WORKFLOW_LIMIT/);
  finish(db,b.j.id);
  const reopened=new AppDatabase(root,undefined,false);
  try {
    assert.throws(()=>reopened.updateJob(late.j.id,'running'),/WORKFLOW_LIMIT/);
    reopened.updateJob(resumed.id,'running');
    assert.equal(reopened.workflows.assertJob(resumed.id).id,original.id);
    assert.match(reopened.workflows.instructions(resumed.id),/original test object/);
    finish(reopened,resumed.id);
    assert.equal(reopened.workflows.get(original.id)?.state,'completed');
    reopened.updateJob(late.j.id,'running');finish(reopened,late.j.id);
  } finally { reopened.close(); }
});
test('waiting validation never reserves an idle slot and cancellation cannot revive its wake',t=>{
  const {db,job}=fixture(t);const a=job(),b=job();
  db.updateJob(a.j.id,'running');
  const plan=db.createWakePlan({id:id(),conversationId:a.c.id,createdByJobId:a.j.id,mode:'time',
    label:'verify',deadlineAt:new Date(Date.now()+60000).toISOString(),successPrompt:'verify',failurePrompt:'verify',timeoutPrompt:'verify',selection});
  const w=db.workflows.assertJob(a.j.id);
  db.workflows.suspendValidation(a.j.id,plan.id,'test checkpoint',w.revision);
  db.finishJob(a.j.id,a.c.id,'completed');db.workflows.settled(a.j.id);
  db.updateJob(b.j.id,'running');finish(db,b.j.id);
  assert.equal(db.workflows.recoveryStatus(w.id).phase,'waiting_validation');
  assert.throws(()=>db.workflows.cancelQueued(w.id,a.c.user_id),/已开工/);
  db.cancelWakePlan(plan.id);
  assert.notEqual(db.recordWakeEvent(plan.id,'late','deadline',null,id()).status,'triggered');
  const c=job();db.updateJob(c.j.id,'running');finish(db,c.j.id);
});

test('a legacy verification reply needs its own settled execution and durable wake to yield',t=>{
  const {db,job}=fixture(t);const a=job(),b=job();
  db.updateJob(a.j.id,'running');
  const w=db.workflows.assertJob(a.j.id),finalId=id();
  const plan=db.createWakePlan({id:id(),conversationId:a.c.id,createdByJobId:a.j.id,mode:'time',label:'timer',
    deadlineAt:new Date(Date.now()+60000).toISOString(),successPrompt:'check original artifact',failurePrompt:'check',timeoutPrompt:'check',selection});
  db.addMessage({id:finalId,conversation_id:a.c.id,role:'assistant',content:'[待验证](#pp-status-pending) 验证条件已登记。',created_at:new Date().toISOString()});
  db.sqlite.prepare('UPDATE conversations SET latest_reply_message_id=? WHERE id=?').run(finalId,a.c.id);
  db.finishJob(a.j.id,a.c.id,'completed');
  assert.equal(db.workflows.legacyValidationCandidates().length,0);
  db.workflows.settled(a.j.id);
  const candidate=db.workflows.legacyValidationCandidates()[0]!;
  assert.equal(candidate.id,w.id);assert.equal(candidate.wake_id,plan.id);
  db.workflows.adoptValidationWait(w.id,candidate.revision);
  assert.equal(db.workflows.recoveryStatus(w.id).phase,'waiting_validation');
  db.updateJob(b.j.id,'running');finish(db,b.j.id);
  const prompt=db.recordWakeEvent(plan.id,'due','deadline',null,id()).pendingPrompt!;
  const resumed=db.materializePendingPrompt(prompt.id,id(),id())!;
  db.updateJob(resumed.id,'running');finish(db,resumed.id);
  assert.equal(db.workflows.get(w.id)?.state,'completed');
});

test('automation wake releases the single slot and only its original verification resumes through the queue pump',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-validation-pump-'));
 const secret='workflow-validation-acceptance-with-32-characters';
 const app=createApp({projectRoot:process.cwd(),dataRoot:path.join(root,'data'),tenantRoot:path.join(root,'tenants'),
   sessionSecret:secret,queueAutoStart:false,maxActiveWorkflows:1,minimumFreeDiskBytes:1});
 t.after(()=>{app.beginShutdown();app.db.close();fs.rmSync(root,{recursive:true,force:true});});
 const jobs=['verification','second owner'].map(title=>{
   const c=app.db.createConversation(id(),title),m=id();
   app.db.addMessage({id:m,conversation_id:c.id,role:'user',content:title,created_at:new Date().toISOString()});
   return app.db.createJob(id(),c.id,m,selection);
 });
 const started:string[]=[],exits=new Map<string,()=>void>();
 app.runner.run=async(jobId,conversationId)=>{
   started.push(jobId);
   await new Promise<void>(done=>exits.set(jobId,done));
   if(jobId!==jobs[0].id) app.db.workflows.requestClose(jobId,app.db.workflows.assertJob(jobId).revision,evidence);
   app.db.finishJob(jobId,conversationId,'completed');
 };
 const waitForStart=async(n:number)=>{
   for(let i=0;i<100 && started.length<n;i++) await new Promise(r=>setTimeout(r,5));
   assert.equal(started.length,n);
 };
 await app.pumpQueue();
 const first=jobs[0], owner=app.db.workflows.assertJob(first.id),base='/api/automation/jobs/'+first.id;
 const auth='Bearer '+createJobAutomationToken(secret,first.id,first.conversation_id,Date.now(),86400000,owner.epoch);
 const plan=(await request(app.app).post(base+'/wake-plans').set('Authorization',auth).send({mode:'event_or_deadline',delaySeconds:600,
   successPrompt:'check original release',failurePrompt:'diagnose original release',timeoutPrompt:'read its receipt'}).expect(201)).body;
 await request(app.app).post(base+'/workflow').set('Authorization',auth).send({action:'suspend',wakePlanId:plan.wakePlan.id,
   checkpoint:'original release reference',exclusiveWorkFinished:true,revision:app.db.workflows.assertJob(first.id).revision}).expect(200);
 await app.pumpQueue();assert.deepEqual(started,[first.id]);
 exits.get(first.id)!();await waitForStart(2);assert.equal(started[1],jobs[1].id);
 const signal=()=>request(app.app).post(new URL(plan.signal.url).pathname).set('Authorization','Bearer '+plan.signal.token)
   .send({eventId:'validation-ready',kind:'success'}).expect(200);
 assert.equal((await signal()).body.status,'triggered');assert.equal((await signal()).body.status,'duplicate');
 await app.pumpQueue();assert.equal(started.length,2);
 exits.get(jobs[1].id)!();await waitForStart(3);
 assert.equal(app.db.workflows.assertJob(started[2]).id,owner.id);
 assert.match(app.db.workflows.instructions(started[2]),/original release reference/);
 exits.get(started[2])!();await app.waitForBackgroundTasks();
 assert.equal(started.length,3);assert.equal(app.db.workflows.get(owner.id)?.state,'completed');
 assert.equal(app.db.workflows.forEntity('job',jobs[1].id)?.state,'completed');
});

for (const capacity of [-1,1]) test(`settled parent and linked wake retain one owner even with new input (capacity ${capacity})`, t=>{
 const {db,job}=fixture(t,capacity), parent=job();
 db.updateJob(parent.j.id,'running');
 const owner=db.workflows.assertJob(parent.j.id).id;
 const schedule=(label:string)=>db.createWakePlan({id:id(),conversationId:parent.c.id,createdByJobId:parent.j.id,mode:'time',label,deadlineAt:new Date(Date.now()+60000).toISOString(),successPrompt:label,failurePrompt:label,timeoutPrompt:label,selection,newConversation:true});
 const child=schedule('child'),timer=schedule('timer');
 db.finishJob(parent.j.id,parent.c.id,'completed');db.workflows.settled(parent.j.id);
 const event=db.recordWakeEvent(child.id,'deadline','deadline',null,id());
 const running=db.materializePendingPrompt(event.pendingPrompt!.id,id(),id())!;
 db.updateJob(running.id,'running');
 const input=db.createPendingPrompt(id(),parent.c.id,'supplement',selection);
 db.workflows.reconcileUnstarted();
 db.workflows.reconcileUnstarted();
 const next=db.workflows.forConversation(parent.c.id)!;
 assert.equal(next.id,owner);
 assert.equal(db.workflows.forEntity('pending',input.id)?.id,next.id);
 assert.equal(db.workflows.assertJob(running.id).id,owner);
 assert.equal(db.workflows.forEntity('wake',timer.id)?.id,owner);
 assert.equal(db.getWakePlan(timer.id)?.state,'armed');
 const userJob=db.materializePendingPrompt(input.id,id(),id())!;
 assert.equal(db.workflows.admissionBlock(parent.c.id)?.code,'workflow_running');
 assert.throws(()=>db.updateJob(userJob.id,'running'),/WORKFLOW_EXECUTOR_UNSETTLED/);
 assert.equal(db.workflows.forEntity('job',userJob.id)?.id,owner);
 assert.equal(db.workflows.ownsJob(parent.c.id,running.id),false);
 assert.equal(db.workflows.ownsJob(child.conversation_id,running.id),true);
 const sibling=db.recordWakeEvent(timer.id,'timer','deadline',null,id());
 const continuation=db.materializePendingPrompt(sibling.pendingPrompt!.id,id(),id())!;
 db.workflows.reconcileUnstarted();
 assert.match(db.workflows.block(timer.conversation_id)!,/其他会话/);
 assert.throws(()=>db.updateJob(continuation.id,'running'),/WORKFLOW_EXECUTOR_UNSETTLED/);
 assert.equal(db.workflows.assertJob(running.id).id,owner);
});
