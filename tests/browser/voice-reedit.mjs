// Run against prebuilt dist and dist-server. All state belongs to this loopback
// fixture. The recorder, ASR completion times and final runner are controlled.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installRecorder } from './fixtures/recorder.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const { createApp } = await import(repo + '/dist-server/server/app.js');
const { TranscriptionService } = await import(repo + '/dist-server/server/transcription.js');
const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(os.homedir(), '.cache/ms-playwright');
const moduleRoot = process.env.PLAYWRIGHT_MODULE_PATH || fs.readdirSync(cache + '/.links')
  .map(n => fs.readFileSync(cache + '/.links/' + n, 'utf8').trim()).find(p => fs.existsSync(p + '/index.mjs'));
const { chromium } = await import(moduleRoot + '/index.mjs');
const output = process.env.CWW_BROWSER_TEST_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), 'voice-reedit-report-'));
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-reedit-'));
const report = { cases: [], pageErrors: 0, ok: false };
const original = '原有排队正文', extra = '第二次输入的新文字', separate = '保留在输入框的独立草稿';
const clips = ['第一段录音结果', '第二段录音结果'];
const expected = original + clips[0] + extra + clips[1];
const compact = value => value.replace(/\s/g, '');
const attachment = 'retained.txt';
const password = crypto.randomUUID();
const previousTranscribe = TranscriptionService.prototype.transcribe;
let browser;

