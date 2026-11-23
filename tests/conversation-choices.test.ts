import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { choicesForActivity, choiceMetadata } from '../remote-worker/src/conversation-choices.js';
import { ConversationChoiceReplies } from '../server/conversation-choices.js';
import { AppDatabase, LEGACY_USER_ID } from '../server/db.js';
import { summarizeAppServerItem } from '../server/app-server-turn.js';
const options=['app.example.com（沿用现有主域名，推荐）','app.exmaple.com（按这次写的拼写）'];
const event={kind:'update',label:'阶段反馈',detail:`请选择域名：\n\n- ${options[0]}\n- ${options[1]}`};
test('completed structured and explicit text choices preserve complete original text; reject ordinary/partial/code/quoted lists',()=>{
 assert.deepEqual(choicesForActivity(event)[0].options,options);
 for(const detail of ['工作清单：\n- a\n- b','请选择：\n- a','请选择：\n- a\n- b\n  continued','请选择：\n- [ ] a\n- [ ] b','```\n请选择：\n- a\n- b\n```','> 请选择：\n> - a\n> - b'])assert.deepEqual(choicesForActivity({...event,detail}),[]);
 assert.deepEqual(choicesForActivity({...event,kind:'tool'}),[]);
 assert.deepEqual(choicesForActivity({...event,...choiceMetadata({phase:'final_answer'})}),[]);
 const three={questions:[{title:'Pick',options:['a','b','c']}]};
 assert.deepEqual(choicesForActivity({...event,detail:'Need your preference',...choiceMetadata(three)})[0].options,['a','b','c']);
});
test('native async questions remain selectable despite final_answer phase; actual final and blocking replies do not',()=>{
 const title='你刚才用的是已有配置，还是新下载的配置？这能帮助确认来源。';
 const options=['已有配置','新下载的配置','不确定'];
 const text=title+'\n'+options.map(o=>'- '+o).join('\n');
 const item={type:'agentMessage',phase:'final_answer',delivery:'async',text,questions:[{title,options}]};
 const activity=summarizeAppServerItem(item,true) as Parameters<typeof choicesForActivity>[0];
 assert.equal(activity.detail,text);
 assert.deepEqual(choicesForActivity(activity).map(q=>q.options),[options]);
 for(const change of [{delivery:undefined},{delivery:'sync'},{isBlocking:true},{questions:[]}]) {
  const final=summarizeAppServerItem({...item,...change},true) as Parameters<typeof choicesForActivity>[0];
  assert.deepEqual(choicesForActivity(final),[]);
 }
 assert.equal(summarizeAppServerItem(item,false),null);
});
test('direct alternative questions support a complete text list without making ordinary reports clickable',()=>{
 const options=['已有配置','新下载的配置','不确定'];
 for(const title of ['你刚才用的是已有配置，还是新下载的配置？这能帮助确认来源。','您要用已有配置还是新下载的配置?']) {
  const detail=title+'\n'+options.map(o=>'- '+o).join('\n');
  const [question]=choicesForActivity({...event,detail});
  assert.deepEqual(question?.options,options);
  assert.equal(detail.slice(question.start,question.end),options.map(o=>'- '+o).join('\n'));
 }
 for(const title of ['你刚才用的是已有配置，还是新下载的配置。','连接故障是路由问题还是配置问题？','你要用已有配置还是新下载的配置？排查步骤如下：']) {
  assert.deepEqual(choicesForActivity({...event,detail:title+'\n- 检查连接\n- 检查配置'}),[]);
 }
});
test('one acknowledged user reply, unchanged events and queues, no late delivery or restart replay',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-choice-'));const db=new AppDatabase(root,undefined,false);
 try{
  let calls=0;const service=new ConversationChoiceReplies(db,async()=>{calls++;return 'turn-1';},()=>{});
  const c=db.createConversation(crypto.randomUUID(),'choice');const j=db.createJob(crypto.randomUUID(),c.id);
  db.sqlite.prepare("UPDATE jobs SET status='running',agent_model='gpt-test' WHERE id=?").run(j.id);
  const seq=db.appendEvent(j.id,'progress',event);const token=service.session(LEGACY_USER_ID,j.id).token;
  const input={token,seq,question:0,option:options[0]};
  const before=JSON.stringify(db.listEvents(j.id));
  const result=await Promise.all([service.reply(LEGACY_USER_ID,j.id,input),service.reply(LEGACY_USER_ID,j.id,input)]);
  assert.equal(calls,1);assert.equal(result[0].content,options[0]);assert.equal(result[0].id,result[1].id);
  for(let i=0;i<51;i++)db.addMessage({id:crypto.randomUUID(),conversation_id:c.id,role:'user',content:'ordinary reply '+i,created_at:new Date().toISOString()});
  assert.deepEqual(service.session(LEGACY_USER_ID,j.id).replies.map(reply=>({...reply})),[{id:result[0].id,content:options[0]}], 'ordinary steer receipt survives the chat message page window');
  assert.equal(JSON.stringify(db.listEvents(j.id)),before);assert.equal(db.sqlite.prepare('SELECT count(*) n FROM pending_prompts').get()!.n,0);
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM jobs').get()!.n,1);
  assert.throws(()=>new ConversationChoiceReplies(db,async()=>{calls++;return 'turn-1';},()=>{}).session(LEGACY_USER_ID,j.id));
  db.sqlite.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(j.id);
  await assert.rejects(service.reply(LEGACY_USER_ID,j.id,input));assert.equal(calls,1);
 }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});
test('unknown delivery is never sent twice; evicted feedback cannot submit',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pp-choice-'));const db=new AppDatabase(root,undefined,false);
 try{
  let calls=0;const service=new ConversationChoiceReplies(db,async()=>{calls++;throw new Error('timeout');},()=>{});
  const c=db.createConversation(crypto.randomUUID(),'choice');const j=db.createJob(crypto.randomUUID(),c.id);
  db.sqlite.prepare("UPDATE jobs SET status='running',agent_model='gpt-test' WHERE id=?").run(j.id);
  const seq=db.appendEvent(j.id,'progress',event);const token=service.session(LEGACY_USER_ID,j.id).token;
  const input={token,seq,question:0,option:options[0]};
  await assert.rejects(service.reply(LEGACY_USER_ID,j.id,input));await assert.rejects(service.reply(LEGACY_USER_ID,j.id,input));assert.equal(calls,1);
  const older=db.appendEvent(j.id,'progress',event);
  for(let i=0;i<60;i++)db.appendEvent(j.id,'progress',{kind:'update',label:'阶段反馈',detail:'ordinary '+i});
  await assert.rejects(service.reply(LEGACY_USER_ID,j.id,{...input,seq:older}));assert.equal(calls,1);
 }finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
});
