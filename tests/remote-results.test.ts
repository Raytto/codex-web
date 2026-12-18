import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import bcrypt from "bcryptjs";
import request from "supertest";
import { WebSocket } from "ws";
import { createApp } from "../server/app.js";
import { HOST_ROOT_USER_ID } from "../server/host-root-user.js";
import { parseRemoteWorkerMessage } from "../server/remote-worker-message.js";
import { parseServerMessage } from "../remote-worker/src/protocol-validation.js";
import { ResultDelivery } from "../remote-worker/src/result-delivery.js";
import { uploadFile } from "../remote-worker/src/file-upload.js";
import { TransferError } from "../remote-worker/src/transfer-errors.js";
import type { ResultOffer } from "../remote-worker/src/result-wire.js";

const sha = (data: Buffer | string) => crypto.createHash("sha256").update(data).digest("hex");
const selection = { model: "fixture-test", reasoningEffort: "high" };
async function until(check: () => boolean, description: string): Promise<void> {
  for (let i = 0; i < 400; i++) { if (check()) return; await delay(15); }
  assert.fail("timed out waiting for " + description);
}

for (const lostSlot of [false, true]) test(lostSlot
  ? "a missing received slot is reconciled on server startup, preserving the reply and the original execution"
  : "remote result uses one execution, reconciles a lost HTTP receipt across both restarts and publishes the same preview once", {timeout: 30_000}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "remote-result-"));
  const workerId = crypto.randomUUID(), jobId = crypto.randomUUID(), cid = crypto.randomUUID();
  const workerRoot = path.join(root, "worker");
  const token = crypto.randomBytes(32).toString("base64url");
  const config = {
    projectRoot: process.cwd(), dataRoot: path.join(root, "data"), tenantRoot: path.join(root, "tenants"),
    username: "tester", passwordHash: bcrypt.hashSync("Password-Only-For-Test", 4),
    sessionSecret: crypto.randomBytes(32).toString("hex"), queueAutoStart: false,
  };
  const finalResponse = "[成功](#pp-status-success) 本次答复尾句完整。";
  const html = "<!doctype html><html><body><button>成功</button></body></html>";
  const manifest = JSON.stringify({ presentation_mode: "web", sha256: sha(html) });
  const corpus = [["file.txt", "first"], ["file.txt", "second"], ["index.html", html], ["index.html.pp-agent.json", manifest]];
  const calls: number[] = [];
  let instance: ReturnType<typeof createApp>, server: http.Server, socket: WebSocket;
  let origin = "", port = 0, executions = 0, clock = Date.now();
  let delivery: ResultDelivery;
  let fail: unknown;
  const offers: ResultOffer[] = [];
  const grants: number[][] = [];
  async function shutdown() {
    delivery?.disconnect();
    if (socket?.readyState === WebSocket.OPEN) { const closed = new Promise(resolve => socket.once("close", resolve)); socket.close(); await closed; }
    if (!server?.listening) return;
    instance.beginShutdown();
    instance.remoteWorkers.close();
    await instance.waitForBackgroundTasks();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    instance.db.close();
  }
  t.after(async () => { await shutdown(); fs.rmSync(root, { recursive: true, force: true }); });

  async function start() {
    instance = createApp(config);
    await instance.runner.recoverJobFinalizations();
    server = http.createServer(instance.app);
    instance.remoteWorkers.attach(server);
    await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
    origin = "http://127.0.0.1:" + port;
    if (!instance.db.getRemoteWorker(workerId))
      instance.db.createRemoteWorkerEnrollment(sha(token), new Date(Date.now() + 60_000).toISOString());
    const send = (data: unknown) => socket.send(JSON.stringify(data));
    delivery = new ResultDelivery({
      workerId, stateRoot: workerRoot, serverHttpUrl: origin,
      log: () => {}, now: () => clock,
      send: offer => {
        assert.equal(parseRemoteWorkerMessage(JSON.stringify(offer)).ok, true);
        offers.push(offer);
        send(offer);
      },
      upload: async (...args) => {
        const slot = args[4]!.slot!;
        calls.push(slot);
        const response = await uploadFile(...args);
        assert.equal(response.status, 201);
        if (calls.length === 1) throw new TransferError("ECONNRESET", "response", true, 5);
        return response;
      },
    });
    socket = new WebSocket(origin.replace("http:", "ws:") + "/api/remote-workers/connect");
    const auth = Promise.withResolvers<void>();
    socket.once("error", auth.reject);
    socket.once("open", () => send({ type: "hello", protocolVersion: 5, workerId, machineName: "fixture", platform: "win32-x64",
      workerVersion: "1.22.11", codexVersion: "test", enrollmentToken: token, capacity: 1, capabilities: { completeWorkflows: true } }));
    socket.on("message", raw => {
      const parsed = parseServerMessage(raw.toString());
      if (!parsed.ok) { fail = new Error("invalid gateway message " + JSON.parse(raw.toString()).type); return; }
      const message = parsed.message;
      if (message.type === "authenticated") {
        assert.equal(message.resultDelivery, 1);
        delivery.connect();
        send({ type: "heartbeat", activeJobs: [] });
        auth.resolve();
      }
      if (message.type === "run") {
        executions++;
        const pathToLease = path.join(config.dataRoot, "remote-worker-recovery", message.request.jobId + ".json");
        const lease = fs.readFileSync(pathToLease, "utf8");
        assert.equal(lease.includes(message.request.transferToken), false);
        assert.deepEqual(JSON.parse(lease).transferTokenHashes, [sha(message.request.transferToken)]);
        assert.equal(instance.remoteWorkers.authorizeArtifactUpload(message.request.jobId, message.request.transferToken), false);
        void delivery.capture(message.request.jobId, message.request.resultDeliveryId!, finalResponse, new AbortController().signal, async take => {
          for (const [index, [name, data]] of corpus.entries()) {
            const file = path.join(root, String(index));
            fs.writeFileSync(file, data);
            await take(file, name);
            fs.unlinkSync(file);
          }
          return [];
        }).catch(error => { fail = error; });
      }
      if (message.type === "result_grant" || message.type === "result_release" || message.type === "result_request") {
        if (message.type === "result_grant") grants.push(message.confirmed);
        void delivery.control(message).catch(error => { fail = error; });
      }
    });
    await auth.promise;
  }
  await start();
  const now = new Date().toISOString();
  instance!.db.createUser({ id: HOST_ROOT_USER_ID, username: "owner", display_name: "OwnerFixture",
    password_hash: config.passwordHash, role: "owner", status: "active", created_at: now, updated_at: now });
  const project = instance!.db.createProject(crypto.randomUUID(), HOST_ROOT_USER_ID, "remote", root, "remote:" + workerId);
  instance!.db.createConversation(cid, "results", undefined, HOST_ROOT_USER_ID, project.id);
  const input = crypto.randomUUID();
  instance!.db.addMessage({ id: input, conversation_id: cid, role: "user", content: "模拟任务", created_at: new Date().toISOString() });
  instance!.db.createJob(jobId, cid, input, selection);
  instance!.db.updateJob(jobId, "running");
  instance!.db.updateConversation(cid, { status: "running" });
  await instance!.runner.run(jobId, cid, "模拟任务", [], selection);
  assert.ifError(fail);
  assert.equal(instance!.db.getJob(jobId)?.status, "delivering", instance!.db.getJob(jobId)?.error ?? "status");
  const preview = instance!.db.listMessages(cid).find(row => row.role === "assistant")!;
  assert.match(preview.content, /^\[处理中\].*尾句完整/);
  assert.doesNotMatch(preview.content, /pp-status-success/);
  assert.equal(instance!.db.countRunningJobsForExecutor("remote:" + workerId), 0);
  await until(() => instance.remoteWorkers.results.view(preview.id)?.state === "retrying" || !!fail, "receipt loss");
  assert.ifError(fail);
  assert.deepEqual(calls, [0]);
  assert.equal(instance!.remoteWorkers.results.view(preview.id)?.received, 1);
  const agent = request.agent(server!);
  const login = await agent.post("/api/auth/login").send({username: "owner", password: "Password-Only-For-Test"}).expect(200);
  const detail = await agent.get("/api/conversations/" + cid).expect(200);
  assert.equal(detail.body.messages.find((m: {id: string}) => m.id === preview.id).resultDelivery.total, 4);
  assert.ok(login.body.csrfToken);
  await shutdown();
  if (lostSlot) {
    const dir = path.join(config.dataRoot, "remote-result-staging", jobId);
    const slots = fs.readdirSync(dir);
    assert.equal(slots.length, 1);
    fs.unlinkSync(path.join(dir, slots[0]));
    fs.writeFileSync(path.join(dir, crypto.randomUUID() + ".part"), "interrupted");
  }
  clock += 10_000;
  await start();
  await until(() => !delivery.has(jobId) || !!fail, "verified and released").catch(error => {
    console.error({ calls, grants, state: instance.remoteWorkers.results.view(preview.id), status: instance.db.getJob(jobId)?.status });
    throw error;
  });
  assert.ifError(fail);
  assert.equal(executions, 1);
  assert.deepEqual(calls, lostSlot ? [0, 0, 1, 2, 3] : [0, 1, 2, 3]);
  assert.equal(grants.some(confirmed => confirmed.join() === "0"), !lostSlot);
  const db = instance!.db;
  assert.equal(db.getJob(jobId)?.status, "completed");
  assert.equal(db.getJob(jobId)?.finalization_state, "published");
  const replies = db.listMessages(cid).filter(row => row.role === "assistant");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].id, preview.id);
  assert.equal(replies[0].content, finalResponse);
  assert.equal(replies[0].agent_model, selection.model);
  assert.equal(replies[0].reasoning_effort, selection.reasoningEffort);
  const files = db.listFilesForMessage(preview.id);
  assert.equal(files.length, 3);
  assert.deepEqual(files.map(f => f.sha256).sort(), [sha("first"), sha("second"), sha(html)].sort());
  assert.equal(files.find(f => f.original_name === "index.html")?.presentation_mode, "web");
  assert.equal(db.getConversation(cid)?.latest_reply_status, "success");
  assert.equal(db.listEvents(jobId, 0).filter(e => e.event_type === "done").length, 1);
  assert.equal(fs.existsSync(path.join(config.dataRoot, "remote-result-staging", jobId)), false);
  assert.equal(fs.existsSync(path.join(workerRoot, "result-delivery-v1", jobId)), false);
  socket!.send(JSON.stringify(offers[0]));
  await delay(30);
  assert.equal(db.listMessages(cid).filter(row => row.role === "assistant").length, 1);
  assert.equal(executions, 1);
});

