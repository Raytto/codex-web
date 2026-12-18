import assert from "node:assert/strict";
import { randomUUID as uuid } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../server/app.js";
import { AppDatabase, LEGACY_USER_ID as user } from "../server/db.js";
import { TranscriptionService } from "../server/transcription.js";
import { VoiceSubmissionService } from "../server/voice-submissions.js";

const selection = {model:"gpt-6-astra", reasoningEffort:"high"};
const wav = { filename:"sample.wav",contentType:"audio/wav" };
const mp4 = { filename:"sample.mp4",contentType:"audio/mp4" };

function hold() {
  let release!: (s: string) => void;
  const result = new Promise<string>(resolve => { release = resolve; });
  return { result, release };
}

async function fixture(t:test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"voice-batch-"));
  const gates = Array.from({length:4},hold);
  let count=0;
  t.mock.method(TranscriptionService.prototype, "transcribe", async () => {
    const gate=gates[count++];
    if(!gate) throw new Error("duplicate recognition");
    const text=await gate.result;
    if(!text) throw new Error("ASR unavailable");
    return text;
  });
  const instance=createApp({projectRoot:process.cwd(),dataRoot:path.join(root,"data"),
    tenantRoot:path.join(root,"tenants"),username:"fixture-user",passwordHash:bcrypt.hashSync("batch",4),
    sessionSecret:uuid(),queueAutoStart:false});
  const {db}=instance;
  t.after(async()=>{
    gates.forEach(g=>g.release("cleanup"));
    instance.beginShutdown();
    await instance.waitForBackgroundTasks();
    db.close();
    fs.rmSync(root,{recursive:true,force:true});
  });
  const agent=request.agent(instance.app);
  const csrf=(await agent.post("/api/auth/login").send({username:"fixture-user",password:"batch"}).expect(200)).body.csrfToken;
  const cid=db.createConversation(uuid(),"voice batch",selection).id;
  const api="/api/conversations/"+cid;
  const headers={"X-CSRF-Token":csrf};
  const post=(suffix:string)=>agent.post(api+suffix).set(headers);
  const detail=async()=> (await agent.get(api).expect(200)).body;
  const until=async(check:()=>boolean)=>{
    const deadline=Date.now()+5000;
    while(!check() && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,20));
    assert.ok(check());
  };
  return { root,instance,db,agent,cid,api,post,headers,detail,gates,until,calls:()=>count };
}

test("voice batch: re-edit the active direct recording, keep the same slot, hold followers through ASR and deliver one guide",async t=>{
  const {instance,db,cid,post,detail,gates,calls,until}=await fixture(t);
  const first=uuid(), second=uuid();
  const direct=()=>post("/voice-messages").field("message","初文").field("clientRecordingId",first)
    .attach("audio",Buffer.from("A"),wav);
  const {pendingPrompt:head}=(await direct().expect(202)).body;
  const id=head.id, slot=head.voiceSubmission.slot_at;
  assert.ok(slot);
  await until(()=>calls()===1);
  const guide=db.createPendingPrompt(uuid(),cid,"guide",selection);
  await post("/pending-prompts/"+guide.id+"/steer")
    .send({action:"steer",targetPendingId:id,targetSlotAt:slot,expectedSteerVersion:0}).expect(202);
  const editor="/pending-prompts/"+id;
  const {editingPrompt:opened}=(await post(editor+"/edit").expect(200)).body;
  assert.equal(opened.voice_editor,1);
  await post(editor+"/edit").expect(409);
  gates[0].release("第一段");
  await instance.waitForBackgroundTasks();
  const refreshed=(await detail()).editingPrompt;
  assert.equal(refreshed.id,id);
  assert.equal(refreshed.updated_at,opened.updated_at);
  assert.equal(refreshed.voiceSubmission.state,"completed");
  assert.deepEqual(refreshed.voiceSubmission.clipProgress,{total:1,completed:1});
  assert.equal(refreshed.content,"初文");
  assert.equal(db.getPendingPrompt(guide.id)?.voiceSubmission,undefined);
  assert.equal(db.getPendingPrompt(guide.id)?.steer_state,"requested");
  const edit=()=>post(editor+"/voice-edit").field("expectedUpdatedAt",opened.updated_at)
    .field("message","初文新文字").field("clientRecordingId",second).field("insertAt","5")
    .attach("files",Buffer.from("B"),mp4).attach("files",Buffer.from("proof"),"note.txt");
  const {pendingPrompt:accepted}=(await edit().expect(202)).body;
  assert.equal(accepted.id,id);
  assert.equal(accepted.position,head.position);
  assert.equal(accepted.voiceSubmission.slot_at,slot);
  assert.deepEqual(accepted.voiceSubmission.clipProgress,{total:2,completed:1});
  assert.equal((await edit().expect(202)).body.replay,true);
  assert.equal((await direct().expect(202)).body.pendingPrompt.id,id);
  assert.equal((await detail()).editingPrompt,null);
  assert.equal(db.getNextDispatchablePendingPrompt(),undefined);
  gates[1].release("第二段");
  await instance.waitForBackgroundTasks();
  const ready=db.getNextDispatchablePendingPrompt()!;
  assert.equal(ready.id,id);
  assert.equal(ready.content,"初文第一段新文字\n第二段");
  assert.equal(ready.voiceSubmission?.state,"completed");
  assert.equal(ready.voiceSubmission?.clipProgress,undefined);
  assert.equal(ready.files.length,1);
  assert.equal((await direct().expect(202)).body.pendingPrompt.id,id);
  assert.equal(calls(),2);
  const job=db.materializePendingPrompt(id,uuid(),uuid())!;
  const delivered:string[]=[];
  instance.runner.steer=async target=>{delivered.push(target);return uuid();};
  db.updateJob(job.id,"running");
  await until(()=>delivered.length===1);
  await instance.waitForBackgroundTasks();
  assert.deepEqual(delivered,[job.id]);
  assert.equal(job.message_id,id);
  assert.equal(db.getFile(ready.files[0].id)?.message_id,id);
  assert.equal(db.listMessages(cid).filter(m=>m.role==="user").length,2);
  assert.equal((await edit().expect(202)).body.pendingPrompt,null);
  assert.equal(calls(),2);
});

