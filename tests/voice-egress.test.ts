import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCodexVoiceReview } from "../server/codex-voice-review.js";
import { DotCall } from "../server/dot-live.js";
import { loadTranscriptionConfig } from "../server/transcription-config.js";
import { openaiTranscriptionFetch } from "../server/transcription-openai.js";
import { selectVoiceEgress, voiceProxyUrl, voiceReviewEnvironment, VoiceProxyError } from "../server/voice-egress.js";

const owner = "abcdabcd-0000-4000-8000-000000000003";
const proxy = "http://127.0.0.1:18080";
function isolated(t: test.TestContext) {
  const old = process.env;
  process.env = { CWW_TENANT_USER_ID: owner, CODEX_RUNTIME_PATH: "/missing-voice-fixture" };
  t.after(() => { process.env = old; });
}

test("voice config and native transport reject invalid routes before any request, including pinned failover", async t => {
  isolated(t);
  let requests = 0;
  const blocked = () => { requests++; throw Error("unexpected request"); };
  t.mock.method(http, "request", blocked);
  t.mock.method(https, "request", blocked);
  const post = (route: string) => openaiTranscriptionFetch("https://example.invalid/v1/responses", { method: "POST" }, route);
  assert.equal(loadTranscriptionConfig({}).openaiTranscriptionProxy, "codex");
  assert.equal(voiceProxyUrl("https://proxy.invalid:443/"), "https://proxy.invalid");
  for (const invalid of ["", " ", "direct", "DIRECT", "socks://proxy.invalid", "http:/missing", "http://bad:",
    "https://host:0", "https://host:99999", "https://host/path", "https://host/?token=fixture", "http://fixture%zz@host"]) {
    assert.throws(() => loadTranscriptionConfig({ openaiTranscriptionProxy: invalid }), VoiceProxyError);
    await assert.rejects(post(invalid), /代理未配置/);
  }
  assert.throws(() => loadTranscriptionConfig({ openaiTranscriptionProxy: "codex-backup" }), VoiceProxyError);
  process.env.OPENAI_TRANSCRIPTION_PROXY = "direct";
  assert.throws(() => loadTranscriptionConfig({}), VoiceProxyError);
  process.env.CODEX_BACKUP_HTTP_PROXY = proxy;
  await assert.rejects(post("codex"), /代理未配置/);
  process.env.CODEX_PRIMARY_HTTP_PROXY = proxy;
  delete process.env.CODEX_BACKUP_HTTP_PROXY;
  await assert.rejects(post("codex"), /代理未配置/);
  await assert.rejects(post("codex-backup"), /代理未配置/);
  process.env.CODEX_BACKUP_HTTP_PROXY = "http://fixture@host/invalid";
  await assert.rejects(post("codex"), /代理未配置/);
  await assert.rejects(post("codex-backup"), /代理未配置/);
  assert.equal(requests, 0);
});

test("voice review requires managed egress and isolates bypass settings from other Codex jobs", async t => {
  isolated(t);
  const review = () => runCodexVoiceReview({userId: owner, prompt: "fixture", timeoutMs: 30_000}, { signal: AbortSignal.timeout(1000) });
  await assert.rejects(review(), VoiceProxyError);
  process.env.CODEX_PRIMARY_HTTP_PROXY = "direct";
  await assert.rejects(review(), VoiceProxyError);
  const env = { NO_PROXY: "*", no_proxy: ".example.invalid", No_Proxy: "*", HTTPS_PROXY: "other", HOME: "fixture" };
  const child = voiceReviewEnvironment(proxy, env);
  assert.equal(child.NO_PROXY, "127.0.0.1,localhost,::1");
  assert.equal(child.no_proxy, child.NO_PROXY);
  assert.equal(child.No_Proxy, undefined);
  for (const key of ["http_proxy","https_proxy","all_proxy","HTTP_PROXY","HTTPS_PROXY","ALL_PROXY"]) assert.equal(child[key], proxy);
  assert.equal(child.HOME, env.HOME);
  assert.equal(env.NO_PROXY, "*");
  assert.equal(env.HTTPS_PROXY, "other");
});

test("a rejected CONNECT sends neither audio nor authorization to the proxy and never contacts the origin", async t => {
  isolated(t);
  let direct = 0, connects = 0;
  const origin = net.createServer(socket => { direct++; socket.destroy(); });
  const tunnel = http.createServer();
  tunnel.on("connect", (req, socket, head) => {
    connects++;
    assert.equal(req.headers.authorization, undefined);
    assert.equal(head.length, 0);
    socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n");
  });
  for (const server of [origin, tunnel]) {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  }
  const port = (server: net.Server) => (server.address() as net.AddressInfo).port;
  const url = "https://127.0.0.1:" + port(origin) + "/v1/audio/transcriptions";
  const route = "http://127.0.0.1:" + port(tunnel);
  const response = await openaiTranscriptionFetch(url, {
    method: "POST", headers: { Authorization: "Bearer fixture" }, body: "fixture-audio", signal: AbortSignal.timeout(2500),
  }, route);
  assert.equal(response.status, 407);
  assert.equal(connects, 1);
  process.env.CODEX_PRIMARY_HTTP_PROXY = route;
  process.env.CODEX_BACKUP_HTTP_PROXY = proxy;
  const backup = await selectVoiceEgress(AbortSignal.timeout(2500));
  assert.deepEqual(backup, { kind:"backup", proxyUrl:proxy });
  delete process.env.CODEX_BACKUP_HTTP_PROXY;
  await assert.rejects(selectVoiceEgress(AbortSignal.timeout(2500)), VoiceProxyError);
  assert.equal(connects, 2);
  assert.equal(direct, 0);
});

