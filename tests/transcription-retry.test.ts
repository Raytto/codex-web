import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../server/app.js";
import { LEGACY_USER_ID } from "../server/db.js";
import { TranscriptionError, TranscriptionService } from "../server/transcription.js";
import { VOICE_RETRY_DELAYS_MS, VoiceRetrySchedule, contentRejection, type VoiceRetryProgress } from "../server/transcription-retry.js";

const retry = { attempt: 2, maxAttempts: 5, phase: "waiting", retryAt: 10000 } as const;
const audio = Buffer.from("fixture voice");
const meta = { filename: "recording.webm", contentType: "audio/webm" };
async function fixture(t: test.TestContext, transcribe: TranscriptionService["transcribe"]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"retry-dictation-"));
  t.mock.method(TranscriptionService.prototype, "transcribe", transcribe);
  const password = randomBytes(16).toString("hex"), passwordHash = bcrypt.hashSync(password, 4);
  const instance = createApp({projectRoot:process.cwd(), dataRoot:root, tenantRoot:path.join(root,"tenants"),
    username:"fixture-user", passwordHash, sessionSecret:randomBytes(32).toString("hex"), queueAutoStart:false,
    openaiTranscriptionApiKey:"fixture", dashscopeApiKey:"fixture", transcriptionProvider:"openai" });
  const { app, db } = instance;
  t.after(async () => {
    instance.beginShutdown();
    await instance.waitForBackgroundTasks();
    db.close();
    fs.rmSync(root, {recursive:true, force:true});
  });
  const agent = request.agent(app);
  const csrf = (await agent.post("/api/auth/login").send({username:"fixture-user",password}).expect(200)).body.csrfToken;
  const c = db.createConversation(randomUUID(), "test");
  const id = randomUUID();
  const post = (p:string) => agent.post("/api"+p).set("X-CSRF-Token",csrf);
  function direct(requestId: string, provider?:string, cid=c.id, data=audio) {
    const form = post("/transcriptions").field("conversationId",cid).field("projectId","").field("requestId",requestId)
      .field("clientRecordingId",id).field("draftText","keep me out").field("purpose","composer")
      .field("attachmentNames",'["exclude-this.txt"]');
    if (provider) form.field("provider",provider);
    return form.attach("audio",data,meta);
  }
  const queue = () => post("/conversations/"+c.id+"/voice-messages").field("clientRecordingId",id)
    .field("message","保留正文").field("quoteExcerpt","原引用").attach("audio",audio,meta);
  const progress = "/api/transcriptions/"+id+"/progress";
  return {app, db, c, id, agent, post, direct, queue, progress, instance, password, passwordHash};
}

test("dictation round is one request and five ten-second retries with opt-outs, restart and abort", async () => {
  assert.deepEqual(VOICE_RETRY_DELAYS_MS, [10000,10000,10000,10000,10000]);
  const controller = new AbortController();
  const seen: VoiceRetryProgress[] = [];
  const seq = new VoiceRetrySchedule(VOICE_RETRY_DELAYS_MS, Date.now()+100_000,
    {signal:controller.signal, onRetry:p=>{seen.push(p);controller.abort();}});
  assert.equal(await seq.start(),0);
  assert.equal(await seq.next(5),false);
  assert.equal(await seq.next(0,new Headers({"x-should-retry":"false"})),false);
  assert.equal(await seq.next(0,new Headers({"Retry-After":"120"})),false);
  const now=Date.now();
  await assert.rejects(seq.next(0,new Headers({"Retry-After":"15"})),{name:"AbortError"});
  assert.equal(seen.length,1);
  assert.equal(seen[0].phase,"waiting");
  assert.ok(seen[0].retryAt>=now+15000);
  const resume = (saved:VoiceRetryProgress) => new VoiceRetrySchedule([0,0,0,0,0], Date.now()+10000,
    { retryFrom:saved, onRetry:p=>seen.push(p) });
  assert.equal(await resume(retry).start(),2);
  assert.equal(seen.at(-1)!.phase,"retrying");
  assert.equal(await resume({...retry,phase:"retrying"}).start(),3);
  await assert.rejects(resume({...retry,phase:"retrying",attempt:5}).start(), /自动重试已结束/);
});

