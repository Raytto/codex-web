import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppDatabase } from '../server/db.js';
import { currentFinalChoices, finalQuestionsFromText, sendFinalChoice, FinalChoiceExpired } from '../server/final-choices.js';
import { choiceMetadata } from '../remote-worker/src/conversation-choices.js';

const options = ['同意，继续制作', '驳回，保留草案'];
const title = '按这份方案生成报告吗？';
const finalText = title + '\n\n' + options.map(o => '- ' + o).join('\n');
test('a completed answer needs an explicit question and complete literal alternatives', () => {
  assert.deepEqual(finalQuestionsFromText(finalText), [{ title, options }]);
  assert.deepEqual(finalQuestionsFromText('请选择“同意，继续制作”或“驳回，保留草案”。')[0]?.options, options);
  assert.deepEqual(finalQuestionsFromText('你是否批准这次定稿？请选择 **批准** 或 **驳回**。'), [{title:'你是否批准这次定稿？',options:['批准','驳回']}]);
  assert.deepEqual(finalQuestionsFromText('你是否同意定稿？\n\n1. **同意**\n2. **驳回**')[0]?.options, ['同意','驳回']);
  assert.deepEqual(finalQuestionsFromText('请选择“A”、“B”或“C”。')[0]?.options, ['A','B','C']);
  assert.deepEqual(finalQuestionsFromText('这次讨论，你想用哪种形式？直接回复其中一个即可。\n\n- 圆桌\n- 分组')[0]?.options, ['圆桌','分组']);
  const dateQuestion = '你想选哪一天开会？';
  assert.deepEqual(finalQuestionsFromText(dateQuestion + '直接回复其中一个选项即可。\n\n- 周二\n- 周四'),
    [{ title: dateQuestion, options: ['周二', '周四'] }]);
  assert.deepEqual(finalQuestionsFromText(dateQuestion + '这是示例。\n\n- 周二\n- 周四'), []);
  for (const body of ['你有这些资料吗？\n- 身份证\n- 照片','请选择：\n- `代码甲`\n- `代码乙`','你要准备以下资料：\n- A\n- B','下一步建议：\n- A\n- B', '你愿意吗？', '例如：\n' + finalText,
    '```md\n' + finalText + '\n```', '> ' + finalText, finalText + '\n\n已按第一项完成。',
    '请选择以下步骤：\n- A\n- B', '请选择：\n- [ ] A\n- [ ] B']) assert.deepEqual(finalQuestionsFromText(body), [], body);
});

test('a final choice is bound to the latest result and one ordinary job, including after reload', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'final-choice-'));
  const db = new AppDatabase(root, undefined, false);
  try {
    const c = db.createConversation(randomUUID(), 'choice');
    const j = db.createJob(randomUUID(), c.id);
    const answer = { id: randomUUID(), conversation_id: c.id, role: 'assistant' as const, content: title, created_at: new Date().toISOString() };
    db.sqlite.prepare("UPDATE jobs SET status='running' WHERE id=?").run(j.id);
    const stage = (detail: string, metadata: Record<string, unknown>) => db.appendEvent(j.id, 'progress', { kind:'update', label:'阶段反馈', detail, ...metadata });
    const native = { title, options };
    const metadata = choiceMetadata({phase:'final_answer', questions:[native]});
    stage(title, metadata);
    const current = () => currentFinalChoices(db, db.getConversation(c.id)!);
    assert.equal(current(), null);
    db.stageJobFinalization(j.id, {message:answer,files:[]});
    db.markJobFilesReady(j.id, {message:answer,files:[]});
    db.finalizeJob(j.id, c.id, {message:answer,files:[]});
    db.publishJobFinalization(j.id);
    db.appendEvent(j.id, 'done', {status:'completed',messageId:answer.id});
    assert.deepEqual(current()?.questions, [native]);
    stage(title, choiceMetadata({phase:'final_answer',delivery:'async',questions:[native]}));
    assert.equal(current(),null);
    stage(title, choiceMetadata({phase:'final_answer'}));
    assert.deepEqual(current()?.questions,[native], 'the real final asks the same unresolved native question');
    stage(title, choiceMetadata({isBlocking:true}));
    assert.equal(current(),null);
    stage(title, metadata);
    const selection = { model: 'gpt-test', reasoningEffort:'low' };
    const input = { jobId:j.id,messageId:answer.id,question:0,option:options[1] };
    assert.throws(() => sendFinalChoice(db,c,selection,{...input,option:'同意'}), FinalChoiceExpired);
    const reply = sendFinalChoice(db,c,selection,input);
    assert.equal(reply.created,true);
    assert.equal(reply.message.content,options[1]);
    assert.equal(current(),null);
    assert.equal(sendFinalChoice(db,c,selection,input).message.id,reply.message.id);
    assert.throws(() => sendFinalChoice(db,c,selection,{...input,option:options[0]}),FinalChoiceExpired);
    assert.equal(db.listMessages(c.id).filter(m => m.role==='user').length,1);
    assert.equal(db.listActiveJobsForConversation(c.id).length,1);
  } finally { db.close(); fs.rmSync(root,{recursive:true,force:true}); }
});

