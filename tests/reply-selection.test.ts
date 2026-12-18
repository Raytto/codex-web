import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../server/app.js";
import { AppDatabase, type MessageRow } from "../server/db.js";
import { migrateReplySelections, rememberRunSelection, replySelections } from "../server/reply-selection.js";

const initial = { model: "retired-selection", reasoningEffort: "medium" } as const;
const first = { model: "fixture-alpha", reasoningEffort: "high" } as const;
const second = { model: "fixture-beta", reasoningEffort: "xhigh" } as const;
const message = (conversationId: string, role: MessageRow["role"], index: number): MessageRow => ({
  id: randomUUID(), conversation_id: conversationId, role, content: "same text",
  created_at: new Date(Date.UTC(2026, 11, 19, 12, 0, index)).toISOString(),
});
const fields = (row: MessageRow) => [row.agent_model, row.reasoning_effort];

test("actual execution selection follows its own reply, active job and cursor across retries", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reply-selection-"));
  const password = randomUUID();
  const app = createApp({ projectRoot: process.cwd(), dataRoot: path.join(root, "data"), tenantRoot: path.join(root, "tenants"),
    username: "fixture-user", passwordHash: bcrypt.hashSync(password, 4), sessionSecret: randomBytes(32).toString("hex"),
    queueAutoStart: false, basePath: "" });
  const { db } = app;
  t.after(async () => {
    app.beginShutdown(); app.remoteWorkers.close(); await app.waitForBackgroundTasks(); db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const client = request.agent(app.app);
  await client.post("/api/auth/login").send({ username: "fixture-user", password }).expect(200);
  const cid = db.createConversation(randomUUID(), "execution").id;
  const other = db.createConversation(randomUUID(), "foreign").id;
  const endpoint = "/api/conversations/" + cid;
  const input = message(cid, "user", 0);
  db.addMessage(input);
  const job = db.createJob(randomUUID(), cid, input.id, initial);
  db.updateJob(job.id, "running");
  assert.throws(() => rememberRunSelection(db.sqlite, job.id, other, first), /no longer belongs/);
  for (let n = 0; n < 5; n++) rememberRunSelection(db.sqlite, job.id, cid, first);
  rememberRunSelection(db.sqlite, job.id, cid, second);
  const active = (await client.get(endpoint).expect(200)).body.activeJob;
  assert.equal(active.id, job.id);
  assert.deepEqual(fields(active), [second.model, second.reasoningEffort]);
  assert.equal(db.getJob(job.id)?.agent_model, initial.model);
  const reply = message(cid, "assistant", 1);
  const payload = { message: reply, files: [] };
  db.stageJobFinalization(job.id, payload);
  db.markJobFilesReady(job.id, payload);
  db.finalizeJob(job.id, cid, payload);
  db.finalizeJob(job.id, cid, payload);
  db.publishJobFinalization(job.id);
  db.updateConversation(cid, { agentSelection: first });
  assert.throws(() => rememberRunSelection(db.sqlite, job.id, cid, first), /no longer belongs/);
  assert.equal(replySelections(db.sqlite, other, [reply.id]).size, 0);
  const latest = (await client.get(endpoint + "?limit=1").expect(200)).body.messages[0];
  assert.deepEqual(fields(latest), [second.model, second.reasoningEffort]);
  assert.equal(latest.id, reply.id);
  assert.equal(latest.job_id, undefined);
  const unlinked = message(cid, "assistant", 2);
  db.addMessage(unlinked);
  const next = (await client.get(endpoint + "?limit=1").expect(200)).body;
  assert.equal(next.messagePage.nextCursor, unlinked.id);
  assert.deepEqual(fields(next.messages[0]), [undefined, undefined]);
  const prior = (await client.get(endpoint + "/messages?limit=2&before=" + next.messagePage.nextCursor).expect(200)).body;
  assert.deepEqual(prior.messages.map((r: MessageRow) => r.id), [input.id, reply.id]);
  assert.deepEqual(prior.messages.map(fields), [[undefined, undefined], [second.model, second.reasoningEffort]]);
});

test("remote preview gets its selection only at receipt commit, survives publication and restart", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "remote-reply-selection-"));
  let db = new AppDatabase(root, undefined, false);
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const conversation = db.createConversation(randomUUID(), "remote");
  const cid = conversation.id;
  const job = db.createJob(randomUUID(), cid, undefined, initial);
  db.updateJob(job.id, "running");
  rememberRunSelection(db.sqlite, job.id, cid, first);
  const reply = message(cid, "assistant", 1);
  const payload = { message: reply, files: [] };
  db.addMessage({ ...reply, content: "preview" });
  db.sqlite.prepare("UPDATE jobs SET status='delivering' WHERE id=?").run(job.id);
  db.sqlite.prepare(`INSERT INTO remote_result_deliveries
    (job_id,worker_id,user_id,project_id,delivery_id,message_id,state,total,expires_at)
    VALUES(?,'worker',?,'project',?,?,'verifying',0,?)`).run(job.id, conversation.user_id, randomUUID(), reply.id, Date.now() + 60000);
  assert.deepEqual(fields(db.listMessages(cid)[0]), [undefined, undefined]);
  db.stageJobFinalization(job.id, payload);
  db.markJobFilesReady(job.id, payload);
  assert.throws(() => db.finalizeJob(job.id, cid, payload), /ownership/);
  assert.deepEqual(fields(db.listMessages(cid)[0]), [undefined, undefined]);
  db.finalizeJob(job.id, cid, payload, 1024 * 1024);
  db.publishJobFinalization(job.id);
  assert.equal(db.sqlite.prepare("SELECT 1 FROM remote_result_deliveries WHERE job_id=?").get(job.id), undefined);
  assert.equal(db.getJob(job.id)?.finalization_payload, null);
  db.close();
  db = new AppDatabase(root, undefined, false);
  assert.deepEqual(fields(db.listMessagesPage(cid)!.messages[0]), [first.model, first.reasoningEffort]);
  assert.equal(db.listMessages(cid)[0].content, reply.content);
});