test("direct dictation exposes owner-only progress, preserves audio identity and deduplicates lost failure and success receipts", async t=>{
  let release!:()=>void, entered!:()=>void;
  const first = new Promise<void>(r=>{entered=r;}), hold = new Promise<void>(r=>{release=r;});
  let calls=0;
  const f=await fixture(t,async (_,context,options)=>{
    calls++;
    if(calls===1) {
      assert.equal(options!.provider,"openai");
      options!.onRetry!(retry);
      entered();await hold;
      throw new TranscriptionError("temporary",503);
    }
    assert.deepEqual(context,{purpose:"composer"});
    assert.equal(options!.provider,"dashscope");assert.equal(options!.isolatedSwitch,true);
    return "已识别";
  });
  const {id, app, db, progress, direct, agent} = f;
  const initial = randomUUID();
  const pending = direct(initial).then(r=>r);
  try {
    await first;
    const r=await agent.get(progress).expect(200);
    assert.match(r.headers["cache-control"],/no-store/);
    assert.deepEqual(r.body,{state:"processing",provider:"openai",retry});
    const now=new Date().toISOString();
    db.createUser({id:randomUUID(),username:"other",password_hash:f.passwordHash,display_name:"Other",role:"member",status:"active",created_at:now,updated_at:now});
    const other=request.agent(app);
    await other.post("/api/auth/login").send({username:"other",password:f.password}).expect(200);
    assert.deepEqual((await other.get(progress).expect(200)).body,{state:"unknown"});
    await direct(randomUUID(),"dashscope").expect(409);
  } finally {release();}
  const failed=await pending;
  assert.equal(failed.status,503);assert.equal(failed.body.canSwitch,true);
  await direct(initial).expect(503);
  assert.equal(calls,1);
  assert.equal(db.getVoiceTranscriptionReceipt(LEGACY_USER_ID,id)!.attempts,0);
  await direct(randomUUID(),"unknown").expect(400);
  await direct(randomUUID(),"dashscope",db.createConversation(randomUUID(),"other").id).expect(409);
  await direct(randomUUID(),"dashscope",f.c.id,Buffer.from("another")).expect(409);
  const switched = randomUUID();
  const a=await direct(switched,"dashscope").expect(200);
  const b=await direct(switched,"dashscope").expect(200);
  assert.equal(a.body.transcriptionId,b.body.transcriptionId);
  assert.equal(calls,2);
  assert.equal(db.getVoiceTranscriptionByClientRecordingId(LEGACY_USER_ID,id)!.provider,"dashscope");
  assert.deepEqual((await agent.get(progress).expect(200)).body,{state:"succeeded",provider:"dashscope",retry:null});
  assert.deepEqual((await agent.get("/api/user-settings/transcription-provider").expect(200)).body,
    {provider:"openai",available:["openai","dashscope"]});
});

test("queue retries are bound to the visible failure revision and never alter the account setting", async t=>{
  let calls=0;
  const f=await fixture(t,async(_,context,options)=>{
    if(++calls===1) throw new TranscriptionError("unavailable",503);
    assert.equal(options!.provider,"dashscope");
    assert.deepEqual(context,{purpose:"composer"});
    if(calls===2) throw new TranscriptionError("again",503);
    return "原音";
  });
  const p=(await f.queue().expect(202)).body.pendingPrompt;
  await f.instance.waitForBackgroundTasks();
  const failed=f.db.getPendingPrompt(p.id)!.voiceSubmission!;
  assert.equal(failed.state,"failed");assert.equal(failed.provider,"openai");
  const change=(v:number,provider?:string)=>f.post("/conversations/"+f.c.id+"/pending-prompts/"+p.id+"/retry-voice")
    .send({provider,submissionId:failed.id,retryVersion:v});
  await change(0,"invalid").expect(400);
  await change(0,"dashscope").expect(202);
  await f.instance.waitForBackgroundTasks();
  await change(0,"dashscope").expect(409);
  await change(1).expect(202);
  await f.instance.waitForBackgroundTasks();
  const done=f.db.getPendingPrompt(p.id)!;
  assert.equal(done.content,"保留正文\n原音");assert.equal(done.quote_excerpt,"原引用");
  assert.equal(done.voiceSubmission!.provider,"dashscope");assert.equal(done.voiceSubmission!.state,"completed");
  assert.equal(calls,3);
  assert.equal((await f.agent.get("/api/user-settings/transcription-provider")).body.provider,"openai");
});

test("explicit content rejection cannot be sent to a second provider",async t=>{
  let calls=0;
  const f=await fixture(t,async()=>{calls++;throw contentRejection();});
  const denied=await f.direct(randomUUID()).expect(422);
  assert.equal(denied.body.canSwitch,false);
  await f.direct(randomUUID(),"dashscope").expect(409);
  assert.equal(calls,1);
});
