import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ResultDelivery } from "./result-delivery.js";
import { TransferPacer } from "./transfer-pacing.js";
import { uploadFile } from "./file-upload.js";
import { downloadFile } from "./file-download.js";
import { RESULT_LIFETIME_MS, type ResultOffer } from "./result-wire.js";
import { classifyTransferError, responseError, retryDelayMs, TransferError } from "./transfer-errors.js";
import { isPersistableWorkerMessage, parseServerMessage } from "./protocol-validation.js";

function fixture(t: TestContext, upload?: typeof uploadFile, origin = "https://worker.invalid") {
  // Match the native paths returned by fs.promises.realpath when Windows TEMP uses an 8.3 alias.
  const stateRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pp-delivery-")));
  t.after(() => fs.rmSync(stateRoot, { recursive: true, force: true }));
  const workerId = crypto.randomUUID(), jobId = crypto.randomUUID(), deliveryId = crypto.randomUUID();
  const offers: ResultOffer[] = [], logs: string[] = [];
  const source = path.join(stateRoot, "sample.dat");
  const original = Buffer.alloc(128 * 1024, 42);
  fs.writeFileSync(source, original);
  let now = Date.now();
  const clock = (advance: number) => { now += advance; };
  const options = { stateRoot, workerId, serverHttpUrl: origin, upload, now: () => now,
    pacer: new TransferPacer(() => now, async ms => clock(ms)),
    send: (offer: ResultOffer) => { assert.ok(isPersistableWorkerMessage(offer)); offers.push(offer); },
    log: (line: string) => logs.push(line) };
  const endpoint = new ResultDelivery(options);
  const grant = { type: "result_grant" as const, jobId, deliveryId, generation: 0, confirmed: [] as number[], token: crypto.randomBytes(32).toString("base64url") };
  async function prepare() {
    endpoint.connect();
    await endpoint.capture(jobId, deliveryId, "完整正文", new AbortController().signal,
      async take => { await take(fs.realpathSync(source), "sample.dat"); return []; });
  }
  return { stateRoot, workerId, jobId, deliveryId, endpoint, options, offers, logs, grant, prepare, clock, source, original,
    dir: path.join(stateRoot, "result-delivery-v1", jobId) };
}

async function local(t: TestContext, handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return "http://127.0.0.1:" + (server.address() as { port: number }).port;
}

test("a broken streaming socket reopens a complete private snapshot; no token or source path is retained", async t => {
  let count = 0;
  const origin = await local(t, async (request, response) => {
    if (++count === 1) { request.once("data", () => request.socket.destroy()); return; }
    const chunks: Buffer[] = [];
    for await (const part of request) chunks.push(Buffer.from(part));
    const body = Buffer.concat(chunks);
    assert.deepEqual(body, sample.original);
    assert.equal(request.headers["x-delivery-slot"], "0");
    response.writeHead(201);
    response.end(JSON.stringify({ artifact: { size: body.length, sha256: crypto.createHash("sha256").update(body).digest("hex") } }));
  });
  const sample = fixture(t, undefined, origin);
  await sample.prepare();
  fs.writeFileSync(sample.source, "newer content");
  await sample.endpoint.control(sample.grant);
  const first = sample.offers.at(-1)!.progress;
  assert.equal(first.state, "retrying");
  assert.equal(first.diagnostic?.code, "ECONNRESET");
  sample.clock(3000);
  await sample.endpoint.control(sample.grant);
  assert.equal(count, 2);
  assert.equal(sample.offers.at(-1)!.progress.state, "ready");
  for (const file of ["manifest.json", "progress.json"]) {
    const contents = fs.readFileSync(path.join(sample.dir, file), "utf8");
    assert.ok(!contents.includes(sample.grant.token) && !contents.includes(sample.stateRoot));
  }
  assert.ok(!sample.logs.join().includes(sample.grant.token));
  assert.ok(sample.endpoint.has(sample.jobId), "no cleanup before durable acknowledgement");
  await sample.endpoint.control({ ...sample.grant, type: "result_release", deliveryId: crypto.randomUUID() });
  assert.equal(sample.endpoint.has(sample.jobId), true);
  await sample.endpoint.control({ type: "result_release", jobId: sample.jobId, deliveryId: sample.deliveryId });
  assert.equal(fs.existsSync(sample.dir), false);
  assert.equal(fs.readFileSync(sample.source, "utf8"), "newer content");
});

