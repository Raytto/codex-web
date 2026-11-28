import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import request from 'supertest';
import { AppDatabase } from '../server/db.js';
import { WorkflowContinuations } from '../server/workflow-continuation.js';
import { createApp } from '../server/app.js';
import { createJobAutomationToken } from '../server/wake-automation.js';
const id=()=>crypto.randomUUID();
const selection={model:'gpt-6.1-sol',reasoningEffort:'high'} as const;

test('durable admission delivery resumes original source exactly once across lost response, restart and duplicate dispatch',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'external-resume-'));
 const secret='external-continuation-test-secret-32-characters';
 const source=createApp({projectRoot:process.cwd(),dataRoot:path.join(root,'source'),tenantRoot:path.join(root,'tenants'),queueAutoStart:false,sessionSecret:secret,publicBaseUrl:'https://source.example',minimumFreeDiskBytes:1});
 const target=new AppDatabase(path.join(root,'target'));target.workflows.configure(1);
 t.after(()=>{source.beginShutdown();source.db.close();target.close();fs.rmSync(root,{recursive:true,force:true});});
 const c=source.db.createConversation(id(),'original owner');const j=source.db.createJob(id(),c.id,undefined,selection);source.db.updateJob(j.id,'running');
 const owner=source.db.workflows.assertJob(j.id);
 const token=createJobAutomationToken(secret,j.id,c.id,Date.now(),86400000,owner.epoch);
 const armed=await request(source.app).post(`/api/automation/jobs/${j.id}/wake-plans`).set('Authorization','Bearer '+token).send({mode:'event_or_deadline',delaySeconds:3600,successPrompt:'resume original',failurePrompt:'check',timeoutPrompt:'rebind original',newConversation:false}).expect(201);
 const holder=target.createConversation(id(),'holder');const h=target.createJob(id(),holder.id,undefined,selection);target.updateJob(h.id,'running');
 const ext=target.workflows.external('source:'+owner.id,holder.user_id,'sync');
 const receipt={sourceWorkflowId:owner.id,sourceConversationId:c.id,wakePlanId:armed.body.wakePlan.id,eventUrl:armed.body.signal.url,eventToken:armed.body.signal.token};
 const coordinator=new WorkflowContinuations(target.sqlite);coordinator.bind(ext.id,receipt,'原来源任务',`https://source.example/?conversation=${c.id}`);
 assert.ok(!JSON.stringify(coordinator.info(ext.id)).includes(receipt.eventToken));
 let sends=0;
 const transport=(async(url,init)=>{
   sends++;const res=await request(source.app).post(new URL(String(url)).pathname).set('Authorization',String((init!.headers as Record<string,string>).authorization)).send(JSON.parse(String(init!.body)));
   if(sends===1)throw new Error('lost response after accepted');
   return new Response(JSON.stringify(res.body),{status:res.status});
 }) as typeof fetch;
 await coordinator.dispatch(transport);assert.equal(sends,0);
 // Completion without executor exit must not admit the external owner.
 const proof={kind:'artifact',summary:'done',functionalVerified:true,cleanupVerified:true,backgroundWorkFinished:true,checks:[{name:'checked',passed:true}]};
 target.workflows.requestClose(h.id,target.workflows.assertJob(h.id).revision,proof);target.finishJob(h.id,holder.id,'completed');assert.deepEqual(target.workflows.admitExternal(),[]);target.workflows.settled(h.id);target.workflows.admitExternal();
 source.db.finishJob(j.id,c.id,'completed');source.db.workflows.settled(j.id);
 await coordinator.dispatch(transport);assert.equal(coordinator.info(ext.id)!.state,'retry');
 const reopened=new AppDatabase(path.join(root,'target'),undefined,false);
 try {
   const restarted=new WorkflowContinuations(reopened.sqlite);restarted.retry(ext.id,holder.user_id);
   await Promise.all([restarted.dispatch(transport),coordinator.dispatch(transport)]);
   assert.equal(sends,2);assert.equal(restarted.info(ext.id)!.state,'delivered');
   restarted.bind(ext.id,receipt,'original',`https://source.example/?conversation=${c.id}`);await restarted.dispatch(transport);assert.equal(sends,2);
 }finally{reopened.close();}
 const pending=source.db.listPendingPrompts(c.id);assert.equal(pending.length,1);assert.equal(pending[0].agent_model,selection.model);assert.equal(pending[0].reasoning_effort,selection.reasoningEffort);
 const resumed=source.db.materializePendingPrompt(pending[0].id,id(),id())!;source.db.updateJob(resumed.id,'running');assert.equal(source.db.workflows.assertJob(resumed.id).id,owner.id);
});

test('stale/cancelled source and pause retain ownership, no replay or silent release; credentials remain private',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'external-failed-'));const db=new AppDatabase(root);t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
 const c=db.createConversation(id(),'owner'),sourceId=id();const ext=db.workflows.external('source:'+sourceId,c.user_id,'external');const cc=new WorkflowContinuations(db.sqlite),wake=id();
 const receipt={sourceWorkflowId:sourceId,sourceConversationId:c.id,wakePlanId:wake,eventUrl:`https://source.example/api/automation/wake-plans/${wake}/events`,eventToken:'a'.repeat(43)};
 cc.bind(ext.id,receipt,'owner',`https://source.example/?conversation=${c.id}`);
 assert.throws(()=>cc.bind(ext.id,{...receipt,eventUrl:'https://source.example/redirect'},'owner','https://source.example/'),/无效/);
 let count=0;const send=(async()=>{count++;return new Response(JSON.stringify({status:'stale',wakePlan:{state:'cancelled'}}));}) as typeof fetch;
 db.sqlite.prepare('UPDATE workflow_settings SET paused=1').run();await cc.dispatch(send);assert.equal(count,0);
 db.sqlite.prepare('UPDATE workflow_settings SET paused=0').run();await cc.dispatch(send);assert.equal(cc.info(ext.id)!.state,'recovery');assert.equal(db.workflows.get(ext.id)!.state,'active');await cc.dispatch(send);assert.equal(count,1);
 assert.throws(()=>cc.retry(ext.id,'other'),/尚未/);
 assert.ok(!JSON.stringify(cc.info(ext.id)).includes(receipt.eventToken));
});

test('continuation binding preserves the public base path and rejects an unrelated page',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'base-continuation-')),db=new AppDatabase(root);
 t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
 const c=db.createConversation(id(),'owner'),sourceId=id(),wake=id();
 const ext=db.workflows.external('source:'+sourceId,c.user_id,'external'),cc=new WorkflowContinuations(db.sqlite);
 const receipt={sourceWorkflowId:sourceId,sourceConversationId:c.id,wakePlanId:wake,eventUrl:`https://source.example/codex-web/api/automation/wake-plans/${wake}/events`,eventToken:'a'.repeat(43)};
 cc.bind(ext.id,receipt,'owner',`https://source.example/codex-web/?conversation=${c.id}`);
 assert.throws(()=>cc.bind(ext.id,receipt,'owner',`https://source.example/other/?conversation=${c.id}`),/无效/);
});
