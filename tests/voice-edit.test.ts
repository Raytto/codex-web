import { nextDraftRevision } from "../server/draft-revision.js";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import request from "supertest";
import { AppDatabase, LEGACY_USER_ID } from "../server/db.js";
import { loadConfig } from "../server/config.js";
import { createApp } from "../server/app.js";
import { TranscriptionService } from "../server/transcription.js";
import { VoiceSubmissionService } from "../server/voice-submissions.js";
import { moveVoiceCaret } from "../src/voice-edit-caret.js";
import { resolveVoiceRecordingPath } from "../server/voice-recording.js";

const uuid=()=>crypto.randomUUID(), selection={model:"gpt-test",reasoningEffort:"low"};
const user=LEGACY_USER_ID;
function setup(t:test.TestContext) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"voice-edit-"));
  const config=loadConfig({dataRoot:root,tenantRoot:path.join(root,"tenants"),queueAutoStart:false});
  const db=new AppDatabase(root,undefined,false);
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
  const conversation=db.createConversation(uuid(),"edit");
  const filePath=path.join(root,"edit.webm"); fs.writeFileSync(filePath,"test audio");
  const pendingId=uuid();
  db.createPendingPrompt(pendingId,conversation.id,"old",selection);
  const edit=(content="甲乙",insertAt=1)=>({
    conversation,pendingId,expectedUpdatedAt:db.beginEditingPendingPrompt(pendingId)!.updated_at,recordingId:uuid(),
    content,quote:"quote",insertAt,voiceIds:[],files:[],fileHashes:[],removeFileIds:[],
    maximumBytes:1024*1024,mimeType:"audio/webm",filePath,
  });
  const service=(transcribe:()=>Promise<string>,deliver?:ConstructorParameters<typeof VoiceSubmissionService>[5],database=db)=>
    new VoiceSubmissionService(config,database,{audioRoot:root,transcribe},()=>{},()=>{},deliver);
  return {db,root,conversation,pendingId,edit,service};
}

test("edit receipt owns a single pending id, caret, position and optional ordered delivery across restart", async t=>{
  const {db,root,conversation:c,pendingId:pid,edit,service}=setup(t);
  const v=service(async()=>{throw Error("must recover first");});
  const first=edit(),a=v.acceptEdit(first);
  assert.equal(a.pendingPrompt!.id,pid);
  assert.equal(a.pendingPrompt!.voiceSubmission?.editable,1);
  assert.equal(db.listPendingPrompts(c.id,"editing").length,0);
  assert.equal(db.listPendingPrompts(c.id)[0].id,pid);
  assert.equal(db.getNextDispatchablePendingPrompt(),undefined);
  const b=edit("新甲乙",2);
  assert.equal(db.listPendingPrompts(c.id,"editing").length,1);
  assert.equal(db.listPendingPrompts(c.id).length,0);
  assert.throws(()=>v.requestSteer(user,pid,"steer","com-target"));
  assert.equal(v.acceptEdit(first).replay,true);
  assert.throws(()=>v.acceptEdit({...first,content:"改"}));
  assert.throws(()=>v.acceptEdit({...first,recordingId:uuid()}));
  v.acceptEdit(b);
  const other=db.createPendingPrompt(uuid(),c.id,"third",selection);
  db.reorderPendingPrompts(c.id,[other.id,pid]);
  assert.equal(db.getNextDispatchablePendingPrompt()!.id,other.id);
  db.reorderPendingPrompts(c.id,[pid,other.id]);
  assert.equal(db.getNextDispatchablePendingPrompt(),undefined);
  v.requestSteer(user,pid,"steer","remote-target");
  assert.equal(db.beginEditingPendingPrompt(pid),undefined);
  v.stop();
  const reopened=new AppDatabase(root,undefined,false);
  t.after(()=>reopened.close());
  let calls=0,delivered=0;
  const recovered=service(async()=>++calls===1?"片段1":"片段2",async p=>{
    assert.equal(p.voiceSubmission?.target_job_id,"remote-target");
    assert.equal(p.voiceSubmission?.steer_action,"steer");
    assert.equal(p.content,"新甲片段1\n片段2乙");
    assert.equal(p.quote_excerpt,"quote");
    assert.equal(p.id,pid);assert.equal(p.position,1);
    delivered++;
    reopened.deletePendingPrompt(pid);
  },reopened);
  await Promise.all([recovered.pump(),recovered.pump()]);
  assert.equal(calls,2);assert.equal(delivered,1);
  assert.equal(recovered.acceptEdit(b).pendingPrompt,null);
  assert.equal(recovered.acceptEdit(first).pendingPrompt,null);
  await recovered.pump();assert.equal(delivered,1);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM voice_edit_clips").get()!.n,0);
});