test("automatic attempts are bounded across reboot, respect Retry-After, and require a new manual generation after exhaustion", async t => {
  let calls = 0;
  const sample = fixture(t, async () => { calls++; return new Response(null, {status: 503, headers: {"Retry-After":"90"}}); });
  await sample.prepare();
  assert.equal(parseServerMessage(JSON.stringify(sample.grant)).ok, true);
  assert.equal(parseServerMessage(JSON.stringify({ ...sample.grant, confirmed: [256] })).ok, false);
  assert.equal(parseServerMessage(JSON.stringify({ ...sample.grant, token: "invalid" })).ok, false);
  for (let attempt = 1; attempt <= 6; attempt++) {
    await sample.endpoint.control(sample.grant);
    const progress = sample.offers.at(-1)!.progress;
    assert.equal(progress.attempt, attempt);
    assert.equal(progress.state, attempt === 6 ? "paused" : "retrying");
    sample.clock(89_000);
    await sample.endpoint.control(sample.grant);
    assert.equal(calls, attempt);
    sample.clock(2000);
  }
  sample.endpoint.disconnect();
  const after = new ResultDelivery(sample.options);
  after.connect();
  assert.equal(sample.offers.at(-1)!.progress.state, "paused");
  await after.control(sample.grant);
  assert.equal(calls, 6);
  const manual = { ...sample.grant, generation: 1 };
  await Promise.all([after.control(manual), after.control(manual)]);
  assert.equal(calls, 7);
  assert.equal(sample.offers.at(-1)!.progress.attempt, 1);
  sample.clock(RESULT_LIFETIME_MS);
  after.tick();
  assert.equal(fs.existsSync(sample.dir), false);
  assert.equal(fs.existsSync(sample.source), true);
});

test("unrecoverable responses, missing content and identity changes never trigger blind retries", async t => {
  for (const status of [400, 401, 403, 404, 409, 413, 422, 507]) {
    let calls = 0;
    const sample = fixture(t, async () => { calls++; return new Response(null, { status }); });
    await sample.prepare();
    await sample.endpoint.control(sample.grant);
    sample.clock(600_000);
    await sample.endpoint.control(sample.grant);
    assert.equal(calls, 1);
    assert.equal(sample.offers.at(-1)!.progress.state, "blocked");
    assert.equal(new ResultDelivery({ ...sample.options, workerId: crypto.randomUUID() }).has(sample.jobId), false);
    assert.equal(new ResultDelivery({ ...sample.options, serverHttpUrl: "https://other.invalid" }).has(sample.jobId), false);
  }
  const missing = fixture(t);
  await missing.prepare();
  fs.rmSync(path.join(missing.dir, "0.bin"));
  await missing.endpoint.control(missing.grant);
  assert.equal(missing.offers.at(-1)!.progress.state, "missing");
  const changed = fixture(t);
  await changed.prepare();
  fs.writeFileSync(path.join(changed.dir, "0.bin"), "different length");
  await changed.endpoint.control(changed.grant);
  assert.equal(changed.offers.at(-1)!.progress.diagnostic?.code, "SOURCE_CHANGED");
});

test("explicit release interrupts a pending upload and never schedules retries", async t => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const sample = fixture(t, async (_url, _token, _file, _name, options) => {
    started();
    return new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(options.signal!.reason), { once: true }));
  });
  await sample.prepare();
  const active = sample.endpoint.control(sample.grant);
  await ready;
  await sample.endpoint.control({ type: "result_release", jobId: sample.jobId, deliveryId: sample.deliveryId });
  await active;
  assert.equal(sample.endpoint.activeCount, 0);
  assert.equal(sample.offers.length, 1);
  assert.equal(fs.existsSync(sample.dir), false);
});

