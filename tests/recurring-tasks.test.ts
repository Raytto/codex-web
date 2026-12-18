import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import request from "supertest";
import { AppDatabase, LEGACY_USER_ID } from "../server/db.js";
import { createApp } from "../server/app.js";
import { RecurringStore, RecurringConflict } from "../server/recurring-store.js";
import { validateRecurrence, nextOccurrence } from "../server/recurrence.js";
import type { Recurrence, RecurringInput } from "../src/recurring-types.js";
const id = () => crypto.randomUUID();
const schedule: Recurrence = { kind: "interval", timeZone: "Asia/Shanghai", time: "09:00", intervalMinutes: 1, weekdays: [1,3,5], monthDay: 31 };
const input: RecurringInput = { name: "Repeat test", prompt: "Only reply OK", model: "gpt-6-sol", reasoningEffort: "medium", maxRuns: null, schedule };
const start = Date.parse("2026-10-10T00:00:00Z");
function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "recurring-"));
  const db = new AppDatabase(root), store = new RecurringStore(db);
  const project = db.createProject(id(), LEGACY_USER_ID, "repeat", root, "tenant-local");
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { db, store, root, project, task: store.create(LEGACY_USER_ID, project.id, input, start) };
}
test("calendar rules use wall time, skip absent month dates, and handle DST gaps/folds", () => {
  assert.equal(nextOccurrence({ ...schedule, kind: "daily" }, start), "2026-10-10T01:00:00.000Z");
  assert.equal(nextOccurrence({ ...schedule, kind: "weekly" }, start), "2026-10-12T01:00:00.000Z");
  assert.equal(nextOccurrence({ ...schedule, kind: "monthly" }, Date.parse("2026-04-01T00:00Z")), "2026-05-31T01:00:00.000Z");
  const ny = { ...schedule, kind: "daily" as const, timeZone: "America/New_York", time: "02:30" };
  assert.equal(nextOccurrence(ny, Date.parse("2026-03-08T05:00Z")), "2026-03-09T06:30:00.000Z");
  assert.equal(nextOccurrence({ ...ny, time: "01:30" }, Date.parse("2026-11-01T04:00Z")), "2026-11-01T05:30:00.000Z");
  assert.equal(nextOccurrence({ ...ny, time: "01:30" }, Date.parse("2026-11-01T05:30Z")), "2026-11-02T06:30:00.000Z");
  assert.throws(() => validateRecurrence({ ...schedule, intervalMinutes: 0 }));
  assert.throws(() => validateRecurrence({ ...schedule, timeZone: "Mars" }));
  assert.throws(() => validateRecurrence({ ...schedule, kind: "weekly", weekdays: [] }));
});
test("a due occurrence is atomic, unique across connections and survives reopening", t => {
  const f = fixture(t), second = new AppDatabase(f.root, undefined, false), s2 = new RecurringStore(second);
  t.after(() => second.close());
  assert.equal(f.store.fire(LEGACY_USER_ID, f.task.id, start), null);
  const conversation = f.store.fire(LEGACY_USER_ID, f.task.id, start + 60000)!;
  assert.ok(conversation);
  assert.equal(s2.fire(LEGACY_USER_ID, f.task.id, start + 60000), null);
  assert.equal(s2.get(LEGACY_USER_ID, f.task.id)?.runCount, 1);
  assert.equal(s2.get(LEGACY_USER_ID, f.task.id)?.nextRunAt, "2026-10-10T00:02:00.000Z");
  const pending = f.db.listPendingPrompts(conversation)[0];
  const job = f.db.materializePendingPrompt(pending.id, id(), id())!;
  assert.equal(f.db.getMessage(job.message_id!)?.is_scheduled, 1);
  assert.equal(job.agent_model, input.model);
  assert.equal(job.reasoning_effort, input.reasoningEffort);
});
test("editing a remote recurring model leaves the active job and next due time intact", t => {
  const { db, store, project, task } = fixture(t);
  db.sqlite.prepare("UPDATE projects SET executor_id=? WHERE id=?").run("remote:" + id(), project.id);
  const cid = store.fire(LEGACY_USER_ID, task.id, start + 60000)!;
  const job = db.materializePendingPrompt(db.listPendingPrompts(cid)[0].id, id(), id())!;
  const before = store.get(LEGACY_USER_ID, task.id)!;
  const saved = store.update(LEGACY_USER_ID, task.id, before.revision,
    { ...input, model: "synthetic-followup-model", reasoningEffort: "high" }, "active", start + 70000)!;
  assert.equal(saved.model, "synthetic-followup-model");
  assert.equal(saved.reasoningEffort, "high");
  assert.equal(saved.nextRunAt, before.nextRunAt);
  assert.equal(saved.runCount, before.runCount);
  assert.equal(db.getJob(job.id)?.agent_model, input.model);
  assert.throws(() => store.update(LEGACY_USER_ID, task.id, before.revision, input, "active"), RecurringConflict);
});
test("stopping or failing a run never cancels future schedules; overlap and downtime cannot pile up", t => {
  const f = fixture(t), user = LEGACY_USER_ID;
  const c1 = f.store.fire(user, f.task.id, start + 60000)!;
  assert.equal(f.store.fire(user, f.task.id, start + 120000), null);
  assert.equal(f.store.runs(user, f.task.id)[0].status, "skipped");
  assert.equal(f.store.get(user, f.task.id)?.runCount, 1);
  f.db.deletePendingPromptsForConversation(c1); // same persistence effect as Stop before dispatch
  const c2 = f.store.fire(user, f.task.id, start + 180000)!;
  const pending = f.db.listPendingPrompts(c2)[0], job = f.db.materializePendingPrompt(pending.id, id(), id())!;
  f.db.sqlite.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(job.id);
  const c3 = f.store.fire(user, f.task.id, start + 86400000)!;
  assert.ok(c3); assert.notEqual(c3, c2);
  assert.equal(f.store.get(user, f.task.id)?.nextRunAt, "2026-10-11T00:01:00.000Z");
  assert.equal(f.store.get(user, f.task.id)?.runCount, 3);
  assert.equal(f.store.runs(user, f.task.id).length, 4);
});
test("rollback leaves no half-created conversation, queue item or advanced clock", t => {
  const f = fixture(t), create = f.db.createPendingPrompt.bind(f.db), before = f.db.listConversations().length;
  f.db.createPendingPrompt = () => { throw new Error("injected crash"); };
  assert.throws(() => f.store.fire(LEGACY_USER_ID, f.task.id, start + 60000), /injected/);
  assert.equal(f.db.listConversations().length, before); assert.equal(f.store.get(LEGACY_USER_ID, f.task.id)?.runCount, 0);
  f.db.createPendingPrompt = create;
  assert.ok(f.store.fire(LEGACY_USER_ID, f.task.id, start + 60000));
});
test("revision conflicts, pause/resume, finite counts, deletion and archived project are durable", t => {
  const f = fixture(t), user = LEGACY_USER_ID;
  const paused = f.store.update(user, f.task.id, 1, input, "paused", start)!;
  assert.equal(f.store.fire(user, f.task.id, start + 60000), null);
  assert.throws(() => f.store.update(user, f.task.id, 1, input, "active"), RecurringConflict);
  assert.throws(() => f.store.remove(user, f.task.id, 1), RecurringConflict);
  const limited = { ...input, maxRuns: 1 };
  const resumed = f.store.update(user, f.task.id, paused.revision, limited, "active", start + 86400000)!;
  assert.ok(f.store.fire(user, f.task.id, Date.parse(resumed.nextRunAt!)));
  const done = f.store.get(user, f.task.id)!;
  assert.equal(done.state, "completed"); assert.equal(done.nextRunAt, null);
  f.store.remove(user, done.id, done.revision);
  assert.equal(f.store.get(user, done.id), undefined); assert.ok(f.db.listConversations().length);
  const extra = f.store.create(user, f.project.id, input, start);
  f.db.archiveProjectForUser(f.project.id, user);
  assert.equal(f.store.due(start + 60000).length, 0);
  assert.equal(f.store.fire(user, extra.id, start + 60000), null);
});
test("routes enforce owner, CSRF, model selection, revision and project archive guard", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "recurring-api-")), password = "test-password";
  const app = createApp({ projectRoot: process.cwd(), dataRoot: path.join(root,"data"), tenantRoot: path.join(root,"tenants"), queueAutoStart: false, username: "member", passwordHash: bcrypt.hashSync(password,4), sessionSecret: "test-recurring-secret-long-enough-for-fixture", minimumFreeDiskBytes: 0 });
  t.after(() => { app.beginShutdown(); app.db.close(); fs.rmSync(root,{recursive:true,force:true}); });
  const agent = request.agent(app.app), login = await agent.post("/api/auth/login").send({ username:"member", password }).expect(200), csrf = login.body.csrfToken;
  const project = app.db.createProject(id(), LEGACY_USER_ID, "API fixture", root, "tenant-local"), endpoint = `/api/projects/${project.id}/recurring-tasks`;
  const options = await agent.get(`/api/agent-options?projectId=${project.id}`).expect(200);
  const body = { ...input, ...options.body.selection };
  await agent.post(endpoint).send(body).expect(403);
  await agent.post(endpoint).set("X-CSRF-Token",csrf).send({ ...body, model:"nonexistent" }).expect(400);
  await agent.post(endpoint).set("X-CSRF-Token",csrf).send({ ...body, maxRuns:0 }).expect(400);
  const created = await agent.post(endpoint).set("X-CSRF-Token",csrf).send(body).expect(201), task = created.body.task;
  await agent.post(`/api/projects/${project.id}/archive`).set("X-CSRF-Token",csrf).send({}).expect(409);
  await agent.patch(`/api/recurring-tasks/${task.id}`).set("X-CSRF-Token",csrf).send({ ...body, state:"paused", revision:0 }).expect(409);
  const paused = await agent.patch(`/api/recurring-tasks/${task.id}`).set("X-CSRF-Token",csrf).send({ ...body, state:"paused", revision:1 }).expect(200);
  const insert = app.db.sqlite.prepare("INSERT INTO recurring_runs(id,task_id,scheduled_at,outcome,reason,created_at) VALUES(?,?,?,'skipped','fixture',?)");
  for (let n = 0; n < 57; n++) { const time = new Date(start + n * 60000).toISOString(); insert.run(id(), task.id, time, time); }
  // Lightweight reads and state changes must remain usable even if history
  // queries fail; they also must not accidentally invoke the legacy 50-row path.
  const originalRuns = RecurringStore.prototype.runs;
  RecurringStore.prototype.runs = () => { throw new Error("history must be lazy"); };
  try {
    const detail = await agent.get(`/api/recurring-tasks/${task.id}?includeRuns=false`).expect(200);
    assert.equal(detail.body.task.id, task.id); assert.equal("runs" in detail.body, false);
    await agent.post(`/api/recurring-tasks/${task.id}/state`).set("X-CSRF-Token",csrf).send({revision:paused.body.task.revision,state:"paused"}).expect(200);
  } finally { RecurringStore.prototype.runs = originalRuns; }
  // Keep the existing revision checks below tied to the current task version.
  paused.body.task = new RecurringStore(app.db).get(LEGACY_USER_ID, task.id);
  const legacy = await agent.get(`/api/recurring-tasks/${task.id}`).expect(200);
  assert.equal(legacy.body.runs.length, 50);
  const history = `/api/recurring-tasks/${task.id}/runs`;
  const first = await agent.get(history).expect(200);
  assert.equal(first.body.runs.length, 5); assert.equal(first.body.runs[0].status, "skipped");
  const newer = new Date(start + 100 * 60000).toISOString(); insert.run(id(), task.id, newer, newer);
  const seen = [...first.body.runs.map((run: {id:string}) => run.id)];
  let cursor = first.body.nextCursor;
  while (cursor) {
    const page = await agent.get(history).query({before:cursor}).expect(200);
    assert.ok(page.body.runs.length <= 5);
    seen.push(...page.body.runs.map((run: {id:string}) => run.id)); cursor = page.body.nextCursor;
  }
  assert.equal(seen.length, 57); assert.equal(new Set(seen).size, 57);
  assert.equal((await agent.get(history).query({limit:20}).expect(200)).body.runs.length, 20);
  for (const limit of ["0", "21", "-1", "1.5", "bad"]) await agent.get(history).query({limit}).expect(400);
  await agent.get(history).query({before:"bad"}).expect(400);
  await agent.get(history).query({before:[newer,newer]}).expect(400);
  await request(app.app).get(history).expect(401);
  const other = id(), now = new Date().toISOString(); app.db.createUser({ id:other, username:"other",password_hash:"",display_name:"Other",role:"member",status:"active",created_at:now,updated_at:now });
  const privateProject = app.db.createProject(id(),other,"private",path.join(root,"other"),"tenant-local"), privateTask = new RecurringStore(app.db).create(other,privateProject.id,body);
  await agent.get(`/api/recurring-tasks/${privateTask.id}`).expect(404);
  await agent.get(`/api/recurring-tasks/${privateTask.id}/runs`).expect(404);
  await agent.patch(`/api/recurring-tasks/${privateTask.id}`).set("X-CSRF-Token",csrf).send({ ...body,state:"paused",revision:1 }).expect(404);
  await agent.delete(`/api/recurring-tasks/${privateTask.id}`).set("X-CSRF-Token",csrf).send({revision:1}).expect(404);
  app.db.sqlite.prepare("UPDATE recurring_tasks SET model='unavailable-model' WHERE id=?").run(task.id);
  await agent.post(`/api/recurring-tasks/${task.id}/state`).set("X-CSRF-Token",csrf).send({revision:paused.body.task.revision,state:"active"}).expect(400);
  const pausedUnavailable = await agent.post(`/api/recurring-tasks/${task.id}/state`).set("X-CSRF-Token",csrf).send({revision:paused.body.task.revision,state:"paused"}).expect(200);
  const list = await agent.get("/api/recurring-tasks").expect(200); assert.deepEqual(list.body.tasks.map((t:{id:string}) => t.id),[task.id]);
  await agent.delete(`/api/recurring-tasks/${task.id}`).set("X-CSRF-Token",csrf).send({revision:pausedUnavailable.body.task.revision}).expect(200);
  await agent.get(`/api/recurring-tasks/${task.id}`).expect(404);
  await agent.get(history).expect(404);
});
test("live scheduler recovers durable recurring tasks after restart while maintenance preserves their queue", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "recurring-live-")), dataRoot = path.join(root,"data");
  fs.mkdirSync(dataRoot,{recursive:true});fs.writeFileSync(path.join(dataRoot,".codex-update-maintenance"),"active\n");
  const seed = new AppDatabase(dataRoot), project = seed.createProject(id(),LEGACY_USER_ID,"live schedule",root,"tenant-local");
  const task = new RecurringStore(seed).create(LEGACY_USER_ID,project.id,input,Date.now()-120000);seed.close();
  const app = createApp({projectRoot:process.cwd(),dataRoot,tenantRoot:path.join(root,"tenants"),queueAutoStart:true,username:"member",passwordHash:bcrypt.hashSync("fixture",4),sessionSecret:"recurring-live-fixture-secret-at-least-32-characters"});
  t.after(()=>{app.beginShutdown();app.db.close();fs.rmSync(root,{recursive:true,force:true});});
  const store = new RecurringStore(app.db), deadline=Date.now()+4000;
  while (store.get(LEGACY_USER_ID,task.id)?.runCount===0 && Date.now()<deadline) await new Promise(r=>setTimeout(r,40));
  const current=store.get(LEGACY_USER_ID,task.id)!;assert.equal(current.runCount,1);assert.ok(Date.parse(current.nextRunAt!)>Date.now());
  const run=store.runs(LEGACY_USER_ID,task.id)[0];assert.equal(run.status,"queued");assert.equal(app.db.listActiveJobsForConversation(run.conversation_id!).length,0);
});