test('only an unanswered native decision can be carried into a matching reformulated final', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'final-reformulation-'));
  const db = new AppDatabase(root, undefined, false);
  try {
    const c = db.createConversation(randomUUID(), 'reformulated');
    const j = db.createJob(randomUUID(), c.id);
    const context = '名册找不到「甲老师」，能查到「乙老师」。';
    const native = { title: context + '这份课程讲义要交给谁？', options: ['交给乙老师', '仍是甲老师，我补充代号'] };
    const confirm = context + '这份讲义是交给**乙老师**吗？如果仍是甲老师，请补充代号。';
    const answer = { id: randomUUID(), conversation_id: c.id, role: 'assistant' as const, content: confirm, created_at: new Date().toISOString() };
    db.sqlite.prepare("UPDATE jobs SET status='running' WHERE id=?").run(j.id);
    db.stageJobFinalization(j.id, {message:answer,files:[]});
    db.markJobFilesReady(j.id, {message:answer,files:[]});
    db.finalizeJob(j.id, c.id, {message:answer,files:[]});
    db.publishJobFinalization(j.id);
    db.appendEvent(j.id, 'done', {status:'completed',messageId:answer.id});
    const asyncMetadata = choiceMetadata({phase:'final_answer', delivery:'async',questions:[native]});
    const finalMetadata = choiceMetadata({phase:'final_answer'});
    function resolve(body: string, metadata = finalMetadata, prior = asyncMetadata) {
      db.appendEvent(j.id, 'progress', {kind:'update', label:'阶段反馈', detail:native.title, ...prior});
      db.appendEvent(j.id, 'progress', {kind:'update',label:'本机处理步骤完成',detail:'已生成《课堂练习》的预览。'});
      db.appendEvent(j.id, 'progress', {kind:'update', label:'阶段反馈', detail:body, ...metadata});
      db.sqlite.prepare('UPDATE messages SET content=? WHERE id=?').run(body,answer.id);
      return currentFinalChoices(db, db.getConversation(c.id)!);
    }
    const final = '[待你确认](#pp-status-pending) ' + confirm + '\n\n讲义附录已准备好，尚未分发。';
    assert.deepEqual(resolve(final)?.questions,[native]);
    assert.deepEqual(resolve(final.replace('是交给**乙老师**吗','是否交给乙老师'))?.questions,[native]);
    const format = { title: '这份课程讲义要采用哪种格式？', options: ['采用纸本','采用电子版'] };
    assert.deepEqual(resolve('这份课程讲义采用纸本，对吗？', finalMetadata,
      choiceMetadata({delivery:'async', questions:[format]}))?.questions,[format]);
    for (const body of [
      final.replace('这份讲义','这份课表'), final.replace('这份讲义','另一份讲义'),
      final.replace('是交给**乙老师**吗','是交给**丙老师**吗'), final.replace('仍是甲老师','仍是丁老师'), final.replace('仍是甲老师','仍是老师'),
      final.replace('名册找不到','新项目找不到'), final.replace('交给**乙老师**吗','由**乙老师**校对吗'),
      final.replace('尚未分发','此问题已撤回'), final.replace('尚未分发','已经处理'),
      final.replace('尚未分发','不需要你再确认'), final.replace('[待你确认](#pp-status-pending)','[成功](#pp-status-success)'),
      '[待你确认](#pp-status-pending) 讲义已经准备好。', final + '还有一个问题？',
      '例如：' + final, '> ' + final,
    ]) assert.equal(resolve(body),null,body);
    assert.equal(resolve(final,choiceMetadata({delivery:'async'})),null);
    assert.equal(resolve(final,finalMetadata,choiceMetadata({isBlocking:true,questions:[native]})),null);
    const lookup = '排班组查不到“旧代号”';
    const closed = {
      title: lookup + '，能查到云杉（spruce）。这份讲义是交给云杉吗？',
      options: ['是，交给云杉', '另有其人'],
    };
    const closedMeta = choiceMetadata({phase:'final_answer',delivery:'async',questions:[closed]});
    const confirmYesNo = lookup + '。请确认，是否交给 **云杉（spruce）**？\n\n讲义《课堂练习》已通过分发预览，尚未分发。';
    const closedResult = (text: string) => resolve(text,finalMetadata,closedMeta);
    assert.deepEqual(closedResult(confirmYesNo)?.questions,[closed]);
    assert.deepEqual(closedResult(confirmYesNo.replace(' **云杉（spruce）**','云杉'))?.questions,[closed]);
    assert.deepEqual(closedResult('这份讲义是否交给云杉？')?.questions,[closed]);
    for (const changed of [
      confirmYesNo.replace('是否交给','是否通知'), confirmYesNo.replace('是否交给','这份海报是否交给'),
      confirmYesNo.replace('云杉（spruce）','松柏（spruce）'), confirmYesNo.replace('（spruce）','（other）'),
      confirmYesNo.replace('课堂练习','练习'), confirmYesNo.replace('课堂练习','课堂测验'), confirmYesNo.replace('讲义《','海报《'), confirmYesNo.replace(lookup,'另一个排班组'),
      confirmYesNo.replace('尚未分发','此事已撤回'), confirmYesNo.replace('尚未分发','已交给他'),
      confirmYesNo.split('\n')[0], '请确认，是否交给云杉？', '这份讲义已交给云杉。',
    ]) assert.equal(closedResult(changed),null,changed);
    const named = {...closed, title:closed.title.replace('这份讲义','这份讲义《课堂练习》')};
    const namedMeta = choiceMetadata({delivery:'async',questions:[named]});
    assert.equal(resolve(confirmYesNo.replace('课堂练习','单元测验'),finalMetadata,namedMeta),null);
    const otherName = {...closed,title:closed.title.replace('能查到云杉','能查到白云杉')};
    assert.equal(resolve(confirmYesNo,finalMetadata,choiceMetadata({delivery:'async',questions:[otherName]})),null);
    // A normal user response arriving after the native question consumes it,
    // even if a later final message paraphrases the same decision.
    const result = closedResult(confirmYesNo);
    assert.ok(result);
    const stamp = db.sqlite.prepare("SELECT created_at FROM job_events WHERE job_id=? AND json_extract(payload,'$.questions') IS NOT NULL ORDER BY seq DESC LIMIT 1").get(j.id)!.created_at;
    db.sqlite.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES(?,?, 'user',?,?)").run(randomUUID(),c.id,native.options[0],String(stamp));
    db.sqlite.prepare("UPDATE messages SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 second') WHERE id=?").run(answer.id);
    assert.equal(currentFinalChoices(db,db.getConversation(c.id)!),null);
  } finally { db.close(); fs.rmSync(root,{recursive:true,force:true}); }
});