test("connect, socket and post-finish response errors have distinct bounded diagnostics", async t => {
  const origin = await local(t, req => { req.resume(); });
  const sample = fixture(t);
  await assert.rejects(uploadFile(origin, sample.grant.token, sample.source, "sample.dat", { responseMs: 100 }),
    (e: TransferError) => e.stage === "response" && e.code === "RESPONSE_TIMEOUT" && e.retryable && e.bytes === sample.original.length);
  assert.equal(classifyTransferError(new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }), "response").retryable, true);
  assert.equal(classifyTransferError({code:"EACCES"}, "upload").retryable, false);
  assert.equal(responseError(new Response(null, {status:429, headers: {"x-remote-error": "REMOTE_FILE_COUNT_LIMIT"}}), "upload").retryable, false);
  assert.equal(retryDelayMs(1, 0, () => .5), 2000);
  assert.equal(retryDelayMs(5, 90_000), 90_000);
});

test("a transient input GET restarts with a fresh verified file, an invalid length is not retried", async t => {
  let requests = 0;
  const origin = await local(t, (_req, res) => {
    if (++requests === 1) { res.writeHead(503); res.end(); return; }
    res.writeHead(200, {"Content-Length":"3"}); res.end("abc");
  });
  const sample = fixture(t);
  const destination = path.join(sample.stateRoot, "input");
  const result = await downloadFile(origin, sample.grant.token, destination, 3, new AbortController().signal);
  assert.equal(requests, 2);
  assert.equal(result.sha256, crypto.createHash("sha256").update("abc").digest("hex"));
  await assert.rejects(downloadFile(origin, sample.grant.token, destination, 4, new AbortController().signal));
  assert.equal(requests, 3);
  assert.equal(fs.readFileSync(destination, "utf8"), "abc");
});

test("a local spool write failure preserves the reply as blocked and never reports an empty success", async t => {
  const sample = fixture(t);
  fs.mkdirSync(sample.dir);
  fs.writeFileSync(path.join(sample.dir, "prior"), "preserved");
  await sample.prepare();
  const fallback = sample.offers.at(-1)!;
  assert.equal(fallback.progress.state, "blocked");
  assert.equal(fallback.progress.diagnostic?.stage, "snapshot");
  assert.equal(fallback.manifest?.finalResponse, "完整正文");
  assert.equal(fs.readFileSync(path.join(sample.dir, "prior"), "utf8"), "preserved");
  assert.deepEqual(fs.readFileSync(sample.source), sample.original);
});

test("an interrupted scan remains unpublishable after losing the separate progress record", async t => {
  const sample = fixture(t, async () => { assert.fail("a partial snapshot must never be sent"); });
  await sample.endpoint.capture(sample.jobId, sample.deliveryId, "已有正文", new AbortController().signal,
    async take => {
      await take(fs.realpathSync(sample.source), "sample.dat");
      throw new TransferError("CAPACITY", "snapshot", false);
    });
  fs.rmSync(path.join(sample.dir, "progress.json"));
  const restarted = new ResultDelivery(sample.options);
  restarted.connect();
  assert.equal(sample.offers.at(-1)?.progress.state, "blocked");
  assert.equal(sample.offers.at(-1)?.manifest?.finalResponse, "已有正文");
  await restarted.control({ ...sample.grant, generation: 1 });
  assert.equal(restarted.activeCount, 0);
});

