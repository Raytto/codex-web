import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { ReplyStatusLink } from '../src/reply-status-label.js';
import { parseReplyStatus, replyStatusDescription } from '../server/reply-status.js';
import { AppDatabase, LEGACY_USER_ID, type RemoteThreadSnapshotInput } from '../server/db.js';

const failure='[失败](#pp-status-failure)', success='[成功](#pp-status-success)', pending='[部分完成](#pp-status-pending)';
test('only the top-level leading label run controls the result; bounded deterministic conflict handling', () => {
  for (const [body, status] of [[success,'success'],[failure,'failure'],[pending,'pending'],
    [`${pending}\n\n- ${failure} 子项`,'pending'],[`${success} 回顾失败`,'success'],
    [`${success} ${pending} ${failure} 原因`,'failure'],['\uFEFF\n'+pending,'pending']] as const) assert.equal(parseReplyStatus(body),status);
  for (const body of [`> ${failure}`,`\`${failure}\``,`\`\`\`\n${failure}\n\`\`\``,`- ${failure}`,`    ${failure}`,
    `回顾：${failure}`,`正文\n\n${failure}`,`<div>${failure}</div>`, '[成功](#pp-status-failure)', '[失败](javascript:alert(1))', '[失败](#pp-status-failure "title")']) assert.equal(parseReplyStatus(body),null,body);
  assert.match(replyStatusDescription(null),/未识别结果/);
});

test('safe Markdown status link does not enable HTML or change code text', () => {
  const html=renderToStaticMarkup(React.createElement(ReactMarkdown,{components:{a:ReplyStatusLink},children:`${success}\n\n\`${failure}\`\n\n[文档](https://example.com "提示")\n\n<script>alert(1)</script>`}));
  assert.match(html,/class="reply-status reply-status-success"/);assert.doesNotMatch(html,/reply-status-failure|<script>/);assert.match(html,/title="提示"/);
});


function fixture(t:test.TestContext) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'reply-status-'));const db=new AppDatabase(root);
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});return db;
}

test('atomic finalization caches one final message, preserves unread anchor, ignores replay/late result, clears missing tag',t=>{
  const db=fixture(t);const c=db.createConversation(crypto.randomUUID(),'status');
  function finish(body:string,at:string) {
    const job=db.createJob(crypto.randomUUID(),c.id);db.updateJob(job.id,'running');
    const message={id:crypto.randomUUID(),conversation_id:c.id,role:'assistant' as const,content:body,created_at:at};
    const payload={message,files:[]};db.stageJobFinalization(job.id,payload);
    assert.equal(db.getConversation(c.id)?.latest_reply_message_id,null);
    db.markJobFilesReady(job.id,payload);db.finalizeJob(job.id,c.id,payload);db.finalizeJob(job.id,c.id,payload);db.publishJobFinalization(job.id);db.workflows.settled(job.id);
    return message;
  }
  const first=finish(failure,'2026-11-26T01:00:00Z');
  assert.equal(db.getConversation(c.id)?.latest_reply_status,'failure');
  // Subsequent finalizations have an existing cache; staging must leave it alone.
  const final=(body:string,at:string)=>{
    const job=db.createJob(crypto.randomUUID(),c.id);db.updateJob(job.id,'running');
    const message={id:crypto.randomUUID(),conversation_id:c.id,role:'assistant' as const,content:body,created_at:at};
    const payload={message,files:[]};db.stageJobFinalization(job.id,payload);db.markJobFilesReady(job.id,payload);db.finalizeJob(job.id,c.id,payload);db.publishJobFinalization(job.id);db.workflows.settled(job.id);return message;
  };
  const second=final(pending+'\n\n'+failure,'2026-11-26T02:00:00Z');
  assert.equal(db.getConversation(c.id)?.latest_reply_status,'pending');
  assert.equal(db.getConversation(c.id)?.unread_anchor_message_id,first.id);
  final(failure,'2026-11-26T01:30:00Z');assert.equal(db.getConversation(c.id)?.latest_reply_message_id,second.id);
  final(success,'2026-11-26T03:00:00Z');assert.equal(db.getConversation(c.id)?.latest_reply_status,'success');
  final('没有标签，回顾失败','2026-11-26T04:00:00Z');assert.equal(db.getConversation(c.id)?.latest_reply_status,null);
  assert.equal(db.listConversationPage(LEGACY_USER_ID).conversations[0].latest_reply_status,null);
  db.markConversationResultSeenForUser(c.id,LEGACY_USER_ID);assert.equal(db.getConversation(c.id)?.has_unread_result,0);
  assert.ok(db.getConversation(c.id)?.latest_reply_message_id);
});

test('remote running snapshot cannot update status; completed import, replay and out-of-order sync converge',t=>{
  const db=fixture(t);const p=db.createProject(crypto.randomUUID(),LEGACY_USER_ID,'qa','C:\\qa','remote:qa');
  const snapshot=(n:number,body:string,status:'idle'|'running'='idle'):RemoteThreadSnapshotInput=>({id:'native-status',name:'qa',createdAt:1,updatedAt:n,status,messages:[
    {turnId:'turn'+n,itemId:'user'+n,role:'user',content:'验收'+n,createdAt:new Date(n*1000).toISOString()},
    {turnId:'turn'+n,itemId:'final'+n,role:'assistant',content:body,createdAt:new Date(n*1000+1).toISOString()},
  ]});
  const sync=(s:RemoteThreadSnapshotInput)=>db.importRemoteThread(LEGACY_USER_ID,p.id,p.executor_id,s,{model:'example-model',reasoningEffort:'high'}).conversation;
  let c=sync(snapshot(10,failure,'running'));assert.equal(c.latest_reply_status,null);
  c=sync(snapshot(10,failure));assert.equal(c.latest_reply_status,'failure');
  const id=c.latest_reply_message_id;assert.equal(sync(snapshot(10,failure)).latest_reply_message_id,id);
  assert.equal(sync(snapshot(20,pending)).latest_reply_status,'pending');
  assert.equal(sync(snapshot(5,failure)).latest_reply_status,'pending');
  assert.equal(sync(snapshot(30,'无标签')).latest_reply_status,null);
});

