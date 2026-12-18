import { TranscriptionService, type TranscriptionContext } from "../server/transcription.js";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../server/app.js";
import { AppDatabase, LEGACY_USER_ID as user } from "../server/db.js";
import { VoiceSubmissionService } from "../server/voice-submissions.js";
import { ensureTenantWorkspace } from "../server/paths.js";

const uuid = () => crypto.randomUUID();
// Voice intake normalizes unknown models. The target and its guides must use the same catalog entry.
const selection = { model: "gpt-6-astra", reasoningEffort: "high" };
const stamp = (n: number) => new Date(Date.now() - 60_000 + n).toISOString();

async function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pending-target-"));
  const tenantRoot = path.join(root, "tenants"), dataRoot = path.join(root, "data");
  const instance = createApp({ projectRoot: process.cwd(), dataRoot, tenantRoot, username: "fixture-user",
    passwordHash: bcrypt.hashSync("fixture", 4), sessionSecret: crypto.randomBytes(32).toString("hex"), queueAutoStart: false });
  const { db } = instance;
  t.after(async () => {
    instance.beginShutdown();
    await instance.waitForBackgroundTasks();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const agent = request.agent(instance.app);
  const csrf = (await agent.post("/api/auth/login").send({ username: "fixture-user", password: "fixture" }).expect(200)).body.csrfToken;
  const project = db.createProject(uuid(), user, "Test project", root, "remote:fixture-node");
  const cid = db.createConversation(uuid(), "fixture", selection, user, project.id).id;
  const post = (id: string, body: object) => agent.post(`/api/conversations/${cid}/pending-prompts/${id}/steer`)
    .set("X-CSRF-Token", csrf).send(body);
  const prompt = (label: string, voice = true) => {
    const id = uuid();
    db.createPendingPrompt(id, cid, label, selection, "quotation");
    if (voice) db.sqlite.prepare(`INSERT INTO voice_submissions(id,user_id,conversation_id,pending_prompt_id,client_recording_id,
      payload_hash,audio_json,state,created_at,updated_at) VALUES(?,?,?,?,?,'fixture','{}','completed',?,?)`)
      .run(uuid(), user, cid, id, uuid(), stamp(0), stamp(1));
    return id;
  };
  const attach = (pending: string) => {
    const name = uuid() + ".txt";
    const workspace = ensureTenantWorkspace(tenantRoot, user, cid);
    fs.writeFileSync(path.join(workspace, "uploads", name), "fixture");
    const id = uuid();
    db.addFile({ id, conversation_id: cid, message_id: null, pending_prompt_id: pending, kind: "upload",
      original_name: name, relative_path: "uploads/" + name, size: 7, mime_type: "text/plain", created_at: stamp(8) });
    return id;
  };
  const direct = () => {
    const id = prompt("direct"), slotAt = stamp(4);
    db.sqlite.prepare("UPDATE voice_submissions SET slot_at=? WHERE pending_prompt_id=?").run(slotAt, id);
    return { id, slotAt };
  };
  return { instance, root, dataRoot, db, cid, prompt, post, attach, direct, agent, csrf };
}

test("Remote: two guides bind to a slow first recording across the start gap; one job, ordered delivery and one receipt per guide", async t => {
  const { instance, db, cid, post, prompt, attach } = await fixture(t);
  const previous = db.createJob(uuid(), cid, undefined, selection);
  db.updateJob(previous.id, "completed");
  const anchor = prompt("first recording");
  const slot = stamp(3);
  db.sqlite.prepare("UPDATE voice_submissions SET state='processing',slot_at=? WHERE pending_prompt_id=?")
    .run(slot, anchor);
  db.sqlite.prepare("UPDATE pending_prompts SET status='editing' WHERE id=?").run(anchor);
  const a = prompt("eleven fifty one"), b = prompt("eleven fifty five");
  const file = attach(a);
  const guides: { job: string; text: string; files: string[] }[] = [];
  instance.remoteWorkers.steer = async (job, text, files = []) => {
    guides.push({ job, text, files: files.map(f => fs.readFileSync(f.absolutePath, "utf8")) });
    return uuid();
  };
  const body = { action: "steer", targetPendingId: anchor, targetSlotAt: slot };
  for (const id of [a, a, b]) {
    const response = await post(id, body).expect(202);
    assert.equal(response.body.pendingPrompt.voiceSubmission.steer_action, "steer");
    assert.equal(response.body.pendingPrompt.target_pending_id, anchor);
    assert.equal(response.body.pendingPrompt.target_slot_at, slot);
  }
  await post(a, { action: "insert", targetJobId: null }).expect(409);
  await post(a, { targetJobId: null }).expect(409);
  await instance.waitForBackgroundTasks();
  assert.equal(db.listActiveJobsForConversation(cid).length, 0);
  assert.equal(db.materializePendingPrompt(a, uuid(), uuid()), undefined);
  assert.deepEqual(db.listDispatchablePendingPrompts(), []);
  db.sqlite.prepare("UPDATE voice_submissions SET state='completed' WHERE pending_prompt_id=?").run(anchor);
  db.sqlite.prepare("UPDATE pending_prompts SET status='queued' WHERE id=?").run(anchor);
  assert.deepEqual(db.listDispatchablePendingPrompts().map(row => row.id), [anchor]);
  const job = db.materializePendingPrompt(anchor, uuid(), uuid())!;
  await Promise.all([instance.voiceSubmissions.pump(), instance.voiceSubmissions.pump()]);
  assert.equal(db.listActiveJobsForConversation(cid).length, 1);
  assert.equal(job.message_id, anchor);
  assert.equal(db.getPendingPrompt(a)?.voiceSubmission?.target_job_id, job.id);
  assert.equal(db.getPendingPrompt(b)?.voiceSubmission?.target_job_id, job.id);
  assert.equal(guides.length, 0);
  // A text guide on a stale page arrives after the anchor became a job.
  const c = prompt("late text", false);
  await post(c, body).expect(202);
  assert.equal(db.getPendingPrompt(c)?.target_job_id, job.id);
  db.updateJob(job.id, "running");
  const until = Date.now() + 5000;
  while (guides.length < 3 && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
  await instance.voiceSubmissions.wait();
  assert.deepEqual(guides.map(g => g.job), [job.id, job.id, job.id]);
  for (const [i, text] of ["eleven fifty one", "eleven fifty five", "late text"].entries()) {
    assert.equal(guides[i].text.includes(text), true);
    assert.match(guides[i].text, /quotation/);
  }
  assert.deepEqual(guides[0].files, ["fixture"]);
  assert.equal(db.getFile(file)?.message_id, a);
  for (const id of [a, b, c]) {
    assert.equal(db.getMessage(id)?.voice_delivery, "steer");
    assert.equal((await post(id, body).expect(200)).body.mode, "steer");
  }
  await post(a, { action: "insert", targetJobId: null }).expect(409);
  await post(a, { targetJobId: null }).expect(409);
  await post(b, { action: "steer", targetJobId: previous.id }).expect(409);
  assert.equal(guides.length, 3);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM remote_steered_inputs WHERE job_id=?").get(job.id)!.n, 3);
  assert.equal(db.listActiveJobsForConversation(cid).length, 1);
  assert.deepEqual(db.listDispatchablePendingPrompts(), []);
});

test("a direct anchor survives reordering and restart and exact queued-job binding is durable", async t => {
  const { db, cid, instance, post, direct, prompt, root, dataRoot } = await fixture(t);
  const anchor = direct(), follower = prompt("guide");
  await post(follower, { action: "steer", targetPendingId: anchor.id, targetSlotAt: anchor.slotAt }).expect(202);
  await instance.waitForBackgroundTasks();
  instance.voiceSubmissions.stop();
  db.reorderPendingPrompts(cid, [follower, anchor.id]);
  assert.deepEqual(db.listDispatchablePendingPrompts().map(p => p.id), [anchor.id]);
  const job = db.materializePendingPrompt(anchor.id, uuid(), uuid())!;
  const reopened = new AppDatabase(dataRoot, undefined, false);
  const delivered: string[] = [];
  const service = new VoiceSubmissionService(instance.config, reopened,
    { audioRoot: root, transcribe: async () => assert.fail("already recognized") }, () => {}, () => {}, async p => {
      delivered.push(p.id);
      assert.equal(p.voiceSubmission?.target_job_id, job.id);
      assert.ok(reopened.materializeSteeredPrompt(p.id, uuid(), { jobId: job.id, turnId: uuid() }));
    });
  try {
    reopened.updateJob(job.id, "running");
    await Promise.all([service.pump(), service.pump()]);
    await service.pump();
    assert.deepEqual(delivered, [follower]);
    assert.equal(reopened.getMessage(follower)?.voice_delivery, "steer");
    assert.equal(reopened.listActiveJobsForConversation(cid).length, 1);
  } finally { service.stop(); await service.wait(); reopened.close(); }
});

test("expired, ambiguous and wrong-conversation targets retain the original input and never redirect to another job", async t => {
  const { db, cid, instance, prompt, post, attach, direct } = await fixture(t);
  let calls = 0;
  instance.runner.steer = async () => { calls++; return uuid(); };
  const anchor = direct();
  const old = prompt("null old client");
  await post(old, { targetJobId: null }).expect(409);
  assert.equal(db.getPendingPrompt(old)?.steer_expired, 1);
  const missing = prompt("missing target", false);
  await post(missing, { action: "steer", targetJobId: null }).expect(409);
  const other = db.createConversation(uuid(), "other", selection);
  const elsewhere = db.createJob(uuid(), other.id, undefined, selection);
  const fromHistory = prompt("prior task", false);
  db.sqlite.prepare("UPDATE workflow_entities SET workflow_id=? WHERE kind='pending' AND entity_id=?")
    .run(db.workflows.forEntity("job",elsewhere.id)!.id,fromHistory);
  await post(fromHistory, { action: "steer", targetPendingId: anchor.id, targetSlotAt: anchor.slotAt }).expect(409);
  assert.equal(db.materializePendingPrompt(fromHistory, uuid(), uuid()),undefined);
  assert.equal(db.getPendingPrompt(fromHistory)?.content,"prior task");
  const wrong = prompt("elsewhere"), stale = prompt("changed slot");
  await post(wrong, { action: "steer", targetJobId: elsewhere.id }).expect(409);
  await post(stale, { action: "steer", targetPendingId: anchor.id, targetSlotAt: stamp(10) }).expect(409);
  const waiting = prompt("delayed");
  const file = attach(waiting);
  await post(waiting, { action: "steer", targetPendingId: anchor.id, targetSlotAt: anchor.slotAt }).expect(202);
  await instance.waitForBackgroundTasks();
  db.deletePendingPrompt(anchor.id);
  const otherJob = db.createJob(uuid(), cid, undefined, selection);
  db.updateJob(otherJob.id, "running");
  const limit = Date.now() + 5000;
  while (!db.getPendingPrompt(waiting)?.steer_expired && Date.now() < limit) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(calls, 0);
  for (const id of [old, missing, wrong, stale, waiting]) {
    assert.equal(db.getPendingPrompt(id)?.steer_expired, 1);
    assert.equal(db.materializePendingPrompt(id, uuid(), uuid()), undefined);
  }
  assert.equal(db.getFile(file)?.pending_prompt_id, waiting);
  assert.equal(db.getMessage(waiting), undefined);
  assert.equal(db.listActiveJobsForConversation(cid).length, 1);
  await post(waiting, { action: "insert", targetJobId: null }).expect(409);
  await instance.waitForBackgroundTasks();
  assert.equal(db.getMessage(waiting), undefined);
  assert.equal(calls, 0);
  assert.equal(db.getFile(file)?.pending_prompt_id, waiting);
  assert.equal(db.listActiveJobsForConversation(cid).length, 1);
  assert.deepEqual(db.sqlite.prepare("PRAGMA foreign_key_check").all(), []);
});

test("confirmed voice edit and ordinary recording can both guide while ASR is pending, even when recognition finishes in reverse", async t => {
  const { instance, db, cid, post, prompt, direct, agent, csrf } = await fixture(t);
  const anchor = direct();
  const body = { action: "steer", targetPendingId: anchor.id, targetSlotAt: anchor.slotAt };
  const replies = new Map<string, (s: string) => void>();
  t.mock.method(TranscriptionService.prototype, "transcribe", (_name: string, context: TranscriptionContext) =>
    new Promise<string>(resolve => replies.set((context.draftText ?? "").split("\n")[0], resolve)));
  const received: string[] = [];
  instance.remoteWorkers.steer = async (jobId, text, files = []) => {
    assert.equal(db.getJob(jobId)?.message_id, anchor.id);
    if (!received.length) {
      assert.equal(files.length, 1);
      assert.equal(fs.readFileSync(files[0].absolutePath, "utf8"), "new attachment");
    }
    received.push(text);
    return uuid();
  };
  const first = prompt("edit", false);
  const edited = db.beginEditingPendingPrompt(first)!;
  const editPost = () => agent.post(`/api/conversations/${cid}/pending-prompts/${first}/voice-edit`)
    .set("X-CSRF-Token", csrf).field("expectedUpdatedAt", edited.updated_at)
    .field("message", "甲乙").field("insertAt", "1").field("clientRecordingId", edited.id)
    .attach("files", Buffer.from("recording one"), { filename: "edit.webm", contentType: "audio/webm" })
    .attach("files", Buffer.from("new attachment"), "proof.txt");
  try {
    await editPost().expect(202);
    await post(first, { ...body, expectedSteerVersion: edited.steer_version }).expect(202);
    await editPost().expect(202);
    const ordinary = await agent.post(`/api/conversations/${cid}/voice-messages`).set("X-CSRF-Token", csrf)
      .field("clientRecordingId", uuid()).field("message", "ordinary")
      .attach("audio", Buffer.from("recording two"), { filename: "voice.webm", contentType: "audio/webm" }).expect(202);
    const second = ordinary.body.pendingPrompt.id;
    await post(second, { ...body, expectedSteerVersion: 0 }).expect(202);
    assert.equal(db.getPendingPrompt(first)?.voiceSubmission?.steer_state, "requested");
    assert.equal(db.getPendingPrompt(second)?.voiceSubmission?.steer_state, "requested");
    assert.equal(replies.size, 2);
    assert.equal(db.getPendingPrompt(first)?.files.length, 1);
    const job = db.materializePendingPrompt(anchor.id, uuid(), uuid())!;
    db.updateJob(job.id, "running");
    replies.get("ordinary")!("second");
    const limit = Date.now() + 2000;
    while (db.getPendingPrompt(second)?.voiceSubmission?.state !== "completed" && Date.now() < limit)
      await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(db.getPendingPrompt(second)?.voiceSubmission?.state, "completed");
    assert.deepEqual(received, []);
    replies.get("甲乙")!("中");
    await instance.waitForBackgroundTasks();
    assert.equal(received.length, 2);
    assert.match(received[0], /甲中乙/);
    assert.match(received[1], /ordinary\nsecond/);
    assert.equal(db.listFilesForMessage(first).length, 1);
    assert.equal(db.listActiveJobsForConversation(cid).length, 1);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM remote_steered_inputs WHERE job_id=?").get(job.id)!.n, 2);
  } finally {
    for (const resolve of replies.values()) resolve("cancelled");
  }
});

test("only a fresh retry version can retry an uncertain guide and release the next guide", async t => {
  const { db, cid, instance, prompt, post } = await fixture(t);
  const job = db.createJob(uuid(), cid, undefined, selection);
  db.updateJob(job.id, "running");
  const id = prompt("uncertain");
  const action = { action: "steer", targetJobId: job.id, expectedSteerVersion: 0 };
  let calls = 0;
  instance.runner.steer = async () => {
    if (++calls === 1) throw Error("lost reply");
    return uuid();
  };
  await post(id, action).expect(202);
  await instance.waitForBackgroundTasks();
  const failed = db.getPendingPrompt(id)!;
  assert.equal(failed.steer_version, 1);
  assert.equal(failed.steer_expired, 0);
  assert.equal(failed.voiceSubmission?.steer_state, "failed");
  await post(id, action).expect(409);
  await post(id, { targetJobId: job.id }).expect(409);
  await post(id, { ...action, expectedSteerVersion: failed.steer_version, targetJobId:uuid() }).expect(409);
  const follower = prompt("next");
  await post(follower, action).expect(202);
  await instance.waitForBackgroundTasks();
  assert.equal(db.getPendingPrompt(follower)?.voiceSubmission?.steer_state, "requested");
  assert.equal(calls, 1);
  await post(id, { ...action, expectedSteerVersion: failed.steer_version }).expect(202);
  await instance.waitForBackgroundTasks();
  assert.equal(calls, 3);
  assert.equal(db.getMessage(id)?.voice_delivery, "steer");
  assert.equal(db.getMessage(follower)?.voice_delivery, "steer");
  assert.equal(db.listActiveJobsForConversation(cid).length, 1);
  assert.equal((await post(id, action).expect(200)).body.mode, "steer");
  assert.equal(calls, 3);
});

test("an explicit independent text insert cannot turn into guidance or create another job on replay", async t => {
  const { db, cid, instance, prompt, post } = await fixture(t);
  const job = db.createJob(uuid(), cid, undefined, selection);
  db.updateJob(job.id, "running");
  instance.runner.steer = async () => assert.fail("independent insertion must not steer the active job");
  const id = prompt("independent text", false);
  const body = { action: "insert", targetJobId: null, expectedSteerVersion: 0 };
  for (let i = 0; i < 2; i++) await post(id, body).expect(409);
  await post(id, { action: "steer", targetJobId: job.id, expectedSteerVersion: 0 }).expect(409);
  assert.equal(db.getMessage(id), undefined);
  assert.equal(db.getPendingPrompt(id)?.steer_expired, 1);
  assert.equal(db.listActiveJobsForConversation(cid).length, 1);
});

test("regular messages replay the original acceptance before and after materialization without stealing a new draft", async t => {
  const { agent, csrf, db, cid } = await fixture(t);
  const send = (id:string, key:string, text:string) => agent.post(`/api/conversations/${id}/messages`)
    .set("X-CSRF-Token",csrf).send({ requestId:key, message:text });
  const key=uuid();
  const first=await send(cid,key,"first").expect(202);
  const owner=db.workflows.forConversation(cid)!;
  assert.equal((await send(cid,key,"first").expect(202)).body.job.id,first.body.job.id);
  await send(cid,key,"other text").expect(409);
  const other=db.createConversation(uuid(),"other",selection);
  await send(other.id,key,"first").expect(409);
  const newConversation=await send(other.id,uuid(),"first").expect(202);
  assert.notEqual(db.workflows.forEntity("job",newConversation.body.job.id)!.id,owner.id);
  const same=uuid();
  const accepted=await send(cid,same,"first").expect(202);
  const pending=accepted.body.pendingPrompt.id;
  assert.equal((await send(cid,same,"first").expect(202)).body.pendingPrompt.id,pending);
  assert.equal(db.listPendingPrompts(cid).length,1);
  db.updateJob(first.body.job.id,"running");
  db.finishJob(first.body.job.id,cid,"completed");
  db.workflows.settled(first.body.job.id);
  const next=db.materializePendingPrompt(pending,uuid(),uuid())!;
  assert.equal(db.workflows.forEntity("job",next.id)?.id,owner.id);
  assert.equal((await send(cid,same,"first").expect(202)).body.job.id,next.id);
  assert.equal(db.listMessages(cid).length,2);
  const prior=db.saveComposerDraft(cid,"draft",null)!;
  const draftId=uuid();
  const submit = () => agent.post(`/api/conversations/${cid}/messages`).set("X-CSRF-Token",csrf)
    .field("useComposerDraft","true").field("message","draft").field("requestId",draftId)
    .field("draftReceipt", JSON.stringify({ revision:prior.updated_at, fileIds:[] }));
  const draft = await submit().expect(202);
  db.saveComposerDraft(cid,"new draft",null);
  const replay=await submit().expect(202);
  assert.equal(replay.body.replay,true);
  assert.equal(replay.body.pendingPrompt.id,draft.body.pendingPrompt.id);
  assert.equal(db.getComposerDraft(cid)?.content,"new draft");
});

test("file-only message retries validate actual bytes and preserve attachment ownership",async t=>{
  const {db,cid,agent,csrf}=await fixture(t);
  const id=uuid();
  const upload=(payload:string)=>agent.post(`/api/conversations/${cid}/messages`).set("X-CSRF-Token",csrf)
    .field("requestId",id).attach("files",Buffer.from(payload),"same.txt");
  const first=await upload("aaaa").expect(202);
  const replay=await upload("aaaa").expect(202);
  await upload("bbbb").expect(409);
  assert.equal(replay.body.job.id,first.body.job.id);
  assert.equal(db.listActiveJobsForConversation(cid).length,1);
  assert.equal(db.listFilesForMessage(first.body.message.id).length,1);
  assert.deepEqual(db.sqlite.prepare("PRAGMA foreign_key_check").all(),[]);
});

test("a guide reaching the end of a turn waits for settlement and resumes once under the same owner", async t => {
  const { db,cid,instance,prompt,post,attach }=await fixture(t);
  const target=db.createJob(uuid(),cid,undefined,selection);
  db.updateJob(target.id,"running");
  const owner=db.workflows.forConversation(cid)!;
  const id=prompt("one more",false);
  const file=attach(id);
  let calls=0;
  instance.runner.steer=async()=>{calls++;throw Error("当前任务尚未开始或已经结束");};
  const action={action:"steer",targetJobId:target.id,expectedSteerVersion:0};
  await post(id,action).expect(202);
  await instance.waitForBackgroundTasks();
  assert.equal(calls,1);
  db.finishJob(target.id,cid,"completed");
  await instance.voiceSubmissions.pump();
  assert.equal(db.getPendingPrompt(id)?.steer_continuation,0);
  assert.equal(db.getNextDispatchablePendingPrompt(),undefined);
  db.workflows.settled(target.id);
  const limit=Date.now()+3500;
  while (!db.getPendingPrompt(id)?.steer_continuation && Date.now()<limit) await new Promise(r=>setTimeout(r,25));
  assert.equal(db.getPendingPrompt(id)?.steer_continuation,1);
  assert.equal(db.getNextDispatchablePendingPrompt()?.id,id);
  assert.equal((await post(id,action).expect(202)).body.pendingPrompt.id,id);
  const job=db.materializePendingPrompt(id,uuid(),uuid())!;
  assert.equal(db.workflows.forEntity("job",job.id)?.id,owner.id);
  assert.equal(db.getFile(file)?.message_id,id);
  assert.equal(db.voiceDeliveryStates(cid)[id],"continuation:queued");
  assert.equal(db.materializePendingPrompt(id,uuid(),uuid()),undefined);
  assert.equal((await post(id,action).expect(200)).body.mode,"steer");
  await post(id,{...action,targetJobId:job.id}).expect(409);
  db.updateJob(job.id,"running");
  assert.equal(db.voiceDeliveryStates(cid)[id],"continuation:dispatching");
  db.finishJob(job.id,cid,"completed");
  db.workflows.settled(job.id);
  assert.equal(db.voiceDeliveryStates(cid)[id],"completed");
  assert.equal(db.listMessages(cid).filter(m=>m.content==="one more").length,1);
  assert.equal(calls,1);
});

test("a pending text anchor survives materialization, legacy delivery without a target is retained on restart", async t=>{
  const {db,cid,instance,prompt,post,attach,root}=await fixture(t);
  const anchor=prompt("ordinary",false), first=prompt("before"), later=prompt("after",false);
  const body={action:"steer",targetPendingId:anchor,targetSlotAt:db.getPendingPrompt(anchor)!.created_at};
  await post(first,{action:"steer"}).expect(202);
  assert.equal(db.getPendingPrompt(first)?.target_pending_id,anchor);
  const job=db.materializePendingPrompt(anchor,uuid(),uuid())!;
  assert.notEqual(job.message_id,anchor);
  const delivered:string[]=[];
  instance.runner.steer=async(jobId,content)=>{ assert.equal(jobId,job.id); delivered.push(content); return uuid(); };
  db.updateJob(job.id,"running");
  await post(later,body).expect(202);
  const limit=Date.now()+3500;
  while(delivered.length<2 && Date.now()<limit) await new Promise(r=>setTimeout(r,20));
  assert.equal(delivered.length,2);
  assert.match(delivered[0],/before/);assert.match(delivered[1],/after/);
  assert.deepEqual(db.listMessages(cid).map(m=>m.content),["ordinary","before","after"]);
  await post(first,body).expect(200);
  await post(later,body).expect(200);
  const legacy=prompt("legacy"),file=attach(legacy);
  db.sqlite.prepare("UPDATE voice_submissions SET steer_state='requested',steer_action='insert',slot_at=? WHERE pending_prompt_id=?")
    .run(stamp(4),legacy);
  instance.voiceSubmissions.stop();
  const service=new VoiceSubmissionService(instance.config,db,{audioRoot:root,transcribe:async()=>assert.fail()},()=>{},()=>{},
    async()=>assert.fail("historical action has no proven target"));
  try {
    await service.pump();
    assert.equal(db.getPendingPrompt(legacy)?.steer_expired,1);
    assert.equal(db.getPendingPrompt(legacy)?.voiceSubmission?.steer_state,"failed");
    assert.equal(db.getFile(file)?.pending_prompt_id,legacy);
    assert.equal(db.materializePendingPrompt(legacy,uuid(),uuid()),undefined);
    assert.equal(db.listActiveJobsForConversation(cid).length,1);
  } finally {service.stop();await service.wait();}
});

test("repeated queue wakeups persist only transitions and still announce a changed queue position", async t=>{
  const {db,cid,instance}=await fixture(t);
  const active=db.createJob(uuid(),cid,undefined,selection);
  db.updateJob(active.id,"running");
  const first=db.createJob(uuid(),cid,undefined,selection),next=db.createJob(uuid(),cid,undefined,selection);
  await instance.pumpQueue();
  for(let i=0;i<10;i++) await instance.pumpQueue();
  const statuses=()=>db.listEvents(next.id).filter(row=>row.event_type==="status").map(row=>JSON.parse(row.payload));
  assert.deepEqual(statuses().map(row=>row.queuePosition),[3]);
  db.updateJob(first.id,"cancelled");
  await instance.pumpQueue();
  await instance.pumpQueue();
  assert.deepEqual(statuses().map(row=>row.queuePosition),[3,2]);
  db.appendEvent(next.id,"status",{status:"running"});
  await instance.pumpQueue();
  assert.deepEqual(statuses().map(row=>row.status),["queued","queued","running","queued"]);
});

test("slow first upload, two supplements and a live follow-up travel through the real API and queue with one execution", async t=>{
  const {instance,agent,csrf,cid,db,post}=await fixture(t);
  const route=`/api/conversations/${cid}`;
  let transcribed!:(text:string)=>void;
  const speech=new Promise<string>(resolve=>{transcribed=resolve;});
  t.mock.method(TranscriptionService.prototype,"transcribe",()=>speech);
  const deliveries:string[]=[],started:string[]=[];
  let settle!:()=>void;
  const wait=new Promise<void>(resolve=>{settle=resolve;});
  instance.runner.canDispatchConversation=()=>true;
  instance.runner.run=async(id,conversation,prompt)=>{
    started.push(id);
    assert.equal(conversation,cid);
    assert.match(prompt,/recognized first/);
    await wait;
    db.finishJob(id,cid,"completed");
  };
  instance.runner.steer=async(id,text,files)=>{
    assert.equal(id,started[0]);
    if(!deliveries.length) assert.equal(files[0].original_name,"evidence.txt");
    deliveries.push(text);
    return uuid();
  };
  const send=(text:string,requestId:string,file=false)=>{
    const request=agent.post(route+"/messages").set("X-CSRF-Token",csrf).field("message",text).field("requestId",requestId);
    return file?request.attach("files",Buffer.from("fixture"),"evidence.txt"):request;
  };
  try {
    const submission=await agent.post(route+"/voice-messages").set("X-CSRF-Token",csrf)
      .field("clientRecordingId",uuid()).field("message","start")
      .attach("audio",Buffer.from("fake speech"),{filename:"sample.webm",contentType:"audio/webm"}).expect(202);
    const pending=submission.body.pendingPrompt;
    const owner=db.workflows.forConversation(cid)!.id;
    const intent={action:"steer",targetPendingId:pending.id,targetSlotAt:pending.voiceSubmission.slot_at,expectedSteerVersion:0};
    for(const text of ["one","two"]) {
      const key=uuid(), file=text==="one";
      const entry=(await send(text,key,file).expect(202)).body.pendingPrompt;
      assert.equal((await send(text,key,file).expect(202)).body.pendingPrompt.id,entry.id);
      await post(entry.id,intent).expect(202);
      await post(entry.id,intent).expect(202);
    }
    await instance.pumpQueue();
    assert.deepEqual(started,[]);
    assert.equal((await agent.get(route).expect(200)).body.pendingPrompts.length,3);
    transcribed("recognized first");
    await instance.voiceSubmissions.wait();
    await instance.pumpQueue();
    const deadline=Date.now()+4500;
    while(deliveries.length<2 && Date.now()<deadline) await new Promise(r=>setTimeout(r,25));
    assert.equal(started.length,1);
    assert.deepEqual(deliveries,["one","two"]);
    const late=(await send("three",uuid()).expect(202)).body.pendingPrompt;
    const live={action:"steer",targetJobId:started[0],expectedSteerVersion:0};
    await post(late.id,live).expect(202);
    await instance.voiceSubmissions.pump();
    assert.deepEqual(deliveries,["one","two","three"]);
    await post(late.id,live).expect(200);
    assert.equal(db.workflows.forEntity("job",started[0])?.id,owner);
    assert.equal(db.listPendingPrompts(cid).length,0);
    assert.equal(db.listMessages(cid).length,4);
    assert.equal(db.sqlite.prepare("SELECT count(*) n FROM jobs WHERE conversation_id=?").get(cid)!.n,1);
    assert.equal(db.sqlite.prepare("SELECT count(*) n FROM remote_steered_inputs WHERE job_id=?").get(started[0])!.n,3);
  } finally {transcribed("cleanup");settle();}
});

test("an ASR failure racing the guide click preserves the original target across retry and holds an ambiguous legacy send", async t => {
  const { db, cid, instance, agent, csrf, post, prompt, attach } = await fixture(t);
  const job = db.createJob(uuid(), cid, undefined, selection);
  db.updateJob(job.id, "running");
  const retrying = new Map<string, Promise<void>>();
  const calls: string[] = [];
  t.mock.method(TranscriptionService.prototype, "transcribe", async (_name: string, context: TranscriptionContext) => {
    const inFlight = retrying.get(context.draftText!);
    if (!inFlight) throw Error("ASR unavailable");
    await inFlight;
    return "recognized";
  });
  instance.runner.steer = async (target, content) => {
    assert.equal(target, job.id);
    calls.push(content);
    return uuid();
  };
  const send = async (label: string) => {
    const response = await agent.post(`/api/conversations/${cid}/voice-messages`).set("X-CSRF-Token", csrf)
      .field("clientRecordingId", uuid()).field("message", label)
      .attach("audio", Buffer.from("failed audio " + label), { filename: "race.webm", contentType: "audio/webm" }).expect(202);
    await instance.waitForBackgroundTasks();
    const id = response.body.pendingPrompt.id as string;
    assert.equal(db.getPendingPrompt(id)?.voiceSubmission?.state, "failed");
    return id;
  };
  const retry = async (id: string, label: string) => {
    let release!: () => void;
    retrying.set(label, new Promise<void>(resolve => { release = resolve; }));
    const voice = db.getPendingPrompt(id)!.voiceSubmission!;
    const url = `/api/conversations/${cid}/pending-prompts/${id}/retry-voice`;
    const version = { submissionId: voice.id, retryVersion: voice.retryVersion };
    try {
      await agent.post(url).set("X-CSRF-Token", csrf).send(version).expect(202);
      await agent.post(url).set("X-CSRF-Token", csrf).send(version).expect(409);
    } finally { release(); }
    await instance.waitForBackgroundTasks();
  };
  const id = await send("first");
  const file = attach(id);
  const target = { action: "steer", targetJobId: job.id, expectedSteerVersion: 0 };
  await post(id, target).expect(202);
  await post(id, target).expect(202);
  assert.equal(db.getPendingPrompt(id)?.voiceSubmission?.target_job_id, job.id);
  const next = prompt("second", false);
  await post(next, target).expect(202);
  await instance.waitForBackgroundTasks();
  assert.deepEqual(calls, []);
  await retry(id, "first");
  assert.equal(calls.length, 2);
  assert.match(calls[0], /first\nrecognized/);
  assert.match(calls[1], /second/);
  assert.equal(db.getFile(file)?.message_id, id);
  const old = await send("legacy");
  await post(old, { targetJobId: null }).expect(409);
  await retry(old, "legacy");
  const retained = db.getPendingPrompt(old)!;
  assert.equal(retained.steer_expired, 1);
  assert.equal(retained.voiceSubmission?.steer_state, "failed");
  assert.equal(retained.voiceSubmission?.state, "completed");
  assert.equal(retained.content, "legacy\nrecognized");
  assert.equal(db.materializePendingPrompt(old, uuid(), uuid()), undefined);
  assert.equal(calls.length, 2);
});

test("expired, ambiguous legacy insert failures remain reviewable after repeated restart without blocking new guides", async t => {
  const { db, cid, instance, prompt, attach, root } = await fixture(t);
  const old = prompt("legacy failed"), file = attach(old);
  db.sqlite.prepare("UPDATE voice_submissions SET steer_state='failed',steer_error='original',steer_action='insert',slot_at=? WHERE pending_prompt_id=?")
    .run(stamp(1), old);
  instance.voiceSubmissions.stop();
  const deliveries: string[] = [];
  const open = () => new VoiceSubmissionService(instance.config, db, { audioRoot: root, transcribe: async () => assert.fail() },
    () => {}, () => {}, async p => { deliveries.push(p.id); });
  for (let i=0; i<2; i++) {
    const service = open();
    try {
      await service.pump();
      const held = db.getPendingPrompt(old)!;
      assert.equal(held.steer_expired, 1);
      assert.equal(held.steer_version, 1);
      assert.equal(held.voiceSubmission?.steer_state, "failed");
      assert.equal(held.voiceSubmission?.steer_error, "original");
      assert.equal(db.getFile(file)?.pending_prompt_id, old);
      assert.equal(db.materializePendingPrompt(old, uuid(), uuid()), undefined);
      assert.equal(deliveries.length, 0);
    } finally { service.stop(); await service.wait(); }
  }
  const job = db.createJob(uuid(), cid, undefined, selection);
  db.updateJob(job.id, "running");
  const fresh = prompt("new");
  const service = open();
  try {
    service.requestSteer(user, fresh, "steer", job.id);
    await service.pump();
    await service.wait();
    assert.deepEqual(deliveries, [fresh]);
  } finally { service.stop(); await service.wait(); }
});