test("concurrent jobs share a gateway cooldown and defer unsent slots without consuming retries", async t => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const sample = fixture(t, async (url, _, file, _name, options) => {
    calls.push(new URL(url).pathname.split("/").at(-2)! + "/" + options?.slot);
    if (calls.length === 1) await held;
    else if (calls.length === 2) return new Response(null, { status: 429, headers: { "Retry-After": "12" } });
    const data = fs.readFileSync(file);
    return Response.json({ artifact: { size: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex") } });
  });
  await sample.prepare();
  const other = { ...sample.grant, jobId: crypto.randomUUID(), deliveryId: crypto.randomUUID() };
  await sample.endpoint.capture(other.jobId, other.deliveryId, "另一任务", new AbortController().signal, async take => {
    await take(fs.realpathSync(sample.source), "first.dat");
    await take(fs.realpathSync(sample.source), "second.dat");
    return [];
  });
  const active = sample.endpoint.control(other);
  await sample.endpoint.control(sample.grant);
  release();
  await active;
  const delayed = sample.offers.at(-1)!;
  assert.equal(delayed.jobId, other.jobId);
  assert.equal(delayed.progress.attempt, 0);
  assert.equal(delayed.progress.state, "retrying");
  assert.equal(delayed.progress.retryAt, sample.options.now() + 12_000);
  assert.equal(calls.length, 2);
  sample.clock(11_999);
  await sample.endpoint.control({ ...other, confirmed: [0] });
  assert.equal(calls.length, 2);
  sample.clock(1);
  await Promise.all([sample.endpoint.control(sample.grant), sample.endpoint.control({ ...other, confirmed: [0] })]);
  assert.deepEqual(calls, [other.jobId + "/0", sample.jobId + "/0", sample.jobId + "/0", other.jobId + "/1"]);
  for (const { jobId, deliveryId } of [sample.grant, other])
    await sample.endpoint.control({ type: "result_release", jobId, deliveryId });
});

test("persistent 429 pauses after five retries and survives restart for receipt-only manual recovery", async t => {
  let calls = 0;
  const sample = fixture(t, async (_url, _token, file) => {
    if (++calls <= 6) return new Response(null, { status: 429, headers: { "Retry-After": "120" } });
    const body = fs.readFileSync(file);
    return Response.json({ artifact: { size: body.length, sha256: crypto.createHash("sha256").update(body).digest("hex") } });
  });
  await sample.prepare();
  for (let attempt = 1; attempt <= 6; attempt++) {
    await sample.endpoint.control(sample.grant);
    const { progress } = sample.offers.at(-1)!;
    assert.equal(progress.attempt, attempt);
    assert.equal(progress.state, attempt < 6 ? "retrying" : "paused");
    assert.equal(progress.retryAt, sample.options.now() + 120_000);
    if (attempt < 6) sample.clock(120_000);
  }
  sample.endpoint.disconnect();
  const after = new ResultDelivery({ ...sample.options, pacer: new TransferPacer(sample.options.now, async ms => sample.clock(ms)) });
  after.connect();
  const offer = sample.offers.at(-1)!;
  assert.equal(offer.progress.state, "paused");
  assert.equal(offer.manifest?.finalResponse, "完整正文");
  assert.deepEqual(fs.readFileSync(path.join(sample.dir, "0.bin")), sample.original);
  const manual = { ...sample.grant, generation: 1 };
  await after.control(manual);
  assert.equal(calls, 6);
  sample.clock(120_000);
  await after.control(sample.grant);
  assert.equal(calls, 6);
  await Promise.all([after.control(manual), after.control(manual)]);
  assert.equal(calls, 7);
  assert.equal(sample.offers.at(-1)!.progress.state, "ready");
  assert.ok(fs.existsSync(sample.dir));
  await after.control({ type: "result_release", jobId: sample.jobId, deliveryId: sample.deliveryId });
  assert.equal(fs.existsSync(sample.dir), false);
});

test("an application file-count 429 is terminal for that upload and leaves the shared budget alone", async t => {
  const sample = fixture(t, async () => new Response(null, { status: 429, headers: {
    "X-Remote-Error": "REMOTE_FILE_COUNT_LIMIT", "Retry-After": "120",
  } }));
  await sample.prepare();
  await sample.endpoint.control(sample.grant);
  const { progress } = sample.offers.at(-1)!;
  assert.equal(progress.state, "blocked");
  assert.equal(progress.diagnostic?.code, "CAPACITY");
  assert.equal(sample.options.pacer.remaining, 0);
});
