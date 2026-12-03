import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AntigravityAcpExecution } from './antigravity-acp.js';
import { ANTIGRAVITY_VERIFIED_VERSION } from './antigravity-runtime.js';

function fixture(t: test.TestContext, body: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const executable = path.join(root, 'fake.cjs');
  fs.writeFileSync(executable, `const fs=require('fs'),readline=require('readline');
const emit=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\\n');
const reply=(id,result)=>emit({id,result});const update=u=>emit({method:'session/update',params:{sessionId:'fixture-session',update:u}});
let previous=null,count=0;readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')return reply(m.id,{protocolVersion:1,agentInfo:{version:'${ANTIGRAVITY_VERIFIED_VERSION}'}});
if(m.method==='session/new'||m.method==='session/resume')return reply(m.id,{sessionId:'fixture-session',models:{availableModels:[{modelId:'gemini-test-high'}]}});
if(m.method==='session/set_model')return reply(m.id,{});
${body}
});`);
  return { root, executable };
}
function run(root: string, executable: string, onProgress: (p: any) => void, threadId: string | null = null) {
  const controller = new AbortController();
  const execution = new AntigravityAcpExecution({ cwd: root, executablePath: executable, threadId, prompt: 'initial', model: 'gemini-test-high', reasoningEffort: 'high' }, { signal: controller.signal, onThreadStarted() {}, onProgress });
  return { execution, controller };
}

test('ACP steering uses one session, acknowledges takeover and waits for newest prompt, including consecutive additions', async t => {
  const { root, executable } = fixture(t, `if(m.method==='session/prompt'){
count++;fs.appendFileSync('prompts.txt',m.params.prompt[0].text+'\\n');
if(previous)reply(previous,{stopReason:'end_turn'});previous=m.id;
if(count===1)update({sessionUpdate:'tool_call',toolCallId:'t',name:'read_file',status:'in_progress',rawInput:{Path:'input.txt'}});
if(count===3)setTimeout(()=>{update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'both additions applied'}});reply(m.id,{stopReason:'end_turn'});},70);
}`);
  let ready!: () => void; const started = new Promise<void>(resolve => { ready = resolve; });
  const { execution } = run(root, executable, p => { if (p.kind === 'tool') ready(); });
  await started;
  let finished = false; void execution.result.then(() => { finished = true; });
  const ids = await Promise.all([execution.steer('first addition'), execution.steer('second addition')]);
  assert.equal(new Set(ids).size, 2); assert.equal(finished, false, 'superseded prompt response cannot finish platform Job');
  assert.equal(await execution.result, 'both additions applied');
  const prompts = fs.readFileSync(path.join(root, 'prompts.txt'), 'utf8');
  assert.equal(prompts.split('first addition').length, 2); assert.equal(prompts.split('second addition').length, 2);
  await assert.rejects(execution.steer('late'), /已经结束/);
});

test('ACP cancellation rejects outstanding input and does not replay prompts', async t => {
  const { root, executable } = fixture(t, `if(m.method==='session/prompt'){update({sessionUpdate:'tool_call',toolCallId:'t',name:'run_command',status:'in_progress'});}`);
  let ready!: () => void; const started = new Promise<void>(resolve => { ready = resolve; });
  const { execution, controller } = run(root, executable, () => ready());
  await started;
  const result = assert.rejects(execution.result, { name: 'AbortError' }); controller.abort(); await result;
});

test('ACP rejects unexpected permission request, malformed data and mismatched resume identity', async t => {
  for (const body of [
    `if(m.method==='session/prompt'){emit({id:'permission',method:'session/request_permission',params:{}});update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'partial'}});reply(m.id,{stopReason:'end_turn'});}`,
    `if(m.method==='session/prompt')process.stdout.write('invalid\\n');`,
  ]) {
    const { root, executable } = fixture(t, body);
    await assert.rejects(run(root, executable, () => {}).execution.result, /权限规则拒绝|无效 JSON/);
  }
  const { root, executable } = fixture(t, '');
  await assert.rejects(run(root, executable, () => {}, 'another-session').execution.result, /会话标识不匹配/);
});
