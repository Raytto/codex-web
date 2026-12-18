// Local browser regression for secondary speech editors. No application server,
// provider, credential or real microphone is used.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { installRecorder } from "./fixtures/recorder.mjs";

const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache/ms-playwright');
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH || fs.readdirSync(cache + "/.links")
  .map(name => fs.readFileSync(cache + "/.links/" + name, "utf8").trim()).find(p => fs.existsSync(p + "/index.mjs"));
process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
const { chromium } = await import(modulePath + "/index.mjs");
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-secondary-"));
const server = await createServer({
  configFile: false, envDir: false, cacheDir, esbuild: { jsx: "automatic" },
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  plugins: [{
    name: "voice-secondary-fixture", enforce: "pre",
    transform(code, id) {
      if (id.endsWith("/src/App.tsx")) return code + "\nexport {SearchVoiceInput};";
      if (id.endsWith("/src/para.tsx")) return code + "\nexport {IdeaForm, ResourceForm};";
    },
    configureServer(instance) {
      instance.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== "/") return next();
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end('<!DOCTYPE html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="/tests/browser/fixtures/voice-secondary.jsx"></script>');
      });
    },
  }],
});
let browser;
try {
  await server.listen();
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch({ ignoreDefaultArgs: ["--disable-dev-shm-usage"], executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ["--no-sandbox", "--disable-gpu"] });
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 320, height: 780 } });
  await installRecorder(context, Buffer.from("synthetic audio").toString("base64"));
  const issues = [];
  const page = await context.newPage();
  page.on("pageerror", error => { issues.push(error.message); console.error(error.message); });
  page.on("response", response => { if (response.status() >= 400) console.error(response.status(), response.url().split("?")[0]); });
  await page.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  page.setDefaultTimeout(10000);
  const button = name => page.getByRole("button", { name, exact: true });
  const open = async mode => {
    await page.goto(origin + "/?" + mode, { timeout: 45000 });
    await page.waitForFunction(() => Boolean(window.secondary));
    console.log("fixture", mode);
  };
  const request = index => page.waitForFunction(i => Boolean(secondary.requests[i]), index);
  const done = (index, text) => page.evaluate(([i, value]) => secondary.requests[i].done(value), [index, text]);
  const record = async () => {
    await button("语音输入").click();
    await button("停止录音并识别").click();
  };
  const probe = async () => {
    const bounds = await page.locator('[role="dialog"],dialog').first().evaluate(el => [el.scrollWidth, el.clientWidth]);
    assert.ok(bounds[0] <= bounds[1] + 1, "overflow " + bounds);
    assert.equal(await button("语音输入").count(), 1);
  };
  for (const mode of ["idea", "resource", "reader"]) {
    await open(mode);
    const input = page.locator("textarea").first();
    const submit = button(({ idea: "保存想法", resource: "收进资料库", reader: "发送" })[mode]);
    await input.fill("");
    await record();
    await request(0);
    assert.ok(await input.isEditable());
    await submit.click();
    await page.locator(".voice-confirmation-notice").waitFor();
    await input.fill("编辑");
    await page.locator(".voice-confirmation-notice").waitFor({ state: "detached" });
    await record();
    await page.getByText("0/2", { exact: true }).waitFor();
    await button("语音输入").waitFor();
    await probe();
    await submit.click();
    await done(0, "甲");
    await request(1);
    await page.getByText("1/2", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => secondary.saves.length + secondary.sends.length), 0);
    await done(1, "乙");
    await page.waitForFunction(() => secondary.saves.length + secondary.sends.length === 1);
    assert.equal(await page.locator(".voice-confirmation-notice,.voice-clip-progress").count(), 0);
    if (mode === "reader") {
      assert.deepEqual(await page.evaluate(() => secondary.sends), [{ id: "one", text: "编辑\n甲\n乙", quote: "引文", ids: ["text-甲", "text-乙"] }]);
    } else assert.deepEqual(await page.evaluate(() => secondary.saves), ["编辑\n甲\n乙"]);
  }
  await open("idea");
  const save = button("保存想法");
  const title = page.locator("textarea").first();
  await title.fill("已有字");
  await record();
  await request(0);
  await save.click();
  await button("取消保存").click();
  await done(0, "甲");
  await page.waitForFunction(() => document.querySelector("textarea").value.endsWith("甲"));
  await record();
  await request(1);
  await save.click();
  await button("语音输入").click();
  await button("取消录音").click();
  await page.locator(".voice-confirmation-notice").waitFor({ state: "detached" });
  await done(1, "乙");
  await page.waitForFunction(() => document.querySelector("textarea").value.endsWith("乙"));
  assert.equal(await title.inputValue(), "已有字\n甲\n乙");
  await record();
  await request(2);
  await save.click();
  await done(2, "字".repeat(180));
  await page.locator("p.para-voice-limit").waitFor();
  await page.locator(".voice-confirmation-notice").waitFor({ state: "detached" });
  assert.equal(await save.isDisabled(), true);
  assert.equal(await page.evaluate(() => secondary.saves.length), 0);

  // A board switch must neither commit an old confirmation nor rewrite a
  // later draft. The saved, recognized clip can be restored without a second ASR.
  await title.fill("切换前");
  await record();
  await request(3);
  await save.click();
  await page.evaluate(() => secondary.switchTo("two"));
  await page.waitForFunction(() => document.querySelector("textarea").value === "");
  await title.fill("另一个看板");
  await done(3, "未合入");
  await page.waitForFunction(async () => (await secondary.firstDraft())?.status === "retryable");
  assert.equal(await title.inputValue(), "另一个看板");
  await page.evaluate(() => secondary.switchTo("one"));
  await button("重试识别语音").click();
  await page.waitForFunction(() => document.querySelector("textarea").value === "切换前\n未合入");
  assert.equal(await page.evaluate(() => secondary.requests.length), 4);
  assert.equal(await page.evaluate(() => secondary.saves.length), 0);

  await open("reader");
  const input = page.locator("textarea").first();
  await input.fill("保留输入");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(await page.evaluate(() => secondary.sends.length), 0);
  await record();
  await request(0);
  await button("发送").click();
  await page.evaluate(() => secondary.requests[0].fail());
  await button("重试识别语音").waitFor();
  assert.equal(await page.locator(".voice-confirmation-notice").count(), 0);
  await button("重试识别语音").click();
  await request(1);
  assert.equal(await page.evaluate(() => secondary.requests[0].id === secondary.requests[1].id), true);
  await done(1, "丙");
  await page.waitForFunction(() => document.querySelector("textarea").value.endsWith("丙"));
  assert.equal(await page.evaluate(() => secondary.sends.length), 0);
  await page.evaluate(() => { secondary.failSend = true; });
  await button("发送").click();
  await page.getByText("发送失败", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "保留输入\n丙");
  await record();
  await request(2);
  await button("发送").click();
  await page.evaluate(() => secondary.switchTo("two"));
  await page.waitForFunction(() => document.querySelector("textarea").value === "请解读这段文字");
  await done(2, "旧会话");
  await button("语音输入").waitFor();
  assert.equal(await input.inputValue(), "请解读这段文字");
  assert.equal(await page.evaluate(() => secondary.sends.length), 1);

  await open("search");
  const query = page.getByLabel("搜索", { exact: true });
  const search = async i => {
    await button("语音搜索").click();
    await page.locator(".search-voice-stop").click();
    await request(i);
  };
  await search(0);
  await query.fill("手输");
  await search(1);
  await page.getByText(/正在识别语音关键词 0\/2/).waitFor();
  await done(1, "乙");
  await page.getByText(/正在识别语音关键词 1\/2/).waitFor();
  assert.equal(await query.inputValue(), "手输");
  await done(0, "甲");
  await page.waitForFunction(() => document.querySelector("input").value === "手输 甲 乙");
  assert.equal(await page.locator(".search-voice-panel").count(), 0);
  await search(2);
  await button("清空搜索").click();
  await done(2, "不应回填");
  await search(3);
  await page.evaluate(() => secondary.switchTo("two"));
  await page.locator(".search-voice-panel").waitFor({ state: "detached" });
  await done(3, "旧项目");
  await search(4);
  assert.deepEqual(await page.evaluate(() => secondary.requests.map(r => [r.projectId, r.purpose])), ["one","one","one","one","two"].map(id => [id,"search"]));
  assert.equal(await query.inputValue(), "");
  await done(4, "新项目");
  await page.waitForFunction(() => document.querySelector("input").value === "新项目");

  // Real touch pointer dispatch, including release while permission is delayed.
  await page.evaluate(() => {
    secondary.released = 0;
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
      secondary.grant = () => resolve({ getTracks: () => [{ stop: () => secondary.released++ }] });
    });
  });
  const client = await context.newCDPSession(page);
  const mic = await button("语音搜索").boundingBox();
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: mic.x + 12, y: mic.y + 12 }] });
  await page.waitForFunction(() => Boolean(secondary.grant));
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.evaluate(() => { secondary.grant(); delete secondary.grant; });
  await request(5);
  await done(5, "触摸");
  await page.waitForFunction(() => document.querySelector("input").value.endsWith("触摸"));
  assert.equal(await page.evaluate(() => secondary.released), 1);
  await button("语音搜索").click();
  await page.waitForFunction(() => Boolean(secondary.grant));
  await page.evaluate(() => secondary.switchTo("three"));
  await page.locator(".search-mic-button:not(.active)").waitFor();
  await page.evaluate(() => secondary.grant());
  await page.waitForFunction(() => secondary.released === 2);
  assert.equal(await page.evaluate(() => secondary.requests.length), 6);

  await open("opportunity");
  await page.evaluate(() => Promise.all([secondary.queue("a","1"), secondary.queue("a","2"), secondary.queue("b","3"), secondary.queue("a","1")]));
  await page.waitForFunction(() => secondary.uploads.length >= 2);
  assert.deepEqual(await page.evaluate(() => secondary.uploads.map(u => u.id).sort()), ["1", "3"]);
  await page.evaluate(() => secondary.uploads.find(u => u.id === "1").done());
  await page.waitForFunction(() => secondary.uploads.length === 3);
  assert.equal(await page.evaluate(() => secondary.uploads[2].id), "2");
  await page.evaluate(() => secondary.uploads[2].fail());
  await page.waitForFunction(() => document.querySelector('[data-upload-id="2"]')?.innerText.includes("重试上传"));
  await page.evaluate(() => secondary.queue("a","4"));
  await page.getByText(/更早的录音未上传/).waitFor();
  assert.equal(await page.evaluate(() => secondary.uploads.length), 3);
  await page.evaluate(() => { void secondary.retry("2"); void secondary.retry("4"); });
  await page.waitForFunction(() => secondary.uploads.length === 4);
  assert.equal(await page.evaluate(() => secondary.uploads[3].id), "2");
  await page.evaluate(() => secondary.uploads[3].done());
  await page.waitForFunction(() => secondary.uploads.length === 5);
  assert.equal(await page.evaluate(() => secondary.uploads[4].id), "4");
  await page.evaluate(() => secondary.uploads.forEach(u => u.done()));
  assert.deepEqual(issues, []);
  console.log("PASS secondary voice editors, ordered batches, recovery, switching, search and card upload ordering");
} finally {
  await browser?.close();
  await server.close();
  fs.rmSync(cacheDir, { recursive: true, force: true });
}