test("voice batch: one multipart edit is atomic and replays only matching clip order, offsets and files",async t=>{
  const {instance,db,cid,post,detail,gates,calls,until}=await fixture(t);
  const id=db.createPendingPrompt(uuid(),cid,"base",selection).id;
  const editor="/pending-prompts/"+id;
  const opened=(await post(editor+"/edit").expect(200)).body.editingPrompt;
  db.saveComposerDraft(cid,"unrelated",null);
  const clips=[{clientRecordingId:uuid(),insertAt:1},{clientRecordingId:uuid(),insertAt:1}];
  const send=(items=clips,file="kept")=>post(editor+"/voice-edit")
    .field("message","甲😀乙").field("expectedUpdatedAt",opened.updated_at)
    .field("quoteExcerpt","引文").field("clips",JSON.stringify(items))
    .field("voiceTranscriptionIds","[]").field("removedFileIds","[]")
    .attach("files",Buffer.from("A"),wav).attach("files",Buffer.from("B"),mp4)
    .attach("files",Buffer.from(file),"proof.txt");
  await send([clips[0],{...clips[1],insertAt:2}]).expect(400);
  await send([clips[0],clips[0]]).expect(400);
  assert.equal(calls(),0);
  assert.equal(db.getPendingPrompt(id)!.files.length,0);
  assert.equal(db.getPendingPrompt(id)!.content,"base");
  const response=(await send().expect(202)).body;
  assert.deepEqual(response.pendingPrompt.voiceSubmission.clipProgress,{total:2,completed:0});
  assert.equal(response.pendingPrompt.files.length,1);
  await until(()=>calls()===1);
  assert.equal((await send().expect(202)).body.replay,true);
  await send(clips.slice().reverse()).expect(409);
  await send(clips,"different").expect(409);
  gates[0].release("A");
  await until(()=>calls()===2);
  const [held]=(await detail()).pendingPrompts;
  assert.deepEqual(held.voiceSubmission.clipProgress,{total:2,completed:1});
  assert.equal(db.getNextDispatchablePendingPrompt(),undefined);
  const edit=(await post(editor+"/edit").expect(200)).body.editingPrompt;
  const later=db.createPendingPrompt(uuid(),cid,"later",selection);
  gates[1].release("B");
  await instance.waitForBackgroundTasks();
  assert.equal(db.getNextDispatchablePendingPrompt(),undefined,"a completed recording held for editing precedes later messages");
  assert.equal((await detail()).editingPrompt.updated_at,edit.updated_at);
  await post(editor+"/restore").send({expectedUpdatedAt:edit.updated_at}).expect(200);
  const ready=db.getPendingPrompt(id)!;
  assert.equal(ready.content,"甲A\nB😀乙");
  assert.equal(ready.quote_excerpt,"引文");
  assert.equal(ready.voiceSubmission?.clipProgress,undefined);
  assert.equal(ready.files.length,1);
  assert.equal(db.getComposerDraft(cid)?.content,"unrelated");
  assert.equal(calls(),2);
  assert.deepEqual(db.listDispatchablePendingPrompts().map(p=>p.id),[id,later.id]);
});

