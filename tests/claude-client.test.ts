import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { startClaudeTurn } from '../server/claude-client.js';
import { ClaudeProgress, claudeFailureMessage } from '../server/claude-progress.js';
import { AppDatabase, LEGACY_USER_ID } from '../server/db.js';
import { deliverClaudeSteer } from '../server/claude-steering-delivery.js';

function fixture(t: test.TestContext, overrides: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-protocol-'));
  const events: any[] = [], inputs: any[] = [];
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new Writable({
    write(chunk, _encoding, callback) { inputs.push(JSON.parse(String(chunk))); callback(); },
  }) });
  const controller = new AbortController();
  let stopped = 0, closed = false, config = '', args: string[] = [];
  const close = (code = 0) => { if (!closed) { closed = true; child.stdout.end(); child.stderr.end(); child.emit('close', code); } };
  const execution = startClaudeTurn({ runtime: { home: root, executable: '/fixture/claude', accountId: 'fixture' }, cwd: root,
    threadId: null, model: 'claude:sonnet', reasoningEffort: 'high', prompt: 'initial', instructions: 'fixture', ...overrides }, {
    signal: controller.signal, onThreadStarted() {}, onProgress: e => events.push(e),
  }, { spawn(nativeArgs, options) { args = nativeArgs; config = options.readonly!.at(-1)!; return child; }, stop() { stopped++; close(1); } });
  void execution.result.catch(() => undefined);
  const session = randomUUID();
  const send = (event: Record<string, unknown>) => child.stdout.write(JSON.stringify({ session_id: session, ...event }) + '\n');
  const init = () => send({ type: 'system', subtype: 'init' });
  const finish = (ids = inputs.map(i => i.uuid), answer = 'done', extra = {}) => send({ type: 'result', subtype: 'success', is_error: false, user_message_uuids: ids, queued_turn_count: 0, result: answer, ...extra });
  t.after(async () => { if (!closed) execution.interrupt(); await execution.result.catch(() => undefined); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, events, inputs, child, execution, controller, send, init, finish, close, args: () => args, config: () => config, stopped: () => stopped };
}

test('native guidance uses human next-boundary input, distinguishes submission/receipt, and accepts trailing lifecycle events', async t => {
  const f = fixture(t); f.init();
  assert.ok(f.args().includes('--replay-user-messages'));
  const uuid = await f.execution.steer('adjust');
  assert.equal(f.inputs.length, 2);
  assert.equal(f.inputs[1].uuid, uuid);
  assert.equal(f.inputs[1].priority, 'next');
  assert.deepEqual(f.inputs[1].origin, { kind: 'human' });
  assert.equal(f.inputs[1].client_composed, true);
  assert.ok(f.events.some(e => e.label?.includes('将会') || e.label?.includes('将在当前工具')));
  assert.ok(!f.events.some(e => e.label?.includes('已接收补充')));
  f.send({ type: 'user', uuid, isReplay: true, message: { role: 'user', content: 'adjust' } });
  f.send({ type: 'user', uuid, isReplay: true, message: { role: 'user', content: 'adjust' } });
  assert.equal(f.events.filter(e => e.label?.includes('已接收补充')).length, 1);
  f.finish(undefined, 'adjusted');
  f.send({ type: 'command_lifecycle', subtype: 'after_query' });
  f.close();
  assert.equal(await f.execution.result, 'adjusted');
  assert.equal(f.stopped(), 0);
  assert.equal(fs.existsSync(f.config()), false);
  await assert.rejects(f.execution.steer('late'), /已经结束/);
});

test('a first result cannot close stdin or complete while another sent input is pending', async t => {
  const f = fixture(t); f.init(); const uuid = await f.execution.steer('next');
  f.finish([f.inputs[0].uuid], 'first', { queued_turn_count: 1 });
  assert.equal(f.child.stdin.writableEnded, false);
  f.send({ type: 'system', subtype: 'status', status: null });
  f.finish([uuid], 'second'); f.close();
  assert.equal(await f.execution.result, 'second');
});

