// Real composer UI/API, with synthetic microphone input supplied by the caller.
// Production callers use the real transcription endpoint; only dedicated fixtures
// are written, and a future wake prevents any model job from starting.
export async function run({ context, origin, assert, audioBase64, expectedText, cleanupFixture, onCheck }) {
  const session = await (await context.request.get(`${origin}/api/auth/session`)).json();
  const headers = { 'x-csrf-token': session.csrfToken };
  const api = async (url, method = 'GET', data) => {
    const r = await context.request.fetch(`${origin}/api${url}`, { method, headers, data });
    assert.ok(r.ok(), `${method} ${url}: ${r.status()}`);
    return r.status() === 204 ? null : r.json();
  };
  const projects = await api('/projects');
  const projectId = projects.defaultProjectId || projects.projects[0]?.id;
  const checks = [];
  const normalized = (value) => value.replace(/\r\n/g, '\n');
  let nextViewportAt = 0;
  for (const width of [1440, 390]) {
    // Respect the real account's 10/minute speech endpoint limit. Each viewport
    // makes at most eight requests; never disable/bypass the production limiter.
    if (nextViewportAt > Date.now()) await new Promise((resolve) => setTimeout(resolve, nextViewportAt - Date.now()));
    nextViewportAt = Date.now() + 61000;
    const created = await api('/conversations', 'POST', { projectId, reuseEmpty: false });
    const id = created.conversation.id;
    const page = await context.newPage();
    const writes = [];
    page.setDefaultTimeout(25000);
    page.on('request', (r) => {
      if (r.url().includes(`/conversations/${id}/`) && r.method() !== 'GET') writes.push({ url: r.url(), method: r.method() });
    });
    const input = page.locator('.composer:visible textarea');
    const detail = () => api(`/conversations/${id}`);
    const idle = (text) => page.waitForFunction((value) => {
      const input = Array.from(document.querySelectorAll('.composer textarea')).find(el => el.getClientRects().length);
      return input && !input.disabled && input.value === value && !input.closest('.composer').querySelector('.voice-panel');
    }, text);
    const send = () => page.locator('.composer:visible .send-button').click();
    const edit = async () => {
      await page.locator('.pending-queue-actions button[title="编辑"]').first().click();
      await page.locator('.composer-wrap:visible .editing-pending-banner').waitFor();
      await page.waitForFunction(() => Array.from(document.querySelectorAll('.composer textarea')).some(el => el.getClientRects().length && !el.disabled));
    };
    const retry = page.getByRole('button', { name: '重试识别语音', exact: true });
    const record = async (endpoint = '/voice-edit', status = 202) => {
      await page.getByRole('button', { name: '录音输入', exact: true }).click();
      await page.locator('.voice-panel.recording:visible').waitFor();
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith(endpoint) && r.request().method() === 'POST', { timeout: 90000 }),
        endpoint === '/api/transcriptions' ? page.getByRole('button', { name: '停止录音并识别', exact: true }).click() : send(),
      ]);
      assert.equal(response.status(), status, endpoint + ' ' + (response.status() === status ? '' : (await response.json()).error));
      return response.json();
    };
    // HTTP 202 confirms durable submission. Wait separately for the actual result.
    const recognized = async (promptId, prefix) => {
      const until = Date.now() + 90000;
      while (Date.now() < until) {
        const d = await detail();
        const prompt = d.pendingPrompts.find((p) => p.id === promptId);
        const content = normalized(prompt?.content ?? '');
        if (!d.editingPrompt && content.startsWith(prefix + '\n') && content.slice(prefix.length).trim()) {
          if (expectedText) assert.equal(content, prefix + '\n' + expectedText);
          return d;
        }
        await page.waitForTimeout(250);
      }
      throw new Error('Queued speech was not inserted into the original prompt');
    };
    const noOrdinaryWrites = (since) => assert.ok(!writes.slice(since).some((r) => /\/(draft|messages)$/.test(r.url)), 'An edited voice prompt must never save/send an ordinary draft');
    const addCheck = (name) => { const check = `${width}: ${name}`; checks.push(check); onCheck?.(check); };
    try {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(({ accountId, projectId, id, audioBase64 }) => {
        const prefix = `cww:account:${encodeURIComponent(accountId)}:`;
        localStorage.setItem(prefix + 'selected-project', projectId);
        localStorage.setItem(prefix + 'selected-conversation', id);
        // Keep only this fixture's recording UUIDs for receipt cleanup. Reading
        // FormData here also works when browser request metadata omits file bodies.
        const set = FormData.prototype.set;
        FormData.prototype.set = function (name, value, ...args) {
          if (name === 'clientRecordingId' && typeof value === 'string') {
            const key = `voice-test-recordings:${id}`;
            const ids = JSON.parse(sessionStorage.getItem(key) || '[]');
            sessionStorage.setItem(key, JSON.stringify([...new Set([...ids, value])]));
          }
          return set.call(this, name, value, ...args);
        };
        // Exercise the application's MediaRecorder callbacks without a physical mic.
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => new MediaStream() });
        window.MediaRecorder = class {
          static isTypeSupported() { return false; }
          mimeType = 'audio/webm'; state = 'inactive';
          start() { this.state = 'recording'; }
          requestData() { this.ondataavailable?.({ data: new Blob([Uint8Array.from(atob(audioBase64), (c) => c.charCodeAt(0))], { type: this.mimeType }) }); }
          stop() { this.state = 'inactive'; this.onstop?.(); }
        };
      }, { accountId: session.accountId, projectId, id, audioBase64 });
      await api(`/conversations/${id}`, 'PATCH', { title: `Composer voice acceptance ${width}` });
      await api(`/conversations/${id}/wake-plans`, 'POST', { delaySeconds: 86400, label: 'Isolated voice edit check', prompt: 'Test fixture; deleted before execution.', newConversation: false, ...created.agentSelection });
      const seeded = await context.request.post(`${origin}/api/conversations/${id}/messages`, { headers, multipart: { message: 'original queued prompt' } });
      assert.ok(seeded.ok());
      await page.goto(origin);
      await idle('');
      await edit();
      await input.fill('edited with voice');
      let since = writes.length;
      const pid = (await detail()).editingPrompt.id;
      const receipt = await record();
      assert.equal(receipt.pendingPrompt.id, pid);
      await idle('');
      noOrdinaryWrites(since);
      let d = await recognized(pid, 'edited with voice');
      assert.equal(d.pendingPrompts.length, 1);
      assert.equal(d.composerDraft, null); assert.equal(d.editingPrompt, null);
      addCheck('record-and-send updates the existing queued prompt once and clears input');

      await edit(); await input.fill('stop before sending'); since = writes.length;
      const stopped = await record('/api/transcriptions', 200);
      const expected = `stop before sending\n${stopped.text}`;
      await idle(expected); assert.equal((await detail()).composerDraft, null);
      await send(); await idle(''); noOrdinaryWrites(since);
      addCheck('stop-to-text then manual send never creates an ordinary draft');

      await input.fill('independent ordinary draft'); await edit(); await input.fill('edit preserving draft');
      since = writes.length; await record(); await idle('independent ordinary draft');
      await recognized(pid, 'edit preserving draft');
      noOrdinaryWrites(since); assert.equal((await detail()).composerDraft.content, 'independent ordinary draft');
      addCheck('the ordinary draft saved before editing is preserved');
      await send(); await idle(''); assert.equal((await detail()).pendingPrompts.length, 2);
      addCheck('sending the restored ordinary draft does not reuse the edit transcription receipt');

      await edit(); await input.fill('retry edited voice'); since = writes.length;
      const pendingUrl = `${origin}/api/conversations/${id}/pending-prompts/${pid}/voice-edit`;
      const failUpload = () => page.route(pendingUrl, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Isolated edit failure' }) }), { times: 1 });
      await failUpload();
      await record('/voice-edit', 503);
      await retry.waitFor();
      assert.equal((await detail()).composerDraft, null);
      await retry.click(); await idle(''); noOrdinaryWrites(since);
      d = await recognized(pid, 'retry edited voice');
      assert.equal(d.pendingPrompts.length, 2);
      addCheck('failed edit retains text and retry updates once without a duplicate');

      // An ASR response must stay tied to the recording's original pending edit.
      await edit(); await input.fill('delayed edit voice');
      // Pause only response delivery. Request interception would also suppress the
      // browser's upload-complete event, leaving cancellation intentionally locked.
      await page.evaluate(() => {
        const send = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.send = function (body) {
          if (body instanceof FormData && body.has('clientRecordingId')) {
            XMLHttpRequest.prototype.send = send;
            const deliver = this.onload;
            this.onload = (event) => { window.releaseVoiceResult = () => deliver.call(this, event); };
          }
          return send.call(this, body);
        };
      });
      await record('/api/transcriptions', 200);
      await page.waitForFunction(() => Boolean(window.releaseVoiceResult));
      await page.locator('.composer-wrap:visible .editing-pending-banner button').click();
      await page.locator('.composer-wrap:visible .editing-pending-banner').waitFor({ state: 'hidden' });
      await page.evaluate(() => window.releaseVoiceResult());
      await idle('');
      assert.equal(await input.inputValue(), ''); assert.equal((await detail()).composerDraft, null);
      assert.equal((await detail()).pendingPrompts.length, 2);
      addCheck('late recognition after cancellation cannot overwrite the ordinary draft');
      await edit();
      await input.fill('recover voice edit');
      await failUpload();
      await record('/voice-edit', 503);
      await retry.waitFor();
      await page.reload(); await page.locator('.composer-wrap:visible .editing-pending-banner').waitFor();
      since = writes.length;
      const [recovered] = await Promise.all([page.waitForResponse((r) => r.url() === pendingUrl), retry.click()]);
      assert.equal(recovered.status(), 202);
      await idle(''); noOrdinaryWrites(since);
      d = await recognized(pid, 'recover voice edit');
      assert.equal(d.composerDraft, null);
      assert.equal(d.pendingPrompts.length, 2);
      addCheck('retained audio restores its pending edit identity after a page reload');

      await input.fill('ordinary voice');
      const ordinary = await record('/voice-messages');
      await idle('');
      d = await recognized(ordinary.pendingPrompt.id, 'ordinary voice');
      assert.equal(d.pendingPrompts.length, 3); assert.equal(d.composerDraft, null);
      await page.reload(); await idle(''); assert.equal((await detail()).activeJob, null);
      addCheck('ordinary voice sending and reload remain correct; no model job started');
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
      const recordingIds = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) || '[]'), `voice-test-recordings:${id}`);
      await page.close();
      await cleanupFixture?.({ conversationId: id, userId: session.accountId, recordingIds });
      await api(`/conversations/${id}`, 'DELETE');
    }
  }
  return checks;
}