test("voice batch: direct audio uses the original draft once, retries only the failed segment and rejects stale retries",async t=>{
  const {instance,db,cid,post,detail,gates,calls,until}=await fixture(t);
  const clips=[{clientRecordingId:uuid(),insertAt:2},{clientRecordingId:uuid(),insertAt:0}];
  db.saveComposerDraft(cid," 末尾 ",null);
  const send=(items=clips)=>post("/voice-messages").field("message"," 末尾 ").field("clips",JSON.stringify(items))
    .attach("audio",Buffer.from("A"),mp4).attach("audio",Buffer.from("B"),wav);
  await send(clips.slice(0,1)).expect(400);
  assert.ok(db.getComposerDraft(cid));
  const initial=(await send().expect(202)).body.pendingPrompt;
  assert.deepEqual(initial.voiceSubmission.clipProgress,{total:2,completed:0});
  assert.equal(initial.content," 末尾 ");
  assert.equal(db.getComposerDraft(cid),undefined);
  const id=initial.id;
  gates[0].release("A");
  await until(()=>calls()===2);
  gates[1].release("");
  await instance.waitForBackgroundTasks();
  const [failed]=(await detail()).pendingPrompts;
  assert.equal(failed.voiceSubmission.state,"failed");
  assert.deepEqual(failed.voiceSubmission.clipProgress,{total:2,completed:1});
  assert.equal(failed.voiceSubmission.slot_at,initial.voiceSubmission.slot_at);
  db.saveComposerDraft(cid,"new",null);
  assert.equal((await send().expect(202)).body.pendingPrompt.id,id);
  await send(clips.slice().reverse()).expect(409);
  const retry=(submissionId:string)=>post("/pending-prompts/"+id+"/retry-voice")
    .send({submissionId,retryVersion:failed.voiceSubmission.retryVersion});
  await retry(initial.voiceSubmission.id).expect(409);
  await retry(failed.voiceSubmission.id).expect(202);
  await retry(failed.voiceSubmission.id).expect(409);
  gates[2].release("B");
  await instance.waitForBackgroundTasks();
  assert.equal(db.getPendingPrompt(id)?.content," 末A\nB尾 ");
  assert.equal(calls(),3);
  assert.equal(db.getComposerDraft(cid)?.content,"new");
  assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM voice_transcriptions WHERE pending_prompt_id=?").get(id)?.n,2);
  assert.ok(db.materializePendingPrompt(id,uuid(),uuid()));
  assert.equal((await send().expect(202)).body.pendingPrompt,null);
  assert.equal(db.listMessages(cid).length,1);
});

test("voice batch: a pre-upgrade in-flight direct upload survives re-edit, a new server and explicit save",async t=>{
  const {instance,root,db,cid,post,gates,calls,until}=await fixture(t);
  const recording=uuid();
  const initial=(await post("/voice-messages").field("message","文字").field("clientRecordingId",recording)
    .attach("audio",Buffer.from("A"),mp4).expect(202)).body.pendingPrompt;
  await until(()=>calls()===1);
  const id=initial.id;
  db.sqlite.prepare("DELETE FROM voice_edit_clips WHERE pending_id=?").run(id);
  assert.equal(db.getPendingPrompt(id)?.voiceSubmission?.editable,1);
  const opened=db.beginEditingPendingPrompt(id)!;
  gates[0].release("录音");
  await instance.waitForBackgroundTasks();
  assert.equal(db.getPendingPrompt(id)?.voice_editor,1);
  assert.equal(db.getPendingPrompt(id)?.updated_at,opened.updated_at);
  assert.equal(db.getPendingPrompt(id)?.content,"文字");
  instance.voiceSubmissions.stop();
  const second=new AppDatabase(path.join(root,"data"),undefined,false);
  const service=new VoiceSubmissionService(instance.config,second,{audioRoot:root,transcribe:async()=>assert.fail("already recognized")},()=>{},()=>{});
  try {
    await service.pump();
    const ready=second.updatePendingPromptWithFiles({id,expectedUpdatedAt:opened.updated_at,
      content:"文字新内容",quoteExcerpt:null,selection,nextStatus:"queued",newFiles:[],userId:user});
    assert.equal(ready?.content,"文字录音新内容");
    assert.equal(ready?.voiceSubmission?.slot_at,initial.voiceSubmission.slot_at);
    assert.equal(ready?.voiceSubmission?.state,"completed");
    assert.equal(second.getNextDispatchablePendingPrompt()?.id,id);
  } finally {service.stop();await service.wait();second.close();}
});