test('lost native connection never succeeds with an uncovered guidance input or automatically replays it', async t => {
  const f = fixture(t); f.init(); await f.execution.steer('only once');
  f.finish([f.inputs[0].uuid]); f.close();
  await assert.rejects(f.execution.result, /未完整成功/);
  assert.equal(f.inputs.length, 2);
});

test('unknown input coverage, changed session and unfinished background work fail closed', async t => {
  for (const mode of ['coverage', 'session', 'background']) {
    await t.test(mode, async t => {
      const f = fixture(t); f.init();
      if (mode === 'coverage') f.finish([randomUUID()]);
      if (mode === 'session') f.send({ type: 'result', session_id: randomUUID(), subtype: 'success', result: 'wrong' });
      if (mode === 'background') { f.send({ type: 'system', subtype: 'task_started', task_id: 'owned-task' }); f.finish(); }
      await assert.rejects(f.execution.result, /输入范围|身份不一致|后台操作/);
      assert.ok(f.stopped() > 0);
    });
  }
});

test('public stages, plan completion, native heartbeats and compaction omit all thinking/signature/auth payloads', () => {
  const events: any[] = [], p = new ClaudeProgress(e => events.push(e));
  const accept = (e: Record<string, unknown>) => p.accept(e);
  accept({ type: 'stream_event', event: { type: 'message_start' } });
  accept({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'PRIVATE-THOUGHT' } } });
  accept({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'PRIVATE-SIGNATURE' } } });
  accept({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '我会先核对文件，再写入结果。' } } });
  accept({ type: 'assistant', uuid: 'preamble', message: { content: [{ type: 'text', text: '我会先核对文件，再写入结果。' }] } });
  accept({ type: 'system', subtype: 'status', status: null });
  const tool = { type: 'assistant', uuid: 'tool', message: { content: [{ type: 'tool_use', id: 't1', name: 'TodoWrite', input: { todos: [{ content: '核对文件', status: 'completed' }, { content: '写入结果', status: 'in_progress' }] } }] } };
  accept(tool); accept(tool);
  accept({ type: 'tool_progress', tool_use_id: 't1', elapsed_time_seconds: 32.8 });
  accept({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'PRIVATE-TOOL-OUTPUT' }] } });
  accept({ type: 'system', subtype: 'status', status: 'compacting' });
  accept({ type: 'system', subtype: 'compact_boundary' });
  accept({ type: 'auth_status', isAuthenticating: true, output: ['PRIVATE-OAUTH-URL'] });
  assert.deepEqual(events.filter(e => e.kind === 'update').map(e => e.detail), ['我会先核对文件，再写入结果。', 'Claude 已完成上下文整理，将继续当前会话。']);
  assert.deepEqual(events.find(e => e.kind === 'todo').items, [{ text: '核对文件', completed: true }, { text: '写入结果', completed: false }]);
  assert.ok(events.some(e => e.label?.includes('32 秒')));
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE-/);
});

test('startup directory refusal and native API failures are actionable without raw credentials or paths', async t => {
  const f = fixture(t);
  f.child.stderr.write("bwrap: Can't find source path /private/tenant: Permission denied https://secret.test/?token=private-value");
  f.close(78);
  await assert.rejects(f.execution.result, error => { assert.match(String(error), /工作目录/); assert.doesNotMatch(String(error), /tenant|secret.test|private-value/); return true; });
  assert.match(claudeFailureMessage('', null, 'authentication_failed'), /重新授权/);
  assert.match(claudeFailureMessage('', null, 'rate_limit'), /用量/);
});