test("Live start, playback attachment and recovery always share the current CONNECT agent and fail closed on proxy loss", async t => {
  isolated(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "voice-egress-"));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  process.env.CODEX_WEB_LIVE_ENABLED = "true";
  process.env.CODEX_WEB_LIVE_MODEL = "fixture";
  process.env.CODEX_WEB_LIVE_ENDPOINT = "wss://fixture.invalid/v1/live/sessions";
  process.env.CODEX_WEB_LIVE_API_KEY_FILE = path.join(root, "fixture");
  fs.writeFileSync(process.env.CODEX_WEB_LIVE_API_KEY_FILE, "fixture");
  const handshakes: Array<{ agent: unknown; path: string; followRedirects: boolean }> = [];
  const routes: string[] = [], closures: string[] = [];
  let probes = 0;
  let failPort = 0;
  const checked: number[] = [];
  // Intercept the probe and ws handshakes before any socket is opened.
  t.mock.method(http, "request", (opts: http.RequestOptions) => {
    assert.equal(opts.method, "CONNECT");
    probes++;
    checked.push(Number(opts.port));
    const socket = Object.assign(new EventEmitter(), {destroy() {}});
    const req = Object.assign(new EventEmitter(), {
      end() { req.emit("connect", {statusCode: Number(opts.port) === failPort ? 502 : 200}, socket, Buffer.alloc(0)); }, destroy() {},
    });
    return req;
  });
  t.mock.method(https, "request", (opts: typeof handshakes[number], callback?: (result: unknown) => void) => {
    if (!callback) handshakes.push({agent: opts.agent, path: opts.path, followRedirects: opts.followRedirects});
    return Object.assign(new EventEmitter(), { end() { callback?.({statusCode: 401, destroy() {}}); }, destroy() {} });
  });
  const browser = Object.assign(new EventEmitter(), { readyState: 1, send() {} });
  const scope = { dot: true, validate() {}, async prepareContext() {}, checkpoint: () => ({id:"checkpoint", watermark:0, text:""}),
    startCall(_id: string, route: string) { routes.push(route); } };
  const call = new DotCall({scope: () => scope} as any, {} as any, browser as any);
  const state = call as any;
  call.close = async reason => { closures.push(reason); };
  const clear = () => { clearTimeout(state.startupTimer); clearInterval(state.heartbeat); clearInterval(state.poll); };
  t.after(clear);
  await call.start();
  assert.equal(probes, 0); assert.equal(handshakes.length, 0);
  process.env.CODEX_PRIMARY_HTTP_PROXY = proxy;
  process.env.CODEX_BACKUP_HTTP_PROXY = "http://127.0.0.1:18081";
  for (let attempt = 0; attempt < 2; attempt++) {
    state.rotating = attempt === 1;
    await call.start();
    state.attachPlayback("session");
    clear();
    const [main, side] = handshakes.slice(attempt * 2);
    assert.ok(main.agent); assert.equal(main.agent, side.agent);
    assert.equal(main.followRedirects, false); assert.equal(side.followRedirects, false);
    assert.equal(main.path, "/v1/live/sessions"); assert.equal(side.path, "/v1/live/sessions/session/attach");
  }
  assert.notEqual(handshakes[0].agent, handshakes[2].agent);
  assert.equal(probes, 2);
  assert.deepEqual(checked, [18080, 18080]);
  failPort = 18080;
  await call.start();
  state.attachPlayback("fallback");
  clear();
  assert.deepEqual(checked, [18080, 18080, 18080, 18081]);
  assert.ok(handshakes[4].agent);
  assert.equal(handshakes[4].agent, handshakes[5].agent);
  assert.notEqual(handshakes[4].agent, handshakes[2].agent);
  // A second refusal must stop before any authenticated session starts.
  process.env.CODEX_BACKUP_HTTP_PROXY = "http://127.0.0.1:18080";
  await call.start();
  clear();
  assert.equal(probes, 6);
  assert.equal(handshakes.length, 6);
  process.env.CODEX_PRIMARY_HTTP_PROXY = "direct";
  await call.start();
  assert.equal(handshakes.length, 6);
  assert.deepEqual(routes, ["primary", "primary", "backup"]);
  assert.deepEqual(closures, ["connection_failed", "connection_failed", "connection_failed"]);
});
