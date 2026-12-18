import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installRecorder } from './fixtures/recorder.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const output = process.env.CWW_BROWSER_TEST_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), 'voice-queue-report-'));
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-queue-'));
const require = createRequire(repo + '/package.json');
const { createApp } = await import(repo + '/dist-server/server/app.js');
const { TranscriptionService } = await import(repo + '/dist-server/server/transcription.js');
const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache/ms-playwright');
const playwrightRoot = process.env.PLAYWRIGHT_MODULE_PATH || fs.readdirSync(cache + '/.links').map(n => fs.readFileSync(cache + '/.links/' + n, 'utf8').trim()).find(p => fs.existsSync(p + '/index.mjs'));
process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
const { chromium } = await import(playwrightRoot + '/index.mjs');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const gates = [];
const gateAt = index => gates[index] ??= deferred();
let attempt = 0;
TranscriptionService.prototype.transcribe = async () => {
  const current = attempt++;
  await gateAt(current).promise;
  if (current === 1) throw new Error('Controlled recognition failure');
  return 'recognized queue fixture ' + current;
};
const instance = createApp({ projectRoot: repo, dataRoot: root + '/data', tenantRoot: root + '/tenants', username: 'voice-queue-fixture', passwordHash: require('bcryptjs').hashSync('queue-test', 4), sessionSecret: 'queue-regression-secret-atleast32characters', queueAutoStart: false, basePath: '/codex-web', codexHome: root + '/codex-home', pythonRuntimeRoot: root + '/python', hostRootSocketPath: '', hostTenantRoot: '', hostKnowledgeRoot: '', personalMemoryApiKey: '', personalMemoryBaseUrl: '', dashscopeApiKey: '', dashscopeBaseUrl: '' });
const server = instance.app.listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const origin = 'http://127.0.0.1:' + server.address().port + '/codex-web';
const requestOrigin = new URL(origin).origin;
const report = { checks: [], pageErrors: [] };
const executionGate = deferred();
const executions = [];
// Exercise the real scheduler and running-state transition without cloud jobs.
instance.conversationTitles.generate = async () => 'Voice queue fixture';
instance.runner.run = async (jobId, conversationId) => {
  executions.push(jobId);
  await executionGate.promise;
  instance.db.finishJob(jobId, conversationId, 'completed');
};
let browser, page;
const deadline = setTimeout(() => { throw new Error('Voice queue regression timed out'); }, 120000);
try {
  browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ['--disable-dev-shm-usage'], args: ['--disable-gpu'], env: { ...process.env, HOME: root, TMPDIR: root } });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await installRecorder(context, Buffer.from('synthetic microphone fixture').toString('base64'));
  const login = await context.request.post(origin + '/api/auth/login', { data: { username: 'voice-queue-fixture', password: 'queue-test' } });
  assert.equal(login.status(), 200);
  const session = await login.json();
  const api = async (method, url, data) => {
    const r = await context.request.fetch(origin + '/api' + url, { method, headers: { Origin: requestOrigin, 'X-CSRF-Token': session.csrfToken }, ...(data === undefined ? {} : { data }) });
    assert.ok(r.ok(), url + ': ' + r.status()); return r.status() === 204 ? null : r.json();
  };
  const project = (await api('GET', '/projects')).projects.find(p => p.is_default);
  const conversation = (await api('POST', '/conversations', { projectId: project.id, reuseEmpty: false })).conversation;
  page = await context.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', e => report.pageErrors.push(String(e)));
  await page.goto(origin);
  const auth = await (await context.request.get(origin + '/api/auth/session')).json();
  await page.evaluate(({ account, project, id }) => {
    localStorage.setItem(`cww:account:${encodeURIComponent(account)}:selected-project`, project);
    localStorage.setItem(`cww:account:${encodeURIComponent(account)}:selected-conversation`, id);
  }, { account: auth.accountId, project: project.id, id: conversation.id });
  await page.reload();
  const composer = () => page.locator('.composer:visible');
  const queue = () => page.getByRole('region', { name: '待发送消息队列' });
  const bubble = id => page.locator(`.message.user[data-message-id="${id}"]`);
  const row = id => queue().locator(`[data-pending-prompt-id="${id}"]`);
  const record = async text => {
    await composer().locator('textarea').fill(text);
    await composer().getByRole('button', { name: '录音输入', exact: true }).click();
    const response = page.waitForResponse(r => r.url().endsWith('/voice-messages'));
    await composer().getByRole('button', { name: '发送语音', exact: true }).click();
    const ack = await response;
    assert.equal(ack.status(), 202);
    return (await ack.json()).pendingPrompt.id;
  };
  const clickAction = async (id, expectedTarget) => {
    assert.equal(await row(id).getByRole('button', { name: /插入/ }).count(), 0);
    const [ack] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith(id + '/steer')),
      row(id).getByRole('button', { name: '引导', exact: true }).click(),
    ]);
    assert.equal(ack.status(), 202);
    const body = ack.request().postDataJSON();
    assert.deepEqual(body, { action: 'steer', ...expectedTarget, expectedSteerVersion: 0 });
    assert.equal((await ack.json()).mode, 'deferred');
    await bubble(id).waitFor();
    assert.equal(await row(id).count(), 0);
    return body;
  };
  const imageNames = ['red-wide.png', 'blue-tall.png'];
  for (const [index, name] of imageNames.entries()) {
    const buffer = await require('sharp')({ create: { width: index ? 32 : 96, height: index ? 96 : 32,
      channels: 3, background: index ? 'blue' : 'red' } }).png().toBuffer();
    await composer().locator('input[type=file]').setInputFiles({ name, mimeType: 'image/png', buffer });
    await composer().getByRole('button', { name: '移除附件 ' + name, exact: true }).waitFor();
  }
  const first = await record('');
  const firstBubble = bubble(first);
  const paragraph = firstBubble.locator('.message-body > p');
  await paragraph.getByText('正在转录…', { exact: true }).waitFor();
  assert.ok(await paragraph.locator('[role=status] > svg.spin:first-child').isVisible());
  assert.match(await paragraph.evaluate(p => getComputedStyle(p).backgroundImage), /linear-gradient/);
  assert.equal(await queue().count(), 0);
  await page.reload(); await paragraph.getByText('正在转录…', { exact: true }).waitFor();
  const capture = () => firstBubble.evaluate(el => {
    const p = el.querySelector('.message-body > p');
    const cards = [...el.querySelectorAll('.file-grid > .file-card')];
    const box = node => {
      const rect = node.getBoundingClientRect();
      return [rect.x, rect.y - p.getBoundingClientRect().bottom, rect.width, rect.height];
    };
    return cards.map(card => ({ name: card.querySelector('strong').textContent,
      url: card.querySelector('a').href, src: card.querySelector('img').src, card: box(card), image: box(card.querySelector('img')) }));
  });
  await firstBubble.locator('.file-card img').evaluateAll(imgs => Promise.all(imgs.map(img => img.decode())));
  const nodes = await firstBubble.evaluateHandle(el => [el, el.querySelector('.message-body > p'), ...el.querySelectorAll('.file-grid, .file-card, .file-card img')]);
  const snapshots = [];
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const snapshot = await capture();
    assert.deepEqual(snapshot.map(card => card.name), imageNames);
    snapshots.push(snapshot);
  }
  // Both follow-ups are guided before any execution exists. A later
  // recognition may finish before the first one, including across a retry.
  const db = instance.db;
  const task = db.workflows.forConversation(conversation.id).id;
  const anchor = { targetPendingId: first, targetSlotAt: db.getPendingPrompt(first).voiceSubmission.slot_at };
  assert.ok(anchor.targetSlotAt);
  const current = () => db.listActiveJobsForConversation(conversation.id);
  const steerPath = id => '/conversations/' + conversation.id + '/pending-prompts/' + id + '/steer';
  const supplements = [];
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const id = await record('guide ' + width);
    await row(id).getByText('正在转录').waitFor();
    await page.screenshot({ path: output + '/pending-' + width + '.png' });
    const request = await clickAction(id, anchor);
    assert.equal((await api('POST', steerPath(id), request)).mode, 'deferred');
    assert.equal(db.getPendingPrompt(id).target_pending_id, first);
    assert.equal(current().length, 0);
    supplements.push(id);
  }
  gateAt(2).resolve(); gateAt(1).resolve();
  await bubble(supplements[0]).getByRole('button', { name: '重试识别' }).click();
  await bubble(supplements[0]).getByText('正在转录', { exact: false }).first().waitFor();
  gateAt(3).resolve();
  await bubble(supplements[1]).getByText('已转录，等待前序').waitFor();
  assert.equal(current().length, 0);
  gateAt(0).resolve(); await instance.waitForBackgroundTasks();
  await firstBubble.getByText('已转录，等待发送').waitFor();
  await paragraph.getByText('recognized queue fixture 0', { exact: true }).waitFor();
  const job = instance.db.materializePendingPrompt(first, crypto.randomUUID(), crypto.randomUUID());
  assert.equal(job.message_id, first);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await firstBubble.getByText('已排队').waitFor();
  assert.equal(await firstBubble.count(), 1);
  assert.ok(await nodes.evaluate(group => group.every(n => n.isConnected)));
  for (const [index, width] of [390, 1440].entries()) {
    await page.setViewportSize({ width, height: 900 });
    assert.deepEqual(await capture(), snapshots[index]);
  }
  report.checks.push('voice_only_content_with_two_pictures_same_bubble_nodes_links_and_geometry_on_mobile_and_desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  const deliveries = [];
  instance.runner.steer = async (jobId, text) => {
    assert.equal(jobId, job.id);
    deliveries.push(text);
    return crypto.randomUUID();
  };
  const queued = await record('queued guide');
  await clickAction(queued, {targetJobId: job.id});
  gateAt(4).resolve(); await instance.waitForBackgroundTasks();
  assert.equal(current().length, 1);
  assert.equal(deliveries.length, 0);
  await page.reload();
  await bubble(queued).getByText(/等待引导|等待前序/).waitFor();
  db.updateJob(job.id, 'running');
  db.updateConversation(conversation.id, { status: 'running' });
  await page.reload();
  await firstBubble.getByText('已派发，等待线程确认').waitFor();
  for (const id of [...supplements, queued]) await bubble(id).getByText('已引导').waitFor();
  assert.deepEqual(deliveries.map(s => s.split('\n')[0]), ['guide 360','guide 1440','queued guide']);
  assert.equal(db.workflows.assertJob(job.id).id, task);
  assert.equal(current().length, 1);
  report.checks.push('pending_and_queued_guides_bound_to_first_recording_after_retry_replay_and_reload');
  const ids = {};
  for (const key of ['C','A','B']) {
    ids[key] = await record('voice ' + key);
    await row(ids[key]).getByText('正在转录').waitFor();
  }
  for (const key of ['A','B','C']) await clickAction(ids[key], {targetJobId: job.id});
  gateAt(7).resolve(); gateAt(5).resolve();
  for (const key of ['B','C']) {
    await bubble(ids[key]).getByText('已转录，等待前序').waitFor();
    assert.match(await bubble(ids[key]).innerText(), /recognized queue fixture/);
  }
  assert.equal(deliveries.length, 3);
  const order = () => page.locator('.message.user').evaluateAll(items => items.map(el => el.dataset.messageId));
  assert.deepEqual((await order()).slice(-3), [ids.A,ids.B,ids.C]);
  const other = (await api('POST', '/conversations', { projectId: project.id, reuseEmpty: false })).conversation;
  await page.goto(origin + '/?conversation=' + other.id);
  await composer().waitFor(); assert.equal(await bubble(ids.A).count(), 0);
  gateAt(6).resolve(); await instance.waitForBackgroundTasks();
  assert.deepEqual(deliveries.slice(3).map(text => text.split('\n')[0]), ['voice A','voice B','voice C']);
  await page.goto(origin + '/?conversation=' + conversation.id);
  await page.reload();
  for (const id of Object.values(ids)) {
    await bubble(id).getByText('已引导').waitFor();
    assert.equal(await bubble(id).count(), 1);
  }
  assert.deepEqual((await order()).slice(-3), [ids.A,ids.B,ids.C]);
  const sizes = [[382,580],[382,618],[594,368],[594,406],[669,867],[669,902],[951,585],[951,620],[385,571],[385,609],[390,844],[402,874],[1440,900],[1280,800]];
  for (const [width,height] of sizes) {
    await page.setViewportSize({ width, height });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  report.checks.push('click_order_ABC_upload_CAB_completion_BCA_navigation_exactly_once_14_viewports');
  const sendText = async (cid, text) => {
    await composer().locator('textarea').fill(text);
    const response = page.waitForResponse(r => r.url().endsWith('/conversations/' + cid + '/messages') && r.request().method() === 'POST');
    await composer().getByRole('button', { name: '发送', exact: true }).click();
    const ack = await response;
    assert.equal(ack.status(), 202);
    const raw = ack.request().postDataBuffer();
    assert.ok(raw.toString().includes('name="requestId"'));
    const replay = await context.request.post(ack.url(), {headers: {Origin:origin,'X-CSRF-Token':session.csrfToken,
      'Content-Type':ack.request().headers()['content-type']},data:raw});
    assert.equal((await replay.json()).replay,true);
    return ack.json();
  };
  // A historical operation without a destination is rejected. An explicit
  // re-selection keeps the text and its file under the same running owner.
  await composer().locator('input[type=file]').setInputFiles({
    name:'follow-up.txt',mimeType:'text/plain',buffer:Buffer.from('attachment')
  });
  await composer().getByRole('button', { name: '移除附件 follow-up.txt' }).waitFor();
  const { pendingPrompt: note } = await sendText(conversation.id,'typed supplement');
  assert.equal(note.files.length, 1);
  const stale = await context.request.post(origin + '/api' + steerPath(note.id), {
    data: {targetJobId:null}, headers: {Origin:origin,'X-CSRF-Token':session.csrfToken}
  });
  assert.equal(stale.status(),409);
  assert.equal(current().length,1);
  await page.reload();
  const retry = row(note.id).getByRole('button',{name:'重新引导',exact:true});
  await retry.waitFor();
  assert.doesNotMatch(await row(note.id).innerText(), /插入/);
  const [retried] = await Promise.all([page.waitForResponse(r => r.url().endsWith(note.id + '/steer')), retry.click()]);
  assert.equal(retried.status(),202);
  assert.deepEqual(retried.request().postDataJSON(), {action:'steer',targetJobId:job.id,expectedSteerVersion:1});
  await bubble(note.id).getByText('已引导').waitFor();
  assert.equal(db.getFile(note.files[0].id).message_id,note.id);
  assert.equal(deliveries.length,7);
  assert.equal(current().length,1);
  report.checks.push('ambiguous_legacy_request_held_until_explicit_guide_text_attachment_preserved');
  const evidence = {kind:'artifact',summary:'isolated fixture',functionalVerified:true,cleanupVerified:true,
    backgroundWorkFinished:true,checks:[{name:'synthetic output',passed:true}]};
  const close = id => db.workflows.requestClose(id,db.workflows.assertJob(id).revision,evidence);
  const finish = id => { db.finishJob(id,conversation.id,'completed'); db.workflows.settled(id); };
  close(job.id);
  const ended = await record('during close');
  await clickAction(ended, {targetJobId: job.id});
  assert.equal(db.workflows.assertJob(job.id).state, 'active');
  assert.throws(() => close(job.id), /待发|转写|引导/);
  finish(job.id);
  gateAt(8).resolve(); await instance.waitForBackgroundTasks();
  await bubble(ended).getByText('已保留，等待本任务继续').waitFor();
  assert.equal(deliveries.length, 7);
  const resumed = db.materializePendingPrompt(ended, crypto.randomUUID(), crypto.randomUUID());
  assert.equal(db.workflows.forEntity('job', resumed.id).id, task);
  await page.reload();
  await bubble(ended).getByText('已保留，等待本任务继续').waitFor();
  assert.equal(await bubble(ended).count(), 1);
  db.updateJob(resumed.id, 'running');
  close(resumed.id);
  finish(resumed.id);
  assert.equal(db.workflows.get(task).state, 'completed');
  await page.reload();
  const { job: follow } = await sendText(conversation.id, 'follow-up');
  assert.equal(db.workflows.forEntity('job', follow.id).id, task);
  assert.equal(current().length, 1);
  assert.equal(db.listMessages(conversation.id).filter(m => m.content === 'follow-up').length, 1);
  // A stale phone asking to insert a recording must leave one reviewable
  // message. Its explicit retry is a guide to this task, including on reload.
  await page.setViewportSize({ width: 360, height: 720 });
  const legacy = await record('old phone');
  const declined = await context.request.post(origin + '/api' + steerPath(legacy), {
    data: {action:'insert',targetJobId:null}, headers: {Origin:origin,'X-CSRF-Token':session.csrfToken}
  });
  assert.equal(declined.status(), 409);
  gateAt(9).resolve(); await instance.waitForBackgroundTasks();
  await page.reload();
  const oldBubble = bubble(legacy);
  const recover = oldBubble.getByRole('button',{name:'重新引导',exact:true});
  await recover.waitFor();
  assert.doesNotMatch(await oldBubble.innerText(), /插入/);
  assert.equal(await oldBubble.getByRole('button',{name:'删除',exact:true}).count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: output + '/legacy-review-360.png' });
  const [guideAck] = await Promise.all([page.waitForResponse(r => r.url().endsWith(legacy + '/steer')), recover.click()]);
  assert.equal(guideAck.status(), 202);
  assert.deepEqual(guideAck.request().postDataJSON(), {action:'steer',targetJobId:follow.id,expectedSteerVersion:1});
  assert.equal(current().length, 1);
  const resumedDeliveries = [];
  instance.runner.steer = async (jobId, text) => { resumedDeliveries.push([jobId,text]); return crypto.randomUUID(); };
  db.updateJob(follow.id, 'running');
  await oldBubble.getByText('已引导').waitFor();
  assert.equal(resumedDeliveries.length, 1);
  assert.equal(resumedDeliveries[0][0], follow.id);
  assert.match(resumedDeliveries[0][1], /old phone\nrecognized queue fixture 9/);
  assert.equal(await oldBubble.count(), 1);
  report.checks.push('legacy_voice_held_until_explicit_review_then_guided_once_in_same_task_on_mobile');
  await page.goto(origin + '/?conversation=' + other.id);
  const { job: separate } = await sendText(other.id,'new task');
  assert.notEqual(db.workflows.forEntity('job', separate.id).id, task);
  assert.equal(db.listPendingPrompts(conversation.id).length, 0);
  report.checks.push('closing_and_followup_reuse_same_task_replay_dedup_new_conversation_has_other_task');
  assert.deepEqual(report.pageErrors, []); report.ok = true;
} catch (e) {
  report.error = String(e.stack); process.exitCode = 1;
  await page?.screenshot({ path: output + '/failure.png' }).catch(() => {});
} finally {
  clearTimeout(deadline); executionGate.resolve(); for (const gate of gates) gate?.resolve();
  await browser?.close(); instance.beginShutdown(); await instance.waitForBackgroundTasks();
  instance.remoteWorkers.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); instance.db.close();
  fs.rmSync(root, { recursive: true, force: true });
  fs.writeFileSync(output + '/result.json', JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
}