test('explicit native question binding survives progress and final paraphrases with an immutable message receipt', async () => {
  const { readFinalChoiceBinding } = await import('../server/final-choice-binding.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bound-choice-'));
  const db = new AppDatabase(root, undefined, false);
  try {
    const c = db.createConversation(randomUUID(), 'choice');
    const job = db.createJob(randomUUID(), c.id);
    const body = '[待你确认](#pp-status-pending) 确认是交给她吗？\n\n草稿已经准备好了。';
    const read = (directive: object) => readFinalChoiceBinding(db, job.id, c.id, body + '\n<!-- pp-choice ' + job.id + ' ' + JSON.stringify(directive) + ' -->');
    const ask = (q: string) => db.appendEvent(job.id, 'progress', {kind:'update', label:'阶段反馈', questions:[{title:q,options}], finalChoiceEligible:false});
    ask('将另一个事项交给乙吗？');
    const seq = ask(title);
    db.appendEvent(job.id, 'progress', {kind:'update', label:'阶段反馈', detail:'继续准备预览'});
    assert.equal(read({state:'pending',title:'将另一个事项交给乙吗？'}).binding?.state, 'superseded');
    assert.equal(read({state:'withdrawn'}).binding?.state, 'withdrawn');
    assert.equal(read({state:'new',title:'任选多选项',options}).binding?.state, 'withdrawn');
    assert.deepEqual(read({state:'new',title,options}).binding?.question, {title, options});
    const result = read({state:'pending',title});
    assert.equal(result.binding?.sourceSeq,seq);
    assert.equal(result.content,body);
    const payload = {message:{ id:randomUUID(), conversation_id:c.id,role:'assistant' as const, content:body,created_at:new Date().toISOString()}, files:[],finalChoice:result.binding};
    db.sqlite.prepare("UPDATE jobs SET status='running' WHERE id=?").run(job.id);
    db.stageJobFinalization(job.id,payload); db.markJobFilesReady(job.id,payload); db.finalizeJob(job.id,c.id,payload); db.publishJobFinalization(job.id);
    assert.deepEqual(currentFinalChoices(db,db.getConversation(c.id)!)?.questions,[{title,options}]);
    db.addMessage({id:randomUUID(),conversation_id:c.id,role:'user',content:'我另有安排',created_at:new Date().toISOString()});
    assert.equal(read({state:'pending',title}).binding?.state,'answered');
    ask(title);
    assert.equal(read({state:'pending',title}).binding?.state,'superseded');
    assert.equal(currentFinalChoices(db,db.getConversation(c.id)!),null);
  } finally { db.close(); fs.rmSync(root,{recursive:true,force:true}); }
});
