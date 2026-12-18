import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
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
const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || '/root/.cache/ms-playwright';
const playwrightRoot = process.env.PLAYWRIGHT_MODULE_PATH || fs.readdirSync(cache + '/.links').map(n => fs.readFileSync(cache + '/.links/' + n, 'utf8').trim()).find(p => fs.existsSync(p + '/index.mjs'));
process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
const { chromium } = await import(playwrightRoot + '/index.mjs');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const gates = [];
let attempt = 0;
TranscriptionService.prototype.transcribe = async () => {
  const current = attempt++;
  const gate = deferred(); gates.push(gate);
  await gate.promise;
  if (current === 1) throw new Error('Controlled recognition failure');
  return 'recognized queue fixture ' + current;
};
const instance = createApp({ projectRoot: repo, dataRoot: root + '/data', tenantRoot: root + '/tenants', username: 'voice-queue-fixture', passwordHash: require('bcryptjs').hashSync('queue-test', 4), sessionSecret: 'queue-regression-secret-atleast32characters', queueAutoStart: false, basePath: '/codex-web', codexHome: root + '/codex-home', pythonRuntimeRoot: root + '/python', hostRootSocketPath: '', hostTenantRoot: '', hostKnowledgeRoot: '', personalMemoryApiKey: '', personalMemoryBaseUrl: '', dashscopeApiKey: '', dashscopeBaseUrl: '' });
const server = instance.app.listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const origin = 'http://127.0.0.1:' + server.address().port + '/codex-web';
const requestOrigin = new URL(origin).origin;
const report = { checks: [], pageErrors: [] };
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
  // This scenario exercises promotion into the ordinary busy queue.
  instance.db.createJob(crypto.randomUUID(), conversation.id, null,
    { model: conversation.agent_model, reasoningEffort: conversation.reasoning_effort });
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
  const noChatMessage = async () => assert.equal(await page.locator('.message.user').count(), 0, 'queued voice must not appear as a chat message');
  for (const [index, width] of [[0, 1440], [1, 390]]) {
    await page.setViewportSize({ width, height: 900 });
    await composer().locator('textarea').fill('typed context ' + index);
    await composer().getByRole('button', { name: '录音输入', exact: true }).click();
    await composer().getByRole('button', { name: '停止录音并识别', exact: true }).click();
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll('.composer .send-button')].find(el => el.getBoundingClientRect().width);
      return button && !button.disabled;
    });
    assert.equal(await composer().locator('textarea').isEditable(), true);
    assert.equal(await composer().getByRole('button', { name: '录音输入', exact: true }).isEnabled(), true);
    const ack = page.waitForResponse(r => r.url().endsWith('/voice-messages'));
    await composer().getByRole('button', { name: '发送', exact: true }).click();
    assert.equal((await ack).status(), 202);
    await queue().getByText('正在转录', { exact: true }).waitFor();
    await composer().locator('textarea').fill('next message stays ' + index);
    const pending = (await api('GET', '/conversations/' + conversation.id)).pendingPrompts.at(-1);
    assert.equal(attempt, index + 1, 'handoff must reuse the original ASR');
    report.checks.push('send_while_recognizing_releases_composer_' + width);
    if (index === 0) {
      await page.reload();
      await queue().getByText('正在转录', { exact: true }).waitFor();
    }
    gates[index].resolve(); await instance.waitForBackgroundTasks();
    if (index === 1) {
      await queue().getByRole('button', { name: '重试识别', exact: true }).waitFor();
      await queue().getByRole('button', { name: '重试识别', exact: true }).click();
      await queue().getByText('正在转录', { exact: true }).waitFor();
      gates[2].resolve(); await instance.waitForBackgroundTasks();
      report.checks.push('promoted_failure_retries_in_same_queue_item');
    }
    await queue().getByText('typed context ' + index + '\nrecognized queue fixture ' + (index === 0 ? 0 : 2), { exact: true }).waitFor();
    assert.equal(await composer().locator('textarea').inputValue(), 'next message stays ' + index);
    assert.equal(await queue().locator('[data-pending-prompt-id="' + pending.id + '"]').count(), 1);
    await noChatMessage();
    report.checks.push('late_result_preserves_next_draft_and_one_queue_item_' + width);
    await queue().getByTitle('删除', { exact: true }).click();
    await queue().waitFor({ state: 'hidden' });
  }
  await composer().locator('textarea').fill('');
  await composer().locator('input[type="file"]').setInputFiles({ name: 'handoff-fixture.txt', mimeType: 'text/plain', buffer: Buffer.from('harmless attachment fixture') });
  await composer().getByRole('button', { name: '录音输入', exact: true }).click();
  await composer().getByRole('button', { name: '停止录音并识别', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.composer .send-button')].some(el => el.getBoundingClientRect().width && !el.disabled));
  const fileAck = page.waitForResponse(r => r.url().endsWith('/voice-messages'));
  await composer().getByRole('button', { name: '发送', exact: true }).click();
  assert.equal((await fileAck).status(), 202);
  await queue().getByText('正在转录', { exact: true }).waitFor();
  assert.equal((await api('GET', '/conversations/' + conversation.id)).pendingPrompts[0].files.length, 1);
  gates[3].resolve(); await instance.waitForBackgroundTasks();
  await queue().getByText('recognized queue fixture 3', { exact: true }).waitFor();
  await queue().getByTitle('删除', { exact: true }).click(); await queue().waitFor({ state: 'hidden' });
  report.checks.push('empty_text_with_attachment_can_send_during_recognition');
  await composer().locator('textarea').fill('direct voice');
  await composer().getByRole('button', { name: '录音输入', exact: true }).click();
  const directAck = page.waitForResponse(r => r.url().endsWith('/voice-messages'));
  await composer().getByRole('button', { name: '发送语音', exact: true }).click();
  assert.equal((await directAck).status(), 202);
  await queue().getByText('正在转录', { exact: true }).waitFor();
  gates[4].resolve(); await instance.waitForBackgroundTasks();
  await queue().getByText('direct voice\nrecognized queue fixture 4', { exact: true }).waitFor();
  report.checks.push('original_direct_voice_send_still_works');
  assert.deepEqual(report.pageErrors, []); report.ok = true;
} catch (e) {
  report.error = String(e.stack); process.exitCode = 1;
  await page?.screenshot({ path: output + '/failure.png' }).catch(() => {});
} finally {
  clearTimeout(deadline); for (const gate of gates) gate.resolve();
  await browser?.close(); instance.beginShutdown(); await instance.waitForBackgroundTasks();
  server.closeAllConnections(); await new Promise(r => server.close(r)); instance.db.close();
  fs.rmSync(root, { recursive: true, force: true });
  fs.writeFileSync(output + '/result.json', JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
}
