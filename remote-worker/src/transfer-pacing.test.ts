import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { downloadFile } from "./file-download.js";
import { uploadUntrackedFile } from "./file-upload.js";
import { TransferError, responseError } from "./transfer-errors.js";
import { SharedCooldown, TransferPacer } from "./transfer-pacing.js";

test("gateway starts stay within 120/min and a burst of 24 across mixed transfer kinds", async () => {
  let now = 100_000;
  const starts: number[] = [];
  const pacer = new TransferPacer(() => now, async ms => { now += ms; });
  for (let i = 0; i < 130; i++) {
    await pacer.run({ stage: i % 2 ? "upload" : "download", durable: i % 3 === 0 }, async () => { starts.push(now); });
  }
  for (const [i, at] of starts.entries()) {
    const allowed = Math.floor((at - starts[0]) * 120 / 60_000) + 1 + 24;
    assert.ok(i + 1 <= allowed, "exceeded proxy budget");
  }
  assert.ok(now >= starts[0] + 60_000);
});

test("waiting jobs observe a concurrent 429, recheck cancellation and bound inline waits", async () => {
  let now = 100_000;
  const pacer = new TransferPacer(() => now, async ms => { now += ms; pacer.coolFor(8_000); });
  for (let i = 0; i < 6; i++) await pacer.run({ stage: "upload" }, async () => {});
  const fail = async () => assert.fail("throttled request was sent");
  await assert.rejects(pacer.run({ stage: "upload", durable: true }, fail), SharedCooldown);
  assert.equal(pacer.remaining, 8_000);
  pacer.coolFor(120_000);
  await assert.rejects(pacer.run({ stage: "download" }, fail), (e: TransferError) => e.code === "TRANSFER_BUSY");
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(pacer.run({ stage: "upload", signal: controller.signal }, fail), { name: "AbortError" });
  const date = new Date(Date.now() + 300_000).toUTCString();
  const response = new Response(null, { status: 429, headers: { "Retry-After": date } });
  const error = responseError(response, "response");
  assert.ok(error.retryAfterMs > 295_000 && error.retryAfterMs <= 300_000);
});

test("a rejected legacy PUT is not replayed, and the shared input GET honors an early Retry-After", async t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pp-pacing-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "result");
  fs.writeFileSync(source, Buffer.alloc(256 * 1024));
  let now = 100_000, puts = 0, gets = 0;
  const pacer = new TransferPacer(() => now, async ms => { now += ms; });
  const server = http.createServer((req, res) => {
    if (req.method === "PUT") {
      puts++;
      res.writeHead(429, { "Retry-After": "6" });
      res.end(Buffer.alloc(74 * 1024));
    } else {
      gets++;
      assert.ok(now >= 106_000);
      res.writeHead(200, { "Content-Length": "2" });
      res.end("ok");
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  await assert.rejects(uploadUntrackedFile(pacer, url, "fixture", fs.realpathSync(source), "result"),
    (e: TransferError) => e.code === "HTTP_429" && e.retryAfterMs === 6000);
  const dest = path.join(root, "input");
  await downloadFile(url, "fixture", dest, 2, new AbortController().signal, pacer);
  assert.equal(fs.readFileSync(dest, "utf8"), "ok");
  assert.deepEqual([puts, gets], [1, 1]);
});