test("migration accepts scoped terminal, choice and voice receipts, and skips ambiguous or missing evidence", t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE conversations(id TEXT PRIMARY KEY);
    INSERT INTO conversations VALUES('a'),('b');
    CREATE TABLE jobs(id TEXT PRIMARY KEY,conversation_id TEXT,status TEXT,agent_model TEXT,reasoning_effort TEXT,finalization_state TEXT,finalization_payload TEXT);
    CREATE TABLE messages(id TEXT PRIMARY KEY,conversation_id TEXT,role TEXT,final_choice_json TEXT);
    CREATE TABLE job_event_sequences(job_id TEXT PRIMARY KEY,high_water INTEGER);
    CREATE TABLE job_events(job_id TEXT,seq INTEGER,event_type TEXT,payload TEXT,PRIMARY KEY(job_id,seq));
    CREATE TABLE conversation_voice_results(job_id TEXT PRIMARY KEY,message_id TEXT,conversation_id TEXT);
  `);
  const cases = ["done", "voice", "choice", "recovery", "foreign", "ambiguous", "duplicate", "malformed", "unknown", "user", "failed", "pruned"];
  for (const key of cases) {
    sql.prepare("INSERT INTO jobs(id,conversation_id,status,agent_model,reasoning_effort) VALUES(?,?,?,?,?)").run(key, "a", key === "failed" ? "failed" : "completed", key, "high");
    sql.prepare("INSERT INTO messages VALUES(?,?,?,?)").run(key, key === "foreign" ? "b" : "a",
      key === "user" ? "user" : "assistant", key === "choice" ? JSON.stringify({ jobId: key }) : null);
    sql.prepare("INSERT INTO job_event_sequences VALUES(?,15)").run(key);
    if (["choice", "voice", "unknown", "recovery"].includes(key)) continue;
    const value = key === "malformed" ? "{" : JSON.stringify({ status: "completed", messageId: key === "duplicate" ? "ambiguous" : key });
    sql.prepare("INSERT INTO job_events VALUES(?,?,'done',?)").run(key, key === "pruned" ? 1 : 15, value);
  }
  sql.exec(`
    INSERT INTO conversation_voice_results VALUES('voice','voice','a'),('done','done','a');
    UPDATE messages SET final_choice_json='{' WHERE id='malformed';
    UPDATE jobs SET finalization_state='db_committed',finalization_payload='{"message":{"id":"recovery"}}' WHERE id='recovery';
  `);
  migrateReplySelections(sql);
  const mapped = replySelections(sql, "a", cases);
  assert.deepEqual([...mapped.keys()].sort(), ["choice", "done", "recovery", "voice"]);
  assert.equal(mapped.get("voice")?.agent_model, "voice");
  assert.equal(replySelections(sql, "b", cases).size, 0);
  sql.exec("DELETE FROM job_events");
  assert.deepEqual(replySelections(sql, "a", cases), mapped);
});

test("system messages and cancellation summaries never inherit an execution label", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "non-model-message-"));
  const db = new AppDatabase(root, undefined, false);
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const cid = db.createConversation(randomUUID(), "system").id;
  const job = db.createJob(randomUUID(), cid, undefined, first);
  db.updateJob(job.id, "running");
  rememberRunSelection(db.sqlite, job.id, cid, first);
  const system = { message: message(cid, "system", 1), files: [] };
  db.stageJobFinalization(job.id, system);
  db.markJobFilesReady(job.id, system);
  db.finalizeJob(job.id, cid, system);
  db.publishJobFinalization(job.id);
  assert.equal(db.getJob(job.id)?.status, "completed");
  assert.equal(db.getMessage(system.message.id)?.role, "system");
  const other = db.createConversation(randomUUID(), "stopped").id;
  const cancelled = db.createJob(randomUUID(), other, undefined, second);
  db.updateJob(cancelled.id, "running");
  rememberRunSelection(db.sqlite, cancelled.id, other, second);
  db.finishJob(cancelled.id, other, "cancelled");
  const summary = message(other, "assistant", 2);
  db.addMessage(summary);
  db.appendEvent(cancelled.id, "cancellation_summary", { recorded: true });
  assert.deepEqual(fields(db.listMessagesPage(other)!.messages[0]), [undefined, undefined]);
  assert.equal(db.sqlite.prepare("SELECT 1 FROM job_reply_selections WHERE message_id IS NOT NULL").get(), undefined);
});