test("voice batch: overlapping Stop requests can resolve in reverse, count the completed draft and never recognize either twice",async t=>{
  const {instance,db,cid,post,agent,headers,gates,calls,until,detail}=await fixture(t);
  const id=db.createPendingPrompt(uuid(),cid,"x",selection).id;
  const editor="/pending-prompts/"+id;
  const opened=(await post(editor+"/edit").expect(200)).body.editingPrompt;
  const clips=[{clientRecordingId:uuid(),insertAt:1},{clientRecordingId:uuid(),insertAt:1}];
  const stop=(i:number)=>agent.post("/api/transcriptions").set(headers)
    .field("clientRecordingId",clips[i].clientRecordingId).field("requestId",uuid())
    .field("conversationId",cid).field("purpose","composer")
    .attach("audio",Buffer.from(String(i)),wav).then(response=>response);
  const first=stop(0);
  await until(()=>calls()===1);
  const second=stop(1);
  await until(()=>calls()===2);
  const submit=()=>post(editor+"/voice-edit").field("expectedUpdatedAt",opened.updated_at)
    .field("message","x").field("clips",JSON.stringify(clips))
    .attach("files",Buffer.from("0"),wav).attach("files",Buffer.from("1"),wav);
  const accepted=(await submit().expect(202)).body.pendingPrompt;
  assert.deepEqual(accepted.voiceSubmission.clipProgress,{total:2,completed:0});
  gates[1].release("B");
  assert.equal((await second).status,200);
  const pending=(await detail()).pendingPrompts[0];
  assert.deepEqual(pending.voiceSubmission.clipProgress,{total:2,completed:1});
  assert.equal(pending.content,"x");
  assert.equal(db.getNextDispatchablePendingPrompt(),undefined);
  gates[0].release("A");
  assert.equal((await first).status,200);
  await instance.waitForBackgroundTasks();
  const ready=db.getPendingPrompt(id)!;
  assert.equal(ready.content,"x\nA\nB");
  assert.equal(ready.voiceSubmission?.clipProgress,undefined);
  assert.equal(calls(),2);
  assert.equal((await submit().expect(202)).body.replay,true);
  assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM voice_transcriptions WHERE pending_prompt_id=?").get(id)?.n,2);
});

test("multipart CRLF keeps UTF-16 textarea offsets on the same line after handoff", async t => {
  const {instance,db,cid,post,gates,calls,until} = await fixture(t);
  const id = db.createPendingPrompt(uuid(),cid,"before",selection).id;
  const editor = "/pending-prompts/"+id;
  const opened = (await post(editor+"/edit").expect(200)).body.editingPrompt;
  const base = "甲\n乙\n丙😀";
  const clips = [{clientRecordingId:uuid(),insertAt:1},{clientRecordingId:uuid(),insertAt:base.length}];
  const response = (await post(editor+"/voice-edit")
    .field("message",base.replace(/\n/g,"\r\n")).field("expectedUpdatedAt",opened.updated_at)
    .field("clips",JSON.stringify(clips)).field("removedFileIds","[]")
    .attach("files",Buffer.from("A"),wav).attach("files",Buffer.from("B"),mp4).expect(202)).body;
  assert.equal(response.pendingPrompt.content,base);
  await until(()=>calls()===1);
  gates[0].release("A");
  await until(()=>calls()===2);
  gates[1].release("B");
  await instance.waitForBackgroundTasks();
  assert.equal(db.getPendingPrompt(id)?.content, "甲A\n乙\n丙😀\nB");
});