test('native Task tools render only confirmed creates/updates, survive TaskList hydration and discard failed changes', () => {
  const events: any[] = [], p = new ClaudeProgress(e => events.push(e));
  let sequence = 0;
  const call = (name: string, input: unknown, result: unknown, failed = false) => {
    const id = String(++sequence);
    p.accept({ type: 'assistant', uuid: id, message: { content: [{ type: 'tool_use', id, name, input }] } });
    p.accept({ type: 'user', tool_use_result: result, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: failed }] } });
  };
  call('TaskCreate', { subject: '读取资料' }, { task: { id: '1', subject: '读取资料' } });
  call('TaskUpdate', { taskId: '1', status: 'completed' }, {}, true);
  assert.deepEqual(events.filter(e => e.kind === 'todo').at(-1).items, [{ text: '读取资料', completed: false }]);
  call('TaskUpdate', { task_id: '1', status: 'completed' }, { success: true });
  assert.deepEqual(events.filter(e => e.kind === 'todo').at(-1).items, [{ text: '读取资料', completed: true }]);
  call('TaskList', {}, { tasks: [{ id: '2', subject: '恢复的计划', status: 'in_progress' }] });
  assert.deepEqual(events.filter(e => e.kind === 'todo').at(-1).items, [{ text: '恢复的计划', completed: false }]);
  call('TaskUpdate', { id: '2', status: 'deleted' }, { success: true });
  assert.deepEqual(events.filter(e => e.kind === 'todo').at(-1).items, []);
});

test('native images use content blocks and cannot read outside current authorized roots', async t => {
  const f = fixture(t); f.init();
  const image = path.join(f.root, 'fixture.png'); fs.writeFileSync(image, Buffer.from('fixture-image'));
  await f.execution.steer('see image', [image]);
  assert.equal(f.inputs[1].message.content[1].source.media_type, 'image/png');
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-other-'));
  try {
    fs.writeFileSync(path.join(other, 'other.png'), 'private');
    await assert.rejects(f.execution.steer('forbidden', [path.join(other, 'other.png')]), /授权目录/);
    assert.equal(f.inputs.length, 2);
  } finally { fs.rmSync(other, { recursive: true, force: true }); }
  f.finish(); f.close(); await f.execution.result;
});

test('abort settles the job only after its owned process exits and removes temporary MCP configuration', async t => {
  const f = fixture(t); f.init(); f.controller.abort();
  await assert.rejects(f.execution.result, /任务已停止/);
  assert.equal(fs.existsSync(f.config()), false);
  assert.equal(f.inputs.length, 1);
});

test('Claude queue claim prevents duplicate delivery, transfers attachments once, and retains uncertain input as durable draft', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-delivery-'));
  let db = new AppDatabase(root, undefined, false);
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const selection = { model: 'claude:sonnet', reasoningEffort: 'high' };
  const c = db.createConversation(randomUUID(), 'test', selection, LEGACY_USER_ID);
  const job = db.createJob(randomUUID(), c.id, undefined, selection);
  const pending = db.createPendingPrompt(randomUUID(), c.id, 'guide', selection);
  let release!: (id: string) => void, sent = 0;
  const delivery = deliverClaudeSteer(db, pending, job.id, () => { sent++; return new Promise(resolve => { release = resolve; }); });
  assert.equal(db.getPendingPrompt(pending.id)?.status, 'editing');
  assert.equal(db.materializePendingPrompt(pending.id, randomUUID(), randomUUID()), undefined);
  await assert.rejects(deliverClaudeSteer(db, pending, job.id, async () => { sent++; return 'duplicate'; }), /队列已经变化/);
  release('native-input');
  const delivered = await delivery;
  assert.equal(sent, 1); assert.equal(delivered.message.content, 'guide');
  assert.equal(db.getPendingPrompt(pending.id), undefined);
  const uncertain = db.createPendingPrompt(randomUUID(), c.id, 'do once', selection);
  await assert.rejects(deliverClaudeSteer(db, uncertain, job.id, async () => { throw new Error('connection lost'); }), /保留为草稿/);
  db.close(); db = new AppDatabase(root, undefined, false);
  assert.equal(db.getPendingPrompt(uncertain.id)?.status, 'editing');
  assert.equal(db.materializePendingPrompt(uncertain.id, randomUUID(), randomUUID()), undefined);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});