async function scenario(width, height, mimeType, variant = 'queued') {
  const completeInEditor = variant === 'open';
  const name = width + '-' + variant;
  const result = { name, mimeType, step: 'setup', confirmations: [], progress: [], asrCalls: 0, deliveries: 0 };
  report.cases.push(result);
  const gates = clips.map(() => ({ started: Promise.withResolvers(), done: Promise.withResolvers() }));
  TranscriptionService.prototype.transcribe = async () => {
    const index = result.asrCalls++;
    assert.ok(gates[index], 'unexpected extra recognition');
    gates[index].started.resolve();
    await gates[index].done.promise;
    return clips[index];
  };
  const instance = createApp({ projectRoot: repo, dataRoot: path.join(root, name, 'data'),
    tenantRoot: path.join(root, name, 'tenants'), username: 'fixture-user',
    passwordHash: require('bcryptjs').hashSync(password, 4), sessionSecret: crypto.randomBytes(32).toString('hex'),
    queueAutoStart: false, basePath: "/codex-web" });
  const server = instance.app.listen(0, '127.0.0.1');
  const { db } = instance;
  let page, context;
  try {
    await new Promise(resolve => server.once('listening', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port + '/codex-web';
    context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 600, serviceWorkers: 'block' });
    await context.route('**/*', route => new URL(route.request().url()).origin === new URL(origin).origin ? route.continue() : route.abort());
    await installRecorder(context, Buffer.from('controlled voice recording').toString('base64'));
    const login = await context.request.post(origin + '/api/auth/login', { data: { username: 'fixture-user', password } });
    assert.equal(login.status(), 200);
    const session = await login.json();
    const projects = await (await context.request.get(origin + '/api/projects')).json();
    const project = projects.projects.find(p => p.is_default);
    const created = await context.request.post(origin + '/api/conversations', {
      headers: { Origin: new URL(origin).origin, 'X-CSRF-Token': session.csrfToken }, data: { projectId: project.id, reuseEmpty: false },
    });
    assert.ok(created.ok());
    const { conversation } = await created.json();
    const cid = conversation.id;
    const selection = { model: conversation.agent_model, reasoningEffort: conversation.reasoning_effort };
    const job = db.createJob(crypto.randomUUID(), cid, null, { ...selection, reasoningEffort: 'persistent' });
    db.updateJob(job.id, 'running');
    db.updateConversation(cid, { status: 'running' });
    const deliveries = [];
    instance.runner.steer = async (id, content) => {
      deliveries.push({ id, content }); result.deliveries++; return crypto.randomUUID();
    };
    const before = db.createPendingPrompt(crypto.randomUUID(), cid, '前一条', selection);
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', () => { report.pageErrors++; });
    await page.goto(origin + '/?conversation=' + cid);
    const composer = page.locator('.composer:visible');
    const area = composer.locator('textarea');
    const button = (scope, label) => scope.getByRole('button', { name: label, exact: true });
    const queue = page.getByRole('region', { name: '待发送消息队列' });
    const waitInput = value => page.waitForFunction(value => [...document.querySelectorAll('.composer textarea')]
      .some(el => el.getBoundingClientRect().width && !el.disabled && el.value === value), value);
    const post = async (suffix, action, status) => {
      const [response] = await Promise.all([page.waitForResponse(r => r.request().method() === 'POST' &&
        r.url() === origin + '/api/conversations/' + cid + suffix), action.click()]);
      assert.equal(response.status(), status, 'unexpected response during ' + result.step);
      return response.json();
    };
    result.step = 'seed queued text with attachment';
    await queue.getByText('前一条', { exact: true }).waitFor();
    await composer.locator('input[type=file]').setInputFiles({
      name: attachment, mimeType: 'text/plain', buffer: Buffer.from('controlled attachment'),
    });
    await button(composer, '移除附件 ' + attachment).waitFor();
    await area.fill(original);
    const { pendingPrompt: target } = await post('/messages', button(composer, '发送'), 202);
    assert.equal(target.files.length, 1);
    const file = target.files[0];
    const after = db.createPendingPrompt(crypto.randomUUID(), cid, '后一条', selection);
    const ids = [before.id, target.id, after.id];
    const route = '/pending-prompts/' + target.id;
    const row = queue.locator('[data-pending-prompt-id="' + target.id + '"]');
    const label = row.locator('.pending-queue-label');
    const status = row.getByRole('status');
    const started = async index => {
      let timer;
      try {
        await Promise.race([gates[index].started.promise, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('missing ASR invocation')), 8000);
        })]);
      } finally { clearTimeout(timer); }
    };
    const checkQueue = async () => {
      await row.waitFor();
      await row.getByText('1 个附件', { exact: true }).waitFor({ state: 'attached' });
      assert.deepEqual(await queue.locator('[data-pending-prompt-id]').evaluateAll(nodes =>
        nodes.map(node => node.dataset.pendingPromptId)), ids);
      assert.deepEqual(db.listPendingPrompts(cid).map(p => p.id), ids);
      const saved = db.getPendingPrompt(target.id);
      assert.equal(saved.position, target.position);
      assert.deepEqual(saved.files.map(f => [f.id, f.original_name]), [[file.id, attachment]]);
      assert.equal(await page.locator('.message.user').count(), 0);
      assert.equal(result.deliveries, 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    };
    await page.reload();
    // Keep the existing recorder fixture, varying only the reported container.
    // The edit endpoint checks that the filename matches that MIME type.
    await page.evaluate(container => {
      Object.defineProperty(window, 'MediaRecorder', {
        value: class extends MediaRecorder { mimeType = container; }, configurable: true,
      });
    }, mimeType);
    await checkQueue();
    const running = page.locator('.assistant.running .execution-label').first();
    await running.waitFor();
    const runningInfo=await running.evaluate(e=>({value:e.textContent,title:e.title,weight:getComputedStyle(e).fontWeight,size:getComputedStyle(e).fontSize}));
    assert.match(runningInfo.title,/persistent/);
    assert.equal(runningInfo.weight,"400"); result.label=runningInfo;
    await page.locator('.assistant.running .message-meta').first().screenshot({path:path.join(output,name+'-label.png')});
    if(variant!=="normal" && variant!=="slot") await area.fill(separate);

    const edit = async index => {
      result.step = index ? 'reopen while first recognition is held' : 'edit queued message';
      const { editingPrompt } = await post(route + '/edit', row.getByTitle('编辑', { exact: true }), 200);
      assert.equal(editingPrompt.id, target.id);
      await page.locator('.editing-pending-banner:visible').waitFor();
      await button(composer, '移除附件 ' + attachment).waitFor();
      await waitInput(original);
      await area.press('Control+End');
    };
    if (variant !== 'queued' && !completeInEditor) {
      const noLock = async()=>{
        await button(composer,'录音输入').waitFor();
        assert.ok(await area.isEditable());
      };
      const record = async () => {
        await noLock();
        await button(composer, '录音输入').click();
        await button(composer, '停止录音并识别').click();
        await noLock();
      };
      const filled=async value=>page.waitForFunction(value=>[...document.querySelectorAll('.composer textarea')]
            .some(el => el.getBoundingClientRect().width && !el.disabled && el.value.replace(/\s/g,'')===value),value);
      result.step = 'first dictation';
      if(variant==='slot'){
        db.updateJob(job.id,'completed');
        db.updateConversation(cid,{status:'idle'});
        for(const id of ids) db.deletePendingPrompt(id);
        await page.reload(); await waitInput('');
      }
      if (variant==='normal' || variant==='slot') await area.fill(original);
      else await edit(0);
      await record();
      await started(0);
      await area.press('Control+End');
      await page.keyboard.insertText('\n'+extra);
      await waitInput(original+'\n'+extra);
      if(variant==='slot'){
        result.step='confirm message without ASR';
        const {pendingPrompt}=await post('/voice-messages',button(composer,'发送'),202);
        await waitInput('');
        const slot=page.locator('.voice-slot[data-message-id="'+pendingPrompt.id+'"]');
        await slot.waitFor(); await slot.getByRole('button',{name:'编辑'}).click();
        await waitInput(original+'\n'+extra);
        await area.press('Control+End');
        await record();
        await post('/pending-prompts/'+pendingPrompt.id+'/voice-edit',button(composer,'确认编辑'),202);
        await waitInput('');
        await slot.getByRole('status').filter({hasText:/0\/2/}).waitFor();
        gates[0].done.resolve();await started(1);
        await slot.getByRole('status').filter({hasText:/1\/2/}).waitFor();
        gates[1].done.resolve();await instance.waitForBackgroundTasks();
        await page.waitForFunction(({expected,id})=>document.querySelector('.voice-slot[data-message-id="'+id+'"] p')?.textContent.replace(/\s/g,'')===expected,{expected,id:pendingPrompt.id});
        assert.equal(result.asrCalls,2);
        assert.equal(await slot.getByText(/正在转录/).count(),0);
        assert.equal(await area.inputValue(),''); result.step='complete';return;
      }
      result.step='append while transcribing';
      if (variant==='during'){
        await button(composer,'录音输入').click();
        gates[0].done.resolve();
        await button(composer,'停止录音并识别').click();
      } else await record();
      if (variant!=='during') await composer.locator('.voice-panel').filter({hasText:/0\/2/}).waitFor();
      if (variant !== 'during') assert.equal(result.asrCalls, 1);
      if (variant==='reload') {
        result.step='recover two unsent clips';
        await page.reload();
        await button(composer,'重试识别语音').click();
      }
      if (variant==='handoff' || variant==='normal') {
        const message=variant==='normal';
        result.step='promote before ASR';
        const {pendingPrompt}=await post(message?'/voice-messages':route+'/voice-edit',button(composer,message?'发送':'确认编辑'),202);
        if (!message) assert.equal(pendingPrompt.id,target.id);
        await waitInput(message?'':separate);
        assert.deepEqual(pendingPrompt.voiceSubmission.clipProgress,{completed:0,total:2});
        const posted=message?queue.locator('[data-pending-prompt-id="'+pendingPrompt.id+'"]'):row;
        await posted.getByRole('status').filter({hasText:/0\/2/}).waitFor();
        gates[0].done.resolve(); await started(1);
        await posted.getByRole('status').filter({hasText:/1\/2/}).waitFor();
        gates[1].done.resolve(); await instance.waitForBackgroundTasks();
        assert.equal(compact(db.getPendingPrompt(pendingPrompt.id).content),expected);
        await posted.getByText(/第一段录音结果/).first().waitFor();
        assert.equal(result.asrCalls,2);
        assert.equal(await posted.getByText(/正在转录/).count(),0);
        await waitInput(message?'':separate);
        result.step='complete';return;
      }
      result.step='complete locally in order';
      gates[0].done.resolve(); await started(1);
      await composer.locator('.voice-panel').filter({hasText:/1\/2/}).waitFor();
      await noLock();
      gates[1].done.resolve();
      await filled(expected);
      assert.equal(result.asrCalls,2);
      await page.locator('.composer:visible .voice-panel.transcribing').waitFor({state:'hidden'});
      await button(composer,'确认编辑').click();
      await waitInput(separate);
      await checkQueue();
      assert.equal(compact(db.getPendingPrompt(target.id).content),expected);
      result.step='guide to different effort';
      await post(route+'/steer',button(row,'引导'),202);
      await instance.waitForBackgroundTasks();
      assert.equal(result.deliveries,1);
      assert.equal(db.getJob(job.id).reasoning_effort,'persistent');
      assert.equal(deliveries[0].id,job.id);
      result.step='complete';
      return;
    }
    const record = async index => {
      result.step = 'manual stop and immediate confirm ' + (index + 1);
      await button(composer, '录音输入').click();
      await button(composer, '停止录音并识别').click();
      const start = Date.now();
      const response = await post(route + '/voice-edit', button(composer, '确认编辑'), 202);
      assert.equal(response.pendingPrompt?.id, target.id);
      await page.locator('.editing-pending-banner:visible').waitFor({ state: 'hidden' });
      await waitInput(separate);
      result.confirmations.push(Date.now() - start);
      await checkQueue();
    };
    const progress = async completed => {
      result.step = 'visible progress ' + completed + '/2';
      await status.filter({ hasText: new RegExp('正在转录.*' + completed + '\\s*/\\s*2') }).waitFor();
      assert.deepEqual(db.getPendingPrompt(target.id).voiceSubmission?.clipProgress, { total: 2, completed });
      await checkQueue();
      await row.screenshot({ path: path.join(output, name + '-' + completed + '-of-2.png') });
      result.progress.push(completed);
    };
    await edit(0);
    await record(0);
    await started(0);
    assert.equal(result.asrCalls, 1);
    await status.filter({ hasText: /正在转录/ }).waitFor();
    await edit(1);
    await page.keyboard.insertText('\n' + extra);
    await waitInput(original + '\n' + extra);
    if (completeInEditor) {
      result.step = 'first recognition completes during second edit';
      gates[0].done.resolve();
      await instance.waitForBackgroundTasks();
      await waitInput(original + '\n' + extra);
      assert.equal(db.listPendingPrompts(cid, 'editing')[0]?.id, target.id);
    }
    await record(1);
    if (!completeInEditor) {
      // Handing off an in-flight draft can start a second recognition.
      // Publication must still respect the two recording positions.
      await progress(0);
      await page.reload();
      await progress(0);
      await waitInput(separate);
      gates[0].done.resolve();
    }
    await started(1);
    await progress(1);
    assert.equal(result.asrCalls, 2);
    gates[1].done.resolve();
    await instance.waitForBackgroundTasks();
    result.step = 'ordered text and no remaining progress';
    await label.filter({ hasText: clips[1] }).waitFor();
    await status.waitFor({ state: 'hidden' });
    assert.equal(compact(await label.textContent()), expected);
    assert.equal(compact(db.getPendingPrompt(target.id).content), expected);
    assert.equal(db.getPendingPrompt(target.id).voiceSubmission?.clipProgress, undefined);
    await waitInput(separate);
    await checkQueue();
    await row.screenshot({ path: path.join(output, name + '-complete.png') });
    result.step = 'guide exactly once after two confirmations';
    await post(route + '/steer', button(row, '引导'), 202);
    const bubble = page.locator('.message.user[data-message-id="' + target.id + '"]');
    await instance.waitForBackgroundTasks();
    await bubble.getByText('已引导').waitFor();
    await page.reload();
    await bubble.waitFor();
    await waitInput(separate);
    assert.equal(await bubble.count(), 1);
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].id, job.id);
    assert.ok(compact(deliveries[0].content).startsWith(expected));
    assert.equal(db.getFile(file.id).message_id, target.id);
    assert.deepEqual(db.listPendingPrompts(cid).map(p => p.id), [before.id, after.id]);
    assert.deepEqual(db.listActiveJobsForConversation(cid).map(j => j.id), [job.id]);
    assert.equal(result.asrCalls, 2);
    result.step = 'historical selection stays with the final reply';
    const reply = {
      id:crypto.randomUUID(), conversation_id:cid, role:'assistant', content:'本条回复使用原执行参数。',
      created_at:new Date().toISOString(),
    };
    const payload = {message:reply,files:[]};
    db.stageJobFinalization(job.id,payload);
    db.markJobFilesReady(job.id,payload);
    db.finalizeJob(job.id,cid,payload);
    db.publishJobFinalization(job.id);
    db.addMessage({...reply,id:crypto.randomUUID(),content:'历史缺记录的消息',created_at:new Date(Date.now()+5).toISOString()});
    await page.reload();
    const entry=page.locator('.message.assistant[data-message-id="'+reply.id+'"]');
    const labelAfter=entry.locator('.execution-label');
    await labelAfter.waitFor();
    assert.equal(await labelAfter.getAttribute('title'),runningInfo.title);
    assert.equal(await labelAfter.evaluate(e=>getComputedStyle(e).fontWeight),'400');
    assert.equal(await page.locator('.assistant').filter({hasText:'历史缺记录的消息'}).locator('.execution-label').count(),0);
    assert.equal(await page.locator('.message.user .execution-label').count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth > innerWidth),false);
    await entry.locator('.message-meta').screenshot({path:path.join(output,name+'-reply.png')});
    result.reply = true;
    result.step = 'complete';
  } catch (error) {
    await page?.screenshot({ path: path.join(output, name + '-failure.png') }).catch(() => {});
    throw error;
  } finally {
    for (const gate of gates) gate.done.resolve();
    await context?.close();
    instance.beginShutdown();
    await instance.waitForBackgroundTasks();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
}

try {
  browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ['--disable-dev-shm-usage'], args: ['--disable-gpu'],
    env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, LANG: 'C.UTF-8' } });
  const cases = [
    [1440, 900, 'audio/webm;codecs=opus'], [375, 812, 'audio/mp4'], [390, 844, 'audio/wav', 'open'],
    [375, 812, 'audio/mp4', 'handoff'], [1440, 960, 'audio/webm', 'normal'],
    [390, 844, 'audio/wav', 'direct'], [430, 968, 'audio/mp4', 'during'],
    [360, 780, 'audio/webm', 'slot'], [414, 890, 'audio/webm', 'reload'],
  ];
  for (const args of cases) {
    try { await scenario(...args); }
    catch (error) { report.cases.at(-1).error = String(error.stack).split('\n').slice(0, 10); }
  }
  assert.ok(report.cases.every(item => !item.error), 'voice re-edit regression');
  assert.equal(report.pageErrors, 0);
  report.ok = true;
} catch (error) {
  report.error = String(error.stack).split('\n').slice(0, 12);
  process.exitCode = 1;
} finally {
  TranscriptionService.prototype.transcribe = previousTranscribe;
  await browser?.close();
  fs.rmSync(root, { recursive: true, force: true });
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report));
}
