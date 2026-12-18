// Focused browser regression. The real recorder hook, XHR, IndexedDB, recovery
// controls and CSS run against a loopback fixture with synthetic audio only.
import assert from "node:assert/strict";
import fs from "node:fs";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { installRecorder } from "./fixtures/recorder.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "voice-retry-"));
const out = process.env.CWW_BROWSER_TEST_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), "voice-retry-report-"));
fs.mkdirSync(out, { recursive: true });
const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache/ms-playwright');
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH || fs.readdirSync(cache + "/.links")
  .map(n => fs.readFileSync(cache + "/.links/" + n, "utf8").trim()).find(p => fs.existsSync(p + "/index.mjs"));
process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
const { chromium } = await import(modulePath + "/index.mjs");
const assets = await build({
  entryPoints: [fileURLToPath(new URL("./fixtures/voice-retry.tsx", import.meta.url))],
  bundle: true, write: false, outdir: root, jsx: "automatic", platform: "browser", define: { "process.env.NODE_ENV": '"test"' },
});
const issues = [], transcriptions = [], queue = [], retries = [], reports = [];
const events = new EventEmitter();
let stage = "waiting", available = ["openai", "dashscope"], gets = 0, settingsReads = 0, replays = 0;
const reply = (res, value, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'" });
      return res.end('<!DOCTYPE html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/voice-retry.css"><div id="root"></div><script src="/voice-retry.js"></script>');
    }
    const asset = assets.outputFiles.find(file => "/" + path.basename(file.path) === url.pathname);
    if (asset) {
      res.writeHead(200, { "Content-Type": asset.path.endsWith(".css") ? "text/css" : "text/javascript" });
      return res.end(asset.contents);
    }
    if (url.pathname === "/api/user-settings/transcription-provider") {
      assert.equal(req.method, "GET");
      settingsReads++;
      return reply(res, { provider: "openai", available });
    }
    if (url.pathname.endsWith("/progress")) {
      assert.equal(req.method, "GET");
      assert.equal(url.pathname, "/api/transcriptions/" + transcriptions.at(-1).id + "/progress");
      gets++;
      if (stage === "offline") return reply(res, { error: "offline" }, 503);
      return reply(res, { state: "processing", provider: "openai", retry: {
        phase: stage, attempt: 1, maxAttempts: 5, retryAt: Date.now() + 10_000,
      } });
    }
    assert.equal(req.method, "POST");
    const request = new Request(url, { method: "POST", headers: req.headers, body: req, duplex: "half" });
    if (url.pathname === "/api/conversations/c/pending-prompts/p/retry-voice") {
      retries.push(await request.json());
      return reply(res, { accepted: true });
    }
    const form = await request.formData();
    const id = form.get("clientRecordingId");
    const provider = form.get("provider");
    assert.equal(await (form.get("audio") || form.get("files")).text(), "synthetic voice");
    if (url.pathname === "/api/transcriptions") {
      const requestId = form.get("requestId");
      assert.match(requestId, /^[a-f0-9-]{36}$/);
      const replay = transcriptions.find(item => item.requestId === requestId);
      if (replay) {
        assert.equal(replay.id, id);
        assert.equal(replay.provider, provider);
        replays++;
        return reply(res, { error: "回执中断", provider: "openai", canSwitch: false }, 503);
      }
      assert.equal(form.get("draftText"), provider ? "" : "原草稿");
      assert.equal(form.get("attachmentNames"), provider ? "[]" : '["sample.txt"]');
      transcriptions.push({ res, id, provider, requestId });
      events.emit("uploaded");
      return;
    }
    const edit = url.pathname === "/api/conversations/c/pending-prompts/p/voice-edit";
    assert.ok(edit || url.pathname === "/api/conversations/c/voice-messages");
    assert.equal(form.get("message"), "原草稿");
    assert.equal(form.has("requestId"), false);
    queue.push({ id, provider, edit });
    return reply(res, { accepted: true, pendingPrompt: { id: "p", voiceSubmission: {
      id: "s", retryVersion: 3, state: "failed", provider: provider || "openai", canSwitch: 1,
      editable: Number(edit), steer_action: edit ? "steer" : null, steer_state: edit ? "requested" : null,
      error: "转录暂时不可用，请稍后再试。",
    } } }, 202);
  } catch (error) {
    issues.push(String(error));
    reply(res, { error: "fixture failed" }, 500);
  }
});
server.listen(0, "127.0.0.1");
await new Promise(resolve => server.once("listening", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await chromium.launch({ ignoreDefaultArgs: ["--disable-dev-shm-usage"], headless: true, args: ["--disable-gpu"], env: { HOME: root, TMPDIR: root, PATH: process.env.PATH, LANG: "C.UTF-8" } });
  for (const [width, edit] of [[360, false], [1440, true]]) {
    const context = await browser.newContext({ viewport: { width, height: 860 } });
    await installRecorder(context, Buffer.from("synthetic voice").toString("base64"));
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => issues.push(String(error)));
    const click = name => page.getByRole("button", { name, exact: true }).click();
    const post = async (action = "停止录音并识别") => {
      const event = once(events, "uploaded", { signal: AbortSignal.timeout(10_000) });
      await click(action);
      await event;
      await page.locator(".composer .voice-transcribing").waitFor();
    };
    const checkLayout = async (selector, shot) => {
      const violations = await page.locator(selector).evaluateAll(nodes => nodes.flatMap(node =>
        [node, ...node.querySelectorAll("button")].filter(el => {
          const rect = el.getBoundingClientRect();
          return rect.left < -1 || rect.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1 ||
            (el.tagName === "BUTTON" && rect.height < 43);
        }).map(el => [el.className, el.scrollWidth, el.clientWidth])));
      assert.deepEqual(violations, []);
      if (shot) await page.screenshot({ path: path.join(out, width + "-" + shot + ".png") });
    };
    const fail = (provider, canSwitch = true) => reply(transcriptions.at(-1).res,
      { error: "暂时无法转录", provider, canSwitch }, 503);
    await page.goto(origin + (edit ? "/?edit" : "/"));
    const initial = transcriptions.length;
    const initialReads = settingsReads;
    stage = "waiting";
    await click("语音输入");
    await click("取消录音");
    await click("语音输入");
    await post();
    await page.getByText(/秒后重试 1\/5/).waitFor();
    await checkLayout(".voice-auto-retry", "waiting");
    assert.equal(transcriptions.length, initial + 1);
    const recording = transcriptions.at(-1).id;
    assert.equal(transcriptions.at(-1).provider, null);
    stage = "offline";
    const lost = page.waitForResponse(r => r.url().endsWith("/progress") && r.status() === 503);
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await lost;
    stage = "retrying";
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await page.getByText(/正在重试 1\/5/).waitFor();
    await checkLayout(".voice-auto-retry", "retrying");
    fail("openai");
    await page.locator(".voice-recovery").waitFor();
    assert.equal(await page.getByText("暂时无法转录", { exact: true }).count(), 1);
    assert.equal(settingsReads, initialReads);
    await checkLayout(".voice-recovery", "failed");
    await click("切换模型");
    const switched = page.getByRole("button", { name: "用阿里云重试" });
    await switched.waitFor();
    assert.match(await page.locator("dialog").innerText(), /这段录音发给.*阿里云.*不会发送附件或其他会话内容.*不会更改默认设置/);
    await checkLayout("dialog", "choose");
    await click("取消");
    assert.equal(transcriptions.length, initial + 1);
    available = ["openai"];
    await click("切换模型");
    await page.getByText(/阿里云当前不可用/).waitFor();
    assert.equal(await switched.isDisabled(), true);
    await page.keyboard.press("Escape");
    available = ["openai", "dashscope"];
    await click("切换模型");
    await post("用阿里云重试");
    fail("dashscope");
    await page.locator(".voice-recovery").waitFor();
    await page.reload();
    await page.locator(".voice-recovery").waitFor();
    assert.equal(transcriptions.length, initial + 2);
    assert.equal(settingsReads, initialReads + 3);
    await post("重试识别语音");
    fail("dashscope");
    await click("切换模型");
    await post("用OpenAI重试");
    const turns = transcriptions.slice(initial);
    assert.deepEqual(turns.map(turn => turn.provider), [null, "dashscope", "dashscope", "openai"]);
    assert.ok(turns.every(turn => turn.id === recording));
    const beforeGets = gets;
    await click(edit ? "确认" : "发送");
    await page.locator(".voice-recovery").waitFor();
    assert.deepEqual(queue.at(-1), { id: recording, provider: "openai", edit });
    reply(turns.at(-1).res, { text: "迟到的结果", transcriptionId: "late" });
    await page.evaluate(() => dispatchEvent(new Event("online")));
    assert.equal(await page.locator("textarea").inputValue(), "原草稿");
    await checkLayout(".voice-recovery", "queue");
    for (const size of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width: size, height: 860 });
      await page.evaluate(w => { document.documentElement.dataset.theme = "dark"; document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"; }, size);
      await checkLayout(".voice-recovery");
      await click("切换模型");
      await checkLayout("dialog", size === 390 ? "dark" : "");
      await click("取消");
    }
    assert.equal(gets, beforeGets, "handoff must stop direct progress polling");
    if (edit) {
      await click("切换模型");
      await click("用阿里云重试");
    } else {
      await page.getByRole("button", { name: "重试识别", exact: true }).evaluate(button => { button.click(); button.click(); });
    }
    await page.locator(".voice-recovery").waitFor({ state: "detached" });
    assert.deepEqual(retries.at(-1), { submissionId: "s", retryVersion: 3, ...(edit ? { provider: "dashscope" } : {}) });
    await click("语音输入");
    await post();
    assert.equal(transcriptions.at(-1).provider, null, "manual choice must stay on one recording");
    fail("openai", false);
    await page.locator(".voice-recovery").waitFor();
    assert.equal(await page.getByRole("button", { name: "切换模型" }).count(), 0);
    await click("删除保留的语音");
    await page.locator(".voice-recovery").waitFor({ state: "detached" });
    await click("语音输入");
    await click("发送语音");
    await page.locator(".voice-recovery").waitFor();
    assert.equal(queue.at(-1).provider, null);
    await click(edit ? "删除" : "删除保留的语音");
    assert.equal(gets, beforeGets);
    // A lost XHR must not resend, upload to another provider or append a stale result.
    await click("语音输入");
    await post();
    const lostUpload = transcriptions.at(-1);
    // A socket closed before the first response byte may be replayed by
    // Chromium. A replay must carry the same request ID. Also cut a JSON
    // response mid-body to exercise a definitive network failure.
    if (edit) lostUpload.res.destroy();
    else {
      lostUpload.res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "256" });
      lostUpload.res.write('{"text":', () => lostUpload.res.destroy());
    }
    await page.locator(".voice-recovery").waitFor();
    assert.equal(await page.getByRole("button", { name: "切换模型" }).count(), 0);
    await post("重试识别语音");
    assert.equal(transcriptions.at(-1).id, lostUpload.id);
    assert.notEqual(transcriptions.at(-1).requestId, lostUpload.requestId);
    assert.equal(transcriptions.at(-1).provider, null);
    reply(transcriptions.at(-1).res, { text: "只回填一次", transcriptionId: "done" });
    await page.waitForFunction(() => document.querySelector("textarea").value === "原草稿只回填一次");
    await page.evaluate(() => dispatchEvent(new Event("online")));
    assert.equal(gets, beforeGets);
    assert.equal(transcriptions.length, initial + 7);
    reports.push({ width, edit, direct: transcriptions.length - initial, retry: retries.length, queue: queue.length });
    await context.close();
  }
  assert.equal(queue.length, 4);
  assert.equal(retries.length, 2);
  assert.deepEqual(issues, []);
  console.log(JSON.stringify({ passed: true, reports, replays, errors: issues.length }));
} catch (error) {
  console.error({ issues, posts: transcriptions.length, queue: queue.length, retries: retries.length, gets });
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(out, "error.png") }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
}