test("recognition while the editor is open stays held and rebases to latest manual edit on save or restore",async t=>{
  const {db,conversation:c,pendingId:pid,edit,service}=setup(t);
  const v=service(async()=>"中");
  v.acceptEdit(edit());
  const opened=db.beginEditingPendingPrompt(pid)!;
  assert.equal(db.beginEditingPendingPrompt(pid),undefined);
  await v.pump();
  assert.equal(db.getPendingPrompt(pid)!.content,"甲乙");
  assert.equal(db.getNextDispatchablePendingPrompt(),undefined);
  assert.equal(db.listPendingPrompts(c.id,"editing")[0].updated_at,opened.updated_at);
  const save=db.updatePendingPromptWithFiles({id:pid,expectedUpdatedAt:opened.updated_at,content:"开头甲乙",quoteExcerpt:null,
    selection,nextStatus:"queued",newFiles:[],userId:user});
  assert.equal(save?.content,"开头甲中乙");
  assert.equal(db.getNextDispatchablePendingPrompt()?.id,pid);
  v.acceptEdit(edit(save!.content,save!.content.length));
  db.beginEditingPendingPrompt(pid);
  await v.pump();assert.equal(db.getNextDispatchablePendingPrompt(),undefined);
  assert.equal(db.restorePendingPrompt(pid)?.content,"开头甲中乙\n中");
  assert.equal(moveVoiceCaret("ab","a😀b",2),4);
});

test("failed edit retains its clips, retries once and rejects cross-user, bad offset and rollback dispatch",async t=>{
  const {db,pendingId:pid,edit,service}=setup(t);
  let calls=0;
  const v=service(async()=>{if(!calls++)throw Error("offline");return "已恢复";});
  const a=edit("a😀b",3);
  assert.throws(()=>v.acceptEdit({...a,insertAt:2}));
  assert.throws(()=>v.acceptEdit({...a,conversation:{...a.conversation,user_id:uuid()}}));
  assert.throws(()=>v.acceptEdit({...a,maximumBytes:1}));
  v.acceptEdit(a);
  assert.throws(()=>db.sqlite.prepare("UPDATE pending_prompts SET status='queued' WHERE id=?").run(pid),/pending_voice_edit_not_resolved/);
  await v.pump();assert.equal(db.getPendingPrompt(pid)?.voiceSubmission?.state,"failed");
  assert.equal(v.retry(uuid(),pid),false);
  assert.ok(v.retry(user,pid));assert.equal(v.retry(user,pid),false);
  await v.pump();assert.equal(db.getPendingPrompt(pid)?.content,"a😀已恢复b");assert.equal(calls,2);
});

test("deleting a multi-clip edit cancels recognition, removes retained audio and cannot dispatch a late reply",async t=>{
  const {db,root,pendingId:pid,edit,service}=setup(t);
  let resolve!:(s:string)=>void;
  const v=service(()=>new Promise(r=>{resolve=r;}),async()=>assert.fail());
  const a=edit();v.acceptEdit(a);const b=edit();v.acceptEdit(b);
  const paths=[a,b].map(i=>resolveVoiceRecordingPath(root,JSON.parse(v.get(user,i.recordingId)!.audio_json).relativePath));
  v.requestSteer(user,pid,"steer","com-target");
  const active=v.pump();
  v.cancel(pid); db.deletePendingPrompt(pid);
  resolve("late");await active;
  assert.equal(paths.filter(f=>fs.existsSync(f)).length,0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM voice_submissions WHERE state='cancelled'").get()!.n,2);
  assert.equal(v.acceptEdit(a).pendingPrompt,null);
  assert.equal(db.getVoiceTranscriptionByClientRecordingId(user,a.recordingId),undefined);
});

test("multipart edit acknowledges before ASR and preserves unrelated draft, files, quote and recognition through retries",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"voice-edit-api-"));
  let resolve!:(s:string)=>void,calls=0;
  const recognition=new Promise<string>(r=>{resolve=r;});
  t.mock.method(TranscriptionService.prototype,"transcribe",()=>{calls++;return recognition;});
  const instance=createApp({projectRoot:process.cwd(),dataRoot:path.join(root,"data"),tenantRoot:path.join(root,"tenants"),
    username:"tester",passwordHash:bcrypt.hashSync("voice-edit-test",4),sessionSecret:crypto.randomBytes(32).toString("hex"),queueAutoStart:false});
  const {db}=instance;
  t.after(async()=>{resolve("声");instance.beginShutdown();await instance.waitForBackgroundTasks();db.close();fs.rmSync(root,{recursive:true,force:true});});
  const c=db.createConversation(uuid(),"api"),pid=uuid(),recording=uuid();
  db.createPendingPrompt(pid,c.id,"a",selection);
  const opened=db.beginEditingPendingPrompt(pid)!;
  const agent=request.agent(instance.app),csrf=(await agent.post("/api/auth/login").send({username:"tester",password:"voice-edit-test"}).expect(200)).body.csrfToken;
  const api="/api/conversations/"+c.id;
  await agent.put(api+"/draft").set("X-CSRF-Token",csrf).send({message:"独立的主草稿",content:"独立的主草稿"}).expect(200);
  const send=(file="attachment")=>agent.post(api+"/pending-prompts/"+pid+"/voice-edit").set("X-CSRF-Token",csrf)
    .field("expectedUpdatedAt",opened.updated_at).field("message","甲乙").field("quoteExcerpt","引文").field("insertAt","1")
    .field("voiceTranscriptionIds","[]").field("removedFileIds","[]").field("clientRecordingId",recording)
    .attach("files",Buffer.from("fake audio"),{filename:"recording.webm",contentType:"audio/webm"})
    .attach("files",Buffer.from(file),"draft.txt");
  const result=await send().expect(202);
  assert.equal(result.body.pendingPrompt.id,pid);
  assert.equal(result.body.pendingPrompt.files.length,1);
  await send().expect(202);await send("different").expect(409);
  assert.equal(db.getNextDispatchablePendingPrompt(),undefined);
  resolve("声");await instance.waitForBackgroundTasks();
  const final=db.getPendingPrompt(pid)!;
  assert.equal(final.content,"甲声乙");assert.equal(final.quote_excerpt,"引文");
  assert.equal(final.files.length,1);assert.equal(calls,1);
  assert.equal(db.getComposerDraft(c.id)?.content,"独立的主草稿");
  assert.equal(db.getNextDispatchablePendingPrompt()?.id,pid);
});