test("manual recovery, stop and a late authenticated receipt stay bound to the original Worker, Job and lease", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "result-retry-"));
  const instance = createApp({
    projectRoot: process.cwd(), dataRoot: path.join(root, "data"), tenantRoot: path.join(root, "tenants"),
    username: "tester", passwordHash: bcrypt.hashSync("test-only-password", 4),
    sessionSecret: crypto.randomBytes(32).toString("hex"), queueAutoStart: false,
  });
  const { db, remoteWorkers } = instance;
  const { results } = remoteWorkers;
  const workerId = crypto.randomUUID();
  const control: Array<{type: string; generation: number; token: string; jobId: string}> = [];
  const connections = Reflect.get(remoteWorkers, "connections");
  const credentialId = crypto.randomUUID();
  connections.set(workerId, { workerId, credentialId, resultDelivery: true, socket: {
    readyState: WebSocket.OPEN, send: (wire: string) => { assert.ok(parseServerMessage(wire).ok); control.push(JSON.parse(wire)); },
  } });
  t.after(async () => {
    connections.delete(workerId);
    instance.beginShutdown(); remoteWorkers.close(); await instance.waitForBackgroundTasks(); db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const now = new Date().toISOString();
  db.createUser({ id: HOST_ROOT_USER_ID, username: "owner", display_name: "OwnerFixture",
    password_hash: bcrypt.hashSync("test-only-password", 4), role: "owner", status: "active", created_at: now, updated_at: now });
  db.registerRemoteWorker({ id: workerId, machine_name: "fixture", platform: "test", protocol_version: 5,
    worker_version: "1.22.11", worker_release: null, worker_commit: null, worker_update_capable: 0, codex_version: "test", capacity: 1 });
  db.issueRemoteWorkerCredential(workerId, credentialId, sha(crypto.randomBytes(32)));
  const project = db.createProject(crypto.randomUUID(), HOST_ROOT_USER_ID, "remote", root, "remote:" + workerId);
  const client = request.agent(instance.app);
  const csrf = (await client.post("/api/auth/login").send({username: "owner", password: "test-only-password"}).expect(200)).body.csrfToken;
  const other = request.agent(instance.app);
  const otherCsrf = (await other.post("/api/auth/login").send({username: "tester", password: "test-only-password"}).expect(200)).body.csrfToken;
  function wait() {
    const cid = crypto.randomUUID(), jobId = crypto.randomUUID(), deliveryId = crypto.randomUUID(), input = crypto.randomUUID();
    db.createConversation(cid, "original", undefined, HOST_ROOT_USER_ID, project.id);
    db.addMessage({ id: input, conversation_id: cid, role: "user", content: "模拟", created_at: now });
    db.createJob(jobId, cid, input, selection);
    db.updateJob(jobId, "running");
    assert.ok(results.waitForReceipt(workerId, jobId, deliveryId));
    db.workflows.settled(jobId);
    const message = db.listMessages(cid).find(row => row.role === "assistant")!;
    assert.equal(results.view(message.id)?.state, "waiting");
    const offer: ResultOffer = { type: "result_offer", jobId, deliveryId,
      progress: {state:"ready", attempt:0, generation:0, retryAt:0},
      manifest: { finalResponse: "[成功](#pp-status-success) 完整内容", omittedArtifacts: [],
        files: [{ name:"sample.txt", mimeType:"text/plain", size:3, sha256:sha("abc") }] } };
    return { cid, jobId, deliveryId, message, offer };
  }
  const first = wait();
  const { cid, jobId, deliveryId, message, offer } = first;
  results.offer(crypto.randomUUID(), offer);
  results.offer(workerId, { ...offer, deliveryId: crypto.randomUUID() });
  assert.equal(results.view(message.id)?.state, "waiting");
  assert.equal(control.length, 0);
  results.offer(workerId, offer);
  assert.equal(results.view(message.id)?.state, "sending");
  const initial = control.at(-1)!;
  assert.equal(initial.type, "result_grant");
  assert.ok(results.authorize(jobId, initial.token));
  assert.equal(results.authorize(crypto.randomUUID(), initial.token), false);
  results.offer(workerId, { type: "result_offer", jobId, deliveryId, progress: {
    state: "paused", attempt: 6, generation:0, retryAt:0, diagnostic: {
      stage:"response", bytes:3, elapsedMs:123, code:"HTTP_503", requestId:crypto.randomUUID(),
    },
  } });
  assert.equal(results.view(message.id)?.state, "paused");
  assert.equal(results.authorize(jobId, initial.token), false);
  const url = "/api/jobs/" + jobId + "/result/retry";
  await other.post(url).set("X-CSRF-Token", otherCsrf).expect(404);
  await Promise.all([1,2].map(() => client.post(url).set("X-CSRF-Token", csrf).expect(200)));
  assert.equal(control.filter(m => m.type === "result_request").length, 1);
  assert.equal(results.view(message.id)?.state, "requested");
  results.offer(workerId, offer);
  const next = control.at(-1)!;
  assert.equal(next.generation, 1);
  assert.notEqual(initial.token, next.token);
  assert.equal(results.authorize(jobId, initial.token), false);
  const put = (data: string, token: string) => request(instance.app).put("/api/remote-worker-files/" + jobId + "/output")
    .set("Authorization", "Bearer " + token).set("X-Delivery-Slot", "0").set("X-File-Name", "sample.txt").set("Content-Type", "text/plain").send(data);
  await put("abc", initial.token).expect(404);
  await put("xyz", next.token).expect(422);
  assert.equal(results.view(message.id)?.received, 0);
  await put("abc", next.token).expect(201);
  await instance.waitForBackgroundTasks();
  assert.equal(db.getJob(jobId)?.status, "completed");
  assert.equal(db.listFilesForMessage(message.id).length, 1);
  assert.equal(db.listMessages(cid).filter(row => row.role === "assistant").length, 1);
  assert.equal(control.some(m => m.type === "run"), false);
  assert.equal(results.authorize(jobId, next.token), false);

  const beforeReplay = control.length;
  results.offer(workerId, { ...offer, deliveryId: crypto.randomUUID() });
  assert.equal(control.length, beforeReplay, "a completed job never authorizes a different nonce");
  results.offer(workerId, offer);
  assert.equal(control.at(-1)!.type, "result_release");
  assert.equal(control.length, beforeReplay + 1);
  assert.equal(db.listFilesForMessage(message.id).length, 1);

  const rotated = wait();
  results.offer(workerId, rotated.offer);
  const outdated = control.at(-1)!;
  assert.ok(results.authorize(rotated.jobId, outdated.token));
  const newCredential = crypto.randomUUID();
  db.issueRemoteWorkerCredential(workerId, newCredential, sha(crypto.randomBytes(32)));
  assert.equal(results.authorize(rotated.jobId, outdated.token), false);
  results.offer(workerId, rotated.offer);
  assert.equal(control.at(-1), outdated, "a retired socket cannot receive a new grant");
  connections.get(workerId).credentialId = newCredential;
  results.offer(workerId, rotated.offer);
  const replacement = control.at(-1)!;
  assert.notEqual(replacement.token, outdated.token);
  assert.ok(results.authorize(rotated.jobId, replacement.token));
  results.stop(rotated.jobId);

  const blocked = wait();
  results.offer(workerId, blocked.offer);
  const failedOffer: ResultOffer = { ...blocked.offer, progress: { generation:0, attempt:1, state:"blocked", retryAt:0,
    diagnostic:{ stage:"response", code:"HTTP_413", requestId:crypto.randomUUID(), elapsedMs:25, bytes:3 } } };
  const beforeBlock = control.length;
  results.offer(workerId, failedOffer);
  results.offer(workerId, failedOffer);
  assert.equal(control.length, beforeBlock, "a capacity refusal never starts automatic retries");
  assert.equal(results.view(blocked.message.id)?.retryAllowed, true);
  assert.ok(results.retry(blocked.jobId, 0));
  assert.equal(control.at(-1)?.type, "result_request");
  assert.equal(results.stop(blocked.jobId, "cancelled", 0), false, "stale stop cannot discard a newer retry");
  results.offer(workerId, failedOffer);
  assert.equal(control.at(-1)?.generation, 1);
  assert.ok(results.stop(blocked.jobId, "cancelled", 1));

  const unsealed = wait();
  results.offer(workerId, { ...unsealed.offer, progress: { ...failedOffer.progress,
    diagnostic: { ...failedOffer.progress.diagnostic!, stage:"snapshot", code:"CAPACITY" } } });
  assert.equal(results.view(unsealed.message.id)?.retryAllowed, false);
  assert.equal(results.retry(unsealed.jobId, 0), false);
  assert.ok(results.stop(unsealed.jobId));

  const stopped = wait();
  results.offer(workerId, stopped.offer);
  const originalGrant = control.at(-1)!;
  await client.post("/api/jobs/" + stopped.jobId + "/result/stop").set("X-CSRF-Token", csrf).expect(200);
  assert.equal(results.authorize(stopped.jobId, originalGrant.token), false);
  assert.equal(db.getJob(stopped.jobId)?.status, "cancelled");
  assert.equal(results.retry(stopped.jobId), false);
  results.offer(workerId, stopped.offer);
  assert.equal(db.listFilesForMessage(stopped.message.id).length, 0);
  assert.match(db.getMessage(stopped.message.id)!.content, /部分完成/);

  const expired = wait();
  results.offer(workerId, expired.offer);
  db.sqlite.prepare("UPDATE remote_result_deliveries SET expires_at=0 WHERE job_id=?").run(expired.jobId);
  results.sweep();
  assert.equal(results.view(expired.message.id)?.state, "expired");
  assert.equal(results.retry(expired.jobId), false);
  assert.equal(results.offer(workerId, expired.offer), true);
  assert.equal(db.listFilesForMessage(expired.message.id).length, 0);

  const superseded = wait();
  const later = crypto.randomUUID();
  db.addMessage({ id: later, conversation_id: superseded.cid, role: "user", content: "后续任务", created_at: new Date().toISOString() });
  db.createJob(crypto.randomUUID(), superseded.cid, later, selection);
  results.offer(workerId, superseded.offer);
  assert.equal(results.view(superseded.message.id)?.state, "uncertain");
  assert.doesNotMatch(db.getMessage(superseded.message.id)!.content, /完整内容/);
  assert.equal(db.listFilesForMessage(superseded.message.id).length, 0);

  // A pre-upgrade Worker has no slot protocol. Its active execution can
  // finish with its original transfer token, but only under its live device
  // credential. The disk lease is upgraded before exposing any input or PUT.
  const legacyJob = crypto.randomUUID(), legacyConversation = crypto.randomUUID(), legacyInput = crypto.randomUUID();
  db.createConversation(legacyConversation, "legacy", undefined, HOST_ROOT_USER_ID, project.id);
  db.addMessage({ id: legacyInput, conversation_id: legacyConversation, role: "user", content: "legacy", created_at: now });
  db.createJob(legacyJob, legacyConversation, legacyInput, selection);
  db.updateJob(legacyJob, "running");
  const legacyToken = crypto.randomBytes(32).toString("base64url");
  const recovery = path.join(root, "data", "remote-worker-recovery", legacyJob + ".json");
  fs.mkdirSync(path.dirname(recovery), { recursive: true });
  fs.writeFileSync(recovery, JSON.stringify({ version: 1, jobId: legacyJob, workerId, transferToken: legacyToken,
    inputFileIds: [], artifacts: [], uploadedBytes: 0 }), { mode: 0o600 });
  const recovering = remoteWorkers.resume(legacyJob, workerId, {
    onThreadStarted() {}, onContextUsage() {}, onProgress() {}, onQuotaUsage() {},
  });
  const updatedLease = fs.readFileSync(recovery, "utf8");
  assert.ok(!updatedLease.includes(legacyToken));
  assert.ok(JSON.parse(updatedLease).transferTokenHashes.includes(sha(legacyToken)));
  assert.equal(remoteWorkers.authorizeArtifactUpload(legacyJob, legacyToken), true);
  assert.equal(remoteWorkers.authorizeArtifactUpload(legacyJob, initial.token), false);
  db.issueRemoteWorkerCredential(workerId, crypto.randomUUID(), sha(crypto.randomBytes(32)));
  assert.equal(remoteWorkers.authorizeArtifactUpload(legacyJob, legacyToken), false);
  Reflect.get(remoteWorkers, "failJob").call(remoteWorkers, legacyJob, new Error("test shutdown"));
  await assert.rejects(recovering, /test shutdown/);
  remoteWorkers.release(legacyJob);
  assert.equal(fs.existsSync(recovery), false);
});