test("Remote delivery stays bound to the original live job and a changed target cannot consume a late edit",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"voice-edit-node-"));
  const instance=createApp({projectRoot:process.cwd(),dataRoot:path.join(root,"data"),tenantRoot:path.join(root,"tenants"),
    username:"tester",passwordHash:bcrypt.hashSync("voice-edit-test",4),sessionSecret:crypto.randomBytes(32).toString("hex"),queueAutoStart:false});
  const {db}=instance,agent=request.agent(instance.app);
  const csrf=(await agent.post("/api/auth/login").send({username:"tester",password:"voice-edit-test"}).expect(200)).body.csrfToken;
  const project=db.createProject(uuid(),user,"remote",root,"remote:fixture-node");
  const selection={model:"fixture-text",reasoningEffort:"high"};
  const launched:string[]=[];
  instance.remoteWorkers.steer=async (jobId,text,files)=>{
    assert.match(text,/前段补充后段/);assert.match(text,/原始引用/);
    assert.equal(files.length,1);assert.equal(fs.readFileSync(files[0].absolutePath,"utf8"),"fixture");
    launched.push(jobId);return "fixture-turn";
  };
  let finish!:(text:string)=>void;
  t.mock.method(TranscriptionService.prototype,"transcribe",()=>new Promise<string>(resolve=>{finish=resolve;}));
  t.after(async()=>{finish?.("补充");instance.beginShutdown();await instance.waitForBackgroundTasks();db.close();fs.rmSync(root,{recursive:true,force:true});});
  for(const changed of [false,true]){
    const cid=db.createConversation(uuid(),"test",selection,user,project.id).id,pid=uuid();
    const job=db.createJob(uuid(),cid,null,selection);db.updateJob(job.id,"running");
    db.createPendingPrompt(pid,cid,"前段后段",selection);
    const opened=db.beginEditingPendingPrompt(pid)!;
    const route="/api/conversations/"+cid+"/pending-prompts/"+pid;
    await agent.post(route+"/voice-edit").set("X-CSRF-Token",csrf)
      .field("expectedUpdatedAt",opened.updated_at).field("message","前段后段").field("quoteExcerpt","原始引用").field("insertAt","2")
      .field("clientRecordingId",uuid()).attach("files",Buffer.from("fake audio"),{filename:"recording.webm",contentType:"audio/webm"})
      .attach("files",Buffer.from("fixture"),"test.txt").expect(202);
    for(let i=0;i<2;i++)await agent.post(route+"/steer").set("X-CSRF-Token",csrf).send({targetJobId:job.id}).expect(202);
    assert.equal(launched.length,changed?1:0);
    if(changed){
      db.updateJob(job.id,"completed");db.workflows.settled(job.id);
      db.updateJob(db.createJob(uuid(),cid,null,selection).id,"running");
    }
    finish("补充");await instance.waitForBackgroundTasks();
    assert.equal(launched.length,1);
    if(!changed){
      assert.equal(launched[0],job.id);
      assert.equal(db.getPendingPrompt(pid),undefined);
      assert.equal(db.listMessages(cid).filter(m=>m.content==="前段补充后段").length,1);
    } else {
      const hold=db.getPendingPrompt(pid)!;
      assert.equal(hold.content,"前段补充后段");assert.equal(hold.voiceSubmission?.steer_state,"requested");
      assert.equal(hold.voiceSubmission?.target_job_id,job.id);
      assert.equal(hold.steer_continuation,0);
      assert.equal(hold.files.length,1);
      assert.equal(db.materializePendingPrompt(pid,uuid(),uuid()),undefined);
    }
  }
});

test("composer saves, file receipts and reopened queue edits cannot reuse a revision when the clock steps back", () => {
  const previous = new Date(Date.now() + 60_000).toISOString();
  const saved = nextDraftRevision(previous);
  assert.equal(Date.parse(saved), Date.parse(previous) + 1);
  assert.ok(nextDraftRevision(saved) > saved);
});
