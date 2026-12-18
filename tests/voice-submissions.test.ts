process.env.CWW_NATIVE_AUDIO_MODEL = "fixture-audio";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import request from "supertest";
import { AppDatabase, LEGACY_USER_ID, type VoiceTranscriptionRow } from "../server/db.js";
import { loadConfig } from "../server/config.js";
import { createApp } from "../server/app.js";
import { selectTranscriptionKeywords, TranscriptionService } from "../server/transcription.js";
import { VoiceSubmissionService } from "../server/voice-submissions.js";
import { resolveVoiceRecordingPath } from "../server/voice-recording.js";
import { HOST_ROOT_USER_ID } from "../server/host-root-user.js";
import { parseAstraTranscript } from "../server/transcription-astra.js";

function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "voice-send-test-"));
  const config = loadConfig({ dataRoot: path.join(root, "data"), tenantRoot: path.join(root, "tenants"), queueAutoStart: false });
  fs.mkdirSync(config.dataRoot, { recursive: true });
  const db = new AppDatabase(config.dataRoot, undefined, false);
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const conversation = db.createConversation(crypto.randomUUID(), "voice send");
  const filePath = path.join(root, "input.webm"); fs.writeFileSync(filePath, "audio fixture");
  const audioRoot = path.join(root, "voice-input"); fs.mkdirSync(audioRoot);
  const input = { conversation, recordingId: crypto.randomUUID(), filePath, mimeType: "audio/webm", content: "typed context", quote: "quote", selection: { model: "gpt-test", reasoningEffort: "low" }, voiceIds: [] as string[], maximumBytes: 1024 * 1024 };
  return { root, config, db, input, audioRoot };
}

test("OpenAI submission uses account enabled terms, excludes later messages, persists provider and duration and switches back", async t => {
  const f=fixture(t); f.config.transcriptionProvider="openai"; f.config.openaiTranscriptionModel="gpt-transcribe";
  const other=crypto.randomUUID(); f.db.sqlite.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(other,"other-fixture","Other fixture","unused",new Date().toISOString(),new Date().toISOString());
  const insert=f.db.sqlite.prepare("INSERT INTO voice_lexicon_terms(id,user_id,canonical_key,canonical_text,status,pinned,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)");
  const now=new Date().toISOString(), term=crypto.randomUUID();
  insert.run(term,LEGACY_USER_ID,"atlas","AtlasWidget","active",now,now);
  insert.run(crypto.randomUUID(),other,"private","OtherTenantTerm","active",now,now);
  f.db.setVoiceLexiconTermDisabled(LEGACY_USER_ID,term,true);
  const hiddenFixed=crypto.randomUUID();insert.run(hiddenFixed,LEGACY_USER_ID,"pdf-fixed","PDF","suppressed",now,now);
  for(let i=0;i<113;i++)insert.run(crypto.randomUUID(),LEGACY_USER_ID,`eligible-${i}`,`EligibleTerm${i}`,"active",now,now);
  for(let i=0;i<12;i++)f.db.sqlite.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES(?,?,?,?,?)").run(crypto.randomUUID(),f.input.conversation.id,i%2?"user":"assistant",`history-${i}`,`2026-01-01T00:00:${String(i).padStart(2,'0')}.000Z`);
  let calls=0;
  const service=new VoiceSubmissionService(f.config,f.db,{audioRoot:f.audioRoot,transcribe:async(_file,context,options)=>{
    const words=selectTranscriptionKeywords(context?.personalizedTerms??[]).values;
    assert.equal(words.includes("OtherTenantTerm"),false);
    assert.equal(words.filter(w=>w.startsWith("EligibleTerm")).length,113);
    assert.ok(context?.excludedTerms?.includes("PDF"));
    assert.deepEqual(context?.recentMessages?.map(m=>m.content),Array.from({length:10},(_,i)=>`history-${i+2}`));
    assert.equal(words.includes("AtlasWidget"),calls!==0);
    assert.equal(context?.recentMessages?.some(m=>m.content==="future-message"),false);
    options?.onUsage?.(3); calls++;return "识别文本";
  }},()=>{},()=>{});
  const first=service.accept(f.input)!;
  f.db.sqlite.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES(?,?,?,?,?)").run(crypto.randomUUID(),f.input.conversation.id,"user","future-message","2099-01-01T00:00:00.000Z");
  await service.pump();const row=f.db.getVoiceTranscriptionByClientRecordingId(LEGACY_USER_ID,f.input.recordingId)!;
  assert.equal(row.provider,"openai");assert.equal(row.model,"gpt-transcribe");assert.equal(row.usage_seconds,3);
  assert.match(row.prompt_version,/openai/);assert.equal(service.accept(f.input)!.id,first.id);assert.equal(calls,1);
  f.db.setVoiceLexiconTermDisabled(LEGACY_USER_ID,term,false);f.config.transcriptionProvider="dashscope";
  const next={...f.input,recordingId:crypto.randomUUID()}; service.accept(next);await service.pump();
  assert.equal(f.db.getVoiceTranscriptionByClientRecordingId(LEGACY_USER_ID,next.recordingId)?.provider,"dashscope");
  assert.equal(f.db.getVoiceTranscriptionByClientRecordingId(LEGACY_USER_ID,next.recordingId)?.model,f.config.dashscopeModel);
});

test("owner queue persists only actual Astra metering and deduplicates retries by recording ID", async t => {
  const f = fixture(t);
  const now = new Date().toISOString();
  f.config.transcriptionProvider = "openai";
  f.db.createUser({ id: HOST_ROOT_USER_ID, username:"host", display_name:"Host", password_hash:"unused", role:"owner", status:"active", created_at:now, updated_at:now });
  const project = f.db.createProject(crypto.randomUUID(), HOST_ROOT_USER_ID, "Project", path.join(f.root, "project"));
  const conversation = f.db.createConversation(crypto.randomUUID(),"Owner",undefined,HOST_ROOT_USER_ID,project.id);
  const input = { ...f.input, conversation };
  let calls = 0;
  const service = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async (_,__, options) => {
    assert.equal(options?.userId,HOST_ROOT_USER_ID);
    calls++;
    const result = parseAstraTranscript({status:"completed",model:"fixture-audio",reasoning:{effort:"low"},
      output:[{type:"message",role:"assistant",content:[{type:"output_text",text:"尾句"}]}],
      usage:{input_tokens:24617,output_tokens:45,input_tokens_details:{cache_write_tokens:24498},output_tokens_details:{reasoning_tokens:0},
        untrusted:"do not retain"}});
    options?.onUsage?.(1200);
    options?.onAstraUsage?.(result.usage);
    return result.text;
  } }, () => {}, () => {});
  const accepted = service.accept(input)!;
  await service.pump();
  const row = f.db.getVoiceTranscriptionByClientRecordingId(HOST_ROOT_USER_ID, input.recordingId)!;
  assert.equal(row.model,"fixture-audio");
  assert.equal(row.provider,"openai");
  assert.equal(row.usage_seconds,1200);
  assert.deepEqual(JSON.parse(row.usage_json!), {model:"fixture-audio",effort:"low",inputTokens:24617,outputTokens:45,cacheWriteTokens:24498,reasoningTokens:0});
  assert.match(f.db.getPendingPrompt(accepted.id)!.content, /typed context\n尾句/);
  assert.equal(service.accept(input)?.id,accepted.id);
  await service.pump();
  assert.equal(calls,1);
});

test("new voice submission recovers prior recognized draft links after reload and retries only once", t => {
  const f = fixture(t), priorId = crypto.randomUUID();
  f.db.createVoiceTranscription({ id: priorId, userId: LEGACY_USER_ID, conversationId: f.input.conversation.id,
    rawText: "prior speech", model: "fixture", promptVersion: "fixture", selectedTermIds: [] });
  f.db.saveComposerDraft(f.input.conversation.id, f.input.content, f.input.quote, [priorId]);
  const service = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async () => "next speech" }, () => {}, () => {});
  const accepted = service.accept(f.input)!; // The new browser supplies no IDs.
  assert.equal((f.db.sqlite.prepare("SELECT * FROM voice_transcriptions WHERE id=?").get(priorId) as VoiceTranscriptionRow | undefined)?.pending_prompt_id, accepted.id);
  assert.equal(f.db.getComposerDraft(f.input.conversation.id), undefined);
  assert.equal(service.accept(f.input)?.id, accepted.id);
  assert.equal(f.db.listPendingPrompts(f.input.conversation.id).length, 1);
  // A late acknowledgement for the old recording must not discard a newer
  // recognized draft even when it happens to contain identical text.
  const newerId = crypto.randomUUID();
  f.db.createVoiceTranscription({ id: newerId, userId: LEGACY_USER_ID, conversationId: f.input.conversation.id,
    rawText: f.input.content, model: "fixture", promptVersion: "fixture", selectedTermIds: [] });
  f.db.saveComposerDraft(f.input.conversation.id, f.input.content, f.input.quote, [newerId]);
  assert.equal(service.accept(f.input)?.id, accepted.id);
  assert.deepEqual(f.db.getComposerDraftVoiceTranscriptionIds(f.input.conversation.id), [newerId]);
});

test("cancelling queued recognition aborts its upstream signal without resurrecting results", async t=>{
  const f=fixture(t);let aborted=false;
  const service=new VoiceSubmissionService(f.config,f.db,{audioRoot:f.audioRoot,transcribe:async(_f,_c,options)=>new Promise((_resolve,reject)=>{
    options!.signal!.addEventListener("abort",()=>{aborted=true;reject(options!.signal!.reason);},{once:true});
  })},()=>{},()=>{});
  const pending=service.accept(f.input)!;const running=service.pump();service.cancel(pending.id);await running;
  assert.equal(aborted,true);assert.equal(service.get(LEGACY_USER_ID,f.input.recordingId)?.state,"cancelled");
  assert.equal(f.db.getVoiceTranscriptionByClientRecordingId(LEGACY_USER_ID,f.input.recordingId),undefined);
});

test("accepted voice preserves draft attachments, blocks execution and later inputs, and acknowledges before recognition", async t => {
  const f = fixture(t);
  let resolve!: (text: string) => void;
  const deferred = new Promise<string>(r => { resolve = r; });
  let calls = 0;
  const service = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async () => { calls++; return deferred; } }, () => {}, () => {});
  const priorVoiceId = crypto.randomUUID();
  f.db.createVoiceTranscription({ id: priorVoiceId, userId: LEGACY_USER_ID, rawText: "prior speech", model: "test", promptVersion: "test", selectedTermIds: [] });
  f.input.voiceIds.push(priorVoiceId);
  f.db.saveComposerDraft(f.input.conversation.id, f.input.content, f.input.quote);
  const fileId = crypto.randomUUID();
  f.db.addFile({ id: fileId, conversation_id: f.input.conversation.id, message_id: null, composer_draft_id: f.input.conversation.id,
    original_name: "image.png", relative_path: "uploads/image.png", mime_type: "image/png", size: 3, kind: "upload", created_at: new Date().toISOString() });
  const accepted = service.accept(f.input)!;
  assert.equal(accepted.voiceSubmission?.state, "queued");
  assert.equal(accepted.status, "editing", "an older binary cannot dispatch unresolved audio after rollback"); assert.equal(accepted.files[0]?.id, fileId);
  assert.equal(f.db.getComposerDraft(f.input.conversation.id), undefined);
  const later = f.db.createPendingPrompt(crypto.randomUUID(), f.input.conversation.id, "later", f.input.selection);
  assert.deepEqual(f.db.listDispatchablePendingPrompts(), []);
  assert.equal(f.db.materializePendingPrompt(accepted.id, crypto.randomUUID(), crypto.randomUUID()), undefined);
  assert.equal(f.db.restorePendingPrompt(accepted.id), undefined);
  assert.equal(f.db.beginEditingPendingPrompt(accepted.id)?.voice_editor, 1);
  assert.equal(f.db.beginEditingPendingPrompt(accepted.id), undefined, "the same item cannot be reopened twice");
  assert.equal(f.db.restorePendingPrompt(accepted.id)?.voice_editor, 0);
  assert.deepEqual(f.db.listDispatchablePendingPrompts(), []);
  assert.equal(f.db.updateEditingPendingPrompt(accepted.id, "must not replace accepted input", f.input.selection), undefined);
  assert.equal(f.db.getConversation(f.input.conversation.id)?.has_pending_work, 1);
  f.db.sqlite.prepare("INSERT INTO para_pending_context(pending_id,snapshot) VALUES(?,?)").run(accepted.id, '{"accepted":true}');
  const running = service.pump();
  assert.equal(service.accept(f.input)!.id, accepted.id);
  assert.equal(service.accept({ ...f.input, voiceIds: [] })!.id, accepted.id, "lost response then browser reload reuses the receipt even without in-memory prior voice IDs");
  f.db.saveComposerDraft(f.input.conversation.id, f.input.content, f.input.quote);
  service.accept(f.input);
  assert.equal(f.db.getComposerDraft(f.input.conversation.id), undefined, "pagehide cannot restore already-sent text after receipt retry");
  f.db.saveComposerDraft(f.input.conversation.id, "newer draft from another page", null);
  service.accept(f.input);
  assert.equal(f.db.getComposerDraft(f.input.conversation.id)?.content, "newer draft from another page");
  assert.equal(calls, 1);
  assert.throws(() => service.accept({ ...f.input, content: "changed" }), /不同发送内容/);
  resolve("recognized speech"); await running;
  const ready = f.db.getPendingPrompt(accepted.id)!;
  assert.equal(ready.content, "typed context\nrecognized speech"); assert.equal(ready.quote_excerpt, "quote");
  assert.equal(ready.voiceSubmission?.state, "completed");
  assert.equal((f.db.sqlite.prepare("SELECT snapshot FROM para_pending_context WHERE pending_id=?").get(accepted.id) as { snapshot: string }).snapshot, '{"accepted":true}');
  assert.deepEqual(f.db.listDispatchablePendingPrompts().map(p => p.id), [accepted.id, later.id]);
  const job = f.db.materializePendingPrompt(accepted.id, crypto.randomUUID(), crypto.randomUUID())!;
  assert.equal(f.db.getMessage(job.message_id!)!.content, ready.content);
  assert.equal(f.db.listFilesForMessage(job.message_id!)[0]?.id, fileId);
  assert.equal(service.accept(f.input), null, "retry after materialization does not enqueue twice");
});

test("database acceptance failure removes audio and leaves the composer intact", t => {
  const f = fixture(t);
  const service = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async () => "unused" }, () => {}, () => {});
  f.db.saveComposerDraft(f.input.conversation.id, "unsent text", "quote");
  const originalExec = f.db.sqlite.exec.bind(f.db.sqlite);
  const mocked = t.mock.method(f.db.sqlite, "exec", (sql: string) => {
    if (sql === "BEGIN IMMEDIATE") throw new Error("injected database busy");
    return originalExec(sql);
  });
  assert.throws(() => service.accept(f.input), /injected database busy/);
  mocked.mock.restore();
  assert.equal(f.db.getComposerDraft(f.input.conversation.id)?.content, "unsent text");
  assert.equal(f.db.listPendingPrompts(f.input.conversation.id).length, 0);
  const recordings = path.join(f.config.dataRoot, "voice-recordings");
  assert.deepEqual(fs.readdirSync(recordings, { recursive: true }).filter(p => fs.statSync(path.join(recordings, String(p))).isFile()), []);
});

test("server restart resumes a persisted processing receipt and recognized content is committed once", async t => {
  const f = fixture(t);
  const first = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async () => "unused" }, () => {}, () => {});
  const accepted = first.accept(f.input)!;
  f.db.sqlite.prepare("UPDATE voice_submissions SET state='processing'").run();
  first.stop();
  const reopened = new AppDatabase(f.config.dataRoot, undefined, false);
  try {
    const recovered = new VoiceSubmissionService(f.config, reopened, { audioRoot: f.audioRoot, transcribe: async () => "after restart" }, () => {}, () => {});
    await recovered.pump();
    assert.equal(reopened.getPendingPrompt(accepted.id)?.content, "typed context\nafter restart");
    await recovered.pump();
    assert.equal((reopened.sqlite.prepare("SELECT count(*) AS n FROM voice_transcriptions").get() as { n: number }).n, 1);
  } finally { reopened.close(); }
});

test("recognition failure retains audio, retry is explicit and tenant ownership is enforced", async t => {
  const f = fixture(t);
  f.config.transcriptionProvider = "openai";
  const attempts: string[] = [];
  const service = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async (_file, _context, options) => {
    attempts.push(options!.provider!);
    if (options?.provider === "openai") throw new Error("provider unavailable");
    return "retry success";
  } }, () => {}, () => {});
  const accepted = service.accept(f.input)!;
  await service.pump();
  assert.equal(f.db.getPendingPrompt(accepted.id)?.voiceSubmission?.state, "failed");
  const row = service.get(LEGACY_USER_ID, f.input.recordingId)!;
  assert.equal(fs.existsSync(resolveVoiceRecordingPath(f.config.dataRoot, JSON.parse(row.audio_json).relativePath)), true);
  assert.equal(service.retry(crypto.randomUUID(), accepted.id), false);
  f.db.setTranscriptionProvider(LEGACY_USER_ID, "dashscope");
  assert.equal(f.db.getTranscriptionProvider(crypto.randomUUID(), "openai"), "openai");
  assert.equal(service.retry(LEGACY_USER_ID, accepted.id), true);
  await service.pump();
  assert.equal(f.db.getPendingPrompt(accepted.id)?.voiceSubmission?.state, "failed");
  assert.equal(service.retry(LEGACY_USER_ID, accepted.id, "dashscope", row.id, 1), true);
  await service.pump(); assert.equal(f.db.getPendingPrompt(accepted.id)?.voiceSubmission?.state, "completed");
  assert.deepEqual(attempts, ["openai", "openai", "dashscope"]);
  assert.equal(f.db.getVoiceTranscriptionByClientRecordingId(LEGACY_USER_ID, f.input.recordingId)?.provider, "dashscope");
});

test("deleting a pending voice while recognition is running prevents resurrection and removes owned audio", async t => {
  const f = fixture(t); let resolve!: (text: string) => void;
  const service = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: () => new Promise(r => { resolve = r; }) }, () => {}, () => {});
  const accepted = service.accept(f.input)!; const row = service.get(LEGACY_USER_ID, f.input.recordingId)!;
  const running = service.pump();
  service.cancel(accepted.id); f.db.deletePendingPrompt(accepted.id);
  resolve("must not run"); await running;
  assert.equal(service.get(LEGACY_USER_ID, f.input.recordingId)?.state, "cancelled");
  assert.equal(f.db.listMessages(f.input.conversation.id).length, 0);
  assert.equal(fs.existsSync(resolveVoiceRecordingPath(f.config.dataRoot, JSON.parse(row.audio_json).relativePath)), false);
});

test("real upload API returns202 while ASR is pending; refresh shows saved status and text plus files survives", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "voice-send-api-"));
  let resolve!: (text: string) => void;
  const promise = new Promise<string>(r => { resolve = r; });
  t.mock.method(TranscriptionService.prototype, "transcribe", () => promise);
  const instance = createApp({ projectRoot: process.cwd(), dataRoot: path.join(root, "data"), tenantRoot: path.join(root, "tenants"),
    username: "owner", passwordHash: bcrypt.hashSync("voice-send-test", 4), sessionSecret: "voice-send-test-session-secret-at-least32characters", queueAutoStart: false });
  t.after(async () => { resolve("accepted transcript"); instance.beginShutdown(); await instance.waitForBackgroundTasks(); instance.db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const conversation = instance.db.createConversation(crypto.randomUUID(), "voice api");
  const agent = request.agent(instance.app);
  const login = await agent.post("/api/auth/login").send({ username: "owner", password: "voice-send-test" }).expect(200);
  const csrf = login.body.csrfToken;
  await agent.post(`/api/conversations/${conversation.id}/draft/files`).set("X-CSRF-Token", csrf).attach("files", Buffer.from("attachment text"), "context.txt").expect(201);
  const id = crypto.randomUUID();
  const draft=instance.db.getComposerDraft(conversation.id)!;
  const guard={revision:draft.updated_at,fileIds:draft.files.map(file=>file.id)};
  const send = (receipt:typeof guard & {receiptOnly?:boolean}=guard) => agent.post(`/api/conversations/${conversation.id}/voice-messages`).set("X-CSRF-Token", csrf)
    .field("draftReceipt",JSON.stringify(receipt))
    .field("clientRecordingId", id).field("message", "typed input").field("quoteExcerpt", "quoted text")
    .attach("audio", Buffer.from("fake audio"), { filename: "recording.webm", contentType: "audio/webm" });
  await send({...guard,fileIds:[]}).expect(412);
  await send({...guard,revision:"stale"}).expect(412);
  await send({...guard,receiptOnly:true}).expect(412);
  assert.equal(instance.db.listPendingPrompts(conversation.id).length,0);
  assert.equal(instance.db.getComposerDraft(conversation.id)?.files.length,1);
  const accepted = await send().expect(202); assert.equal(accepted.body.accepted, true);
  await agent.post(`/api/conversations/${conversation.id}/pending-prompts/${accepted.body.pendingPrompt.id}/restore`).set("X-CSRF-Token", csrf).expect(409);
  await agent.put(`/api/conversations/${conversation.id}/pending-prompts/${accepted.body.pendingPrompt.id}`).set("X-CSRF-Token", csrf).field("message", "cannot edit during recognition").expect(409);
  const refreshed = await agent.get(`/api/conversations/${conversation.id}`).expect(200);
  assert.ok(["queued", "processing"].includes(refreshed.body.pendingPrompts[0].voiceSubmission.state));
  assert.equal(refreshed.body.pendingPrompts[0].files[0].original_name, "context.txt");
  const ghost=instance.db.saveComposerDraft(conversation.id,"typed input","quoted text")!;
  await send({...guard,receiptOnly:true}).expect(202);
  assert.equal(instance.db.getComposerDraft(conversation.id)?.updated_at,ghost.updated_at);
  await send({revision:ghost.updated_at,fileIds:[]}).expect(202);
  assert.equal(instance.db.getComposerDraft(conversation.id),undefined);
  instance.db.saveComposerDraft(conversation.id,"下一份草稿",null);
  const replay=await send({...guard,receiptOnly:true}).expect(202);
  assert.equal(replay.body.pendingPrompt.id,accepted.body.pendingPrompt.id);
  assert.equal(replay.body.replay,true);
  assert.equal(replay.body.composerDraft.content,"下一份草稿");
  assert.equal(instance.db.getComposerDraft(conversation.id)?.content,"下一份草稿");
  assert.equal(instance.db.listPendingPrompts(conversation.id).length,1);
  assert.equal(instance.db.listActiveJobsForConversation(conversation.id).length, 0);
  resolve("accepted transcript"); await instance.waitForBackgroundTasks();
  assert.equal(instance.db.getNextDispatchablePendingPrompt()?.id, accepted.body.pendingPrompt.id);
  assert.ok(instance.db.materializePendingPrompt(accepted.body.pendingPrompt.id, crypto.randomUUID(), crypto.randomUUID()));
  assert.equal(instance.db.getPendingPrompt(accepted.body.pendingPrompt.id), undefined);
  const messages = instance.db.listMessages(conversation.id);
  assert.equal(messages.length, 1); assert.equal(messages[0].content, "typed input\naccepted transcript");
  assert.equal(instance.db.listFilesForMessage(messages[0].id)[0].original_name, "context.txt");
  assert.equal(instance.db.listActiveJobsForConversation(conversation.id).length, 1);
});

test("deferred steer is durable, idempotent, and reserved from ordinary dispatch until delivery", async t => {
  const f = fixture(t);
  const first = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async () => "unused" }, () => {}, () => {});
  const pending = first.accept(f.input)!;
  assert.throws(() => first.requestSteer(crypto.randomUUID(), pending.id, "steer"));
  first.requestSteer(LEGACY_USER_ID, pending.id, "steer"); first.requestSteer(LEGACY_USER_ID, pending.id, "steer");
  f.db.sqlite.prepare("UPDATE voice_submissions SET state='processing' WHERE id=?").run(pending.voiceSubmission!.id);
  first.stop();
  const reopened = new AppDatabase(f.config.dataRoot, undefined, false);
  let calls = 0;
  try {
    const recovered = new VoiceSubmissionService(f.config, reopened, { audioRoot: f.audioRoot, transcribe: async () => "recognized after restart" }, () => {}, () => {}, async ready => {
      calls++; assert.equal(ready.content, "typed context\nrecognized after restart"); assert.equal(ready.quote_excerpt, "quote");
      assert.equal(reopened.getPendingPrompt(ready.id)?.voiceSubmission?.steer_state, "sending");
      assert.deepEqual(reopened.listDispatchablePendingPrompts(), []);
      assert.equal(reopened.getNextDispatchablePendingPrompt(), undefined);
      assert.equal(reopened.beginEditingPendingPrompt(ready.id), undefined);
      assert.equal(reopened.restorePendingPrompt(ready.id), undefined);
      assert.equal(recovered.requestSteer(LEGACY_USER_ID, ready.id, "steer").voiceSubmission?.steer_state, "sending");
      assert.ok(reopened.materializeSteeredPrompt(ready.id, crypto.randomUUID()));
    });
    await recovered.pump(); await recovered.pump();
    assert.equal(calls, 1); assert.equal(reopened.listMessages(f.input.conversation.id).length, 1);
    assert.equal(reopened.getPendingPrompt(pending.id), undefined);
  } finally { reopened.close(); }
});

test("recognition retry retains deferred steer; deleting an armed recording prevents late delivery", async t => {
  const f = fixture(t); let fail = true, calls = 0;
  const service = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async () => { if (fail) throw new Error("ASR failure"); return "retry text"; } }, () => {}, () => {}, async pending => {
    calls++; f.db.materializeSteeredPrompt(pending.id, crypto.randomUUID());
  });
  const pending = service.accept(f.input)!; service.requestSteer(LEGACY_USER_ID, pending.id, "steer");
  await service.pump(); assert.equal(calls, 0);
  assert.equal(f.db.getPendingPrompt(pending.id)?.voiceSubmission?.steer_state, "requested");
  fail = false; assert.equal(service.retry(LEGACY_USER_ID, pending.id), true); await service.pump(); assert.equal(calls, 1);
  let resolve!: (text: string) => void;
  const cancel = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: () => new Promise(r => { resolve = r; }) }, () => {}, () => {}, async () => { calls++; });
  const second = cancel.accept({ ...f.input, recordingId: crypto.randomUUID() })!;
  const work = cancel.pump(); cancel.requestSteer(LEGACY_USER_ID, second.id, "steer");
  cancel.cancel(second.id); f.db.deletePendingPrompt(second.id); resolve("must never deliver"); await work;
  assert.equal(calls, 1);
});

test("ambiguous automatic delivery stays held across restart and requires explicit retry or edit", async t => {
  const f = fixture(t); let calls = 0;
  const service = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async () => "recognized" }, () => {}, () => {}, async () => { calls++; throw new Error("delivery acknowledgement timed out"); });
  const pending = service.accept(f.input)!; service.requestSteer(LEGACY_USER_ID, pending.id, "steer");
  await service.pump(); await service.pump(); assert.equal(calls, 1);
  assert.equal(f.db.getPendingPrompt(pending.id)?.voiceSubmission?.steer_state, "failed");
  assert.deepEqual(f.db.listDispatchablePendingPrompts(), []);
  // Simulate the crash boundary after claiming, before recording the reply.
  f.db.sqlite.prepare("UPDATE voice_submissions SET steer_state='sending' WHERE id=?").run(pending.voiceSubmission!.id);
  const recovered = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async () => { throw new Error("must not recognize again"); } }, () => {}, () => {}, async () => { calls++; });
  await recovered.pump(); assert.equal(calls, 1);
  assert.match(f.db.getPendingPrompt(pending.id)!.voiceSubmission!.steer_error!, /未确认/);
  assert.deepEqual(f.db.listDispatchablePendingPrompts(), []);
  assert.ok(f.db.beginEditingPendingPrompt(pending.id));
  assert.equal(f.db.getPendingPrompt(pending.id)?.voiceSubmission?.steer_state, null);
  assert.ok(f.db.restorePendingPrompt(pending.id)); assert.equal(f.db.listDispatchablePendingPrompts()[0]?.id, pending.id);
});

test("API defers running-turn steering, rejects incompatible models, and never sends incomplete speech", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "voice-steer-api-"));
  let resolve!: (text: string) => void, deliveryResolve!: () => void, entered!: () => void;
  const recognized = new Promise<string>(r => { resolve = r; });
  const delivering = new Promise<void>(r => { entered = r; });
  const delivered = new Promise<void>(r => { deliveryResolve = r; });
  t.mock.method(TranscriptionService.prototype, "transcribe", () => recognized);
  const instance = createApp({ projectRoot: process.cwd(), dataRoot: path.join(root, "data"), tenantRoot: path.join(root, "tenants"),
    username: "pp", passwordHash: bcrypt.hashSync("voice-steer-test", 4), sessionSecret: "voice-steer-test-session-secret-at-least32characters", queueAutoStart: false });
  t.after(async () => { resolve("recognized"); deliveryResolve(); instance.beginShutdown(); await instance.waitForBackgroundTasks(); instance.db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const agent = request.agent(instance.app), login = await agent.post("/api/auth/login").send({ username: "pp", password: "voice-steer-test" }).expect(200);
  const csrf = login.body.csrfToken;
  const conversation = (await agent.post("/api/conversations").set("X-CSRF-Token", csrf).expect(201)).body.conversation;
  const job = instance.db.createJob(crypto.randomUUID(), conversation.id, null, { model: conversation.agent_model, reasoningEffort: conversation.reasoning_effort });
  instance.db.updateJob(job.id, "running");
  const receipt = await agent.post(`/api/conversations/${conversation.id}/voice-messages`).set("X-CSRF-Token", csrf)
    .field("clientRecordingId", crypto.randomUUID()).field("message", "typed context").field("quoteExcerpt", "quote")
    .attach("audio", Buffer.from("fake audio"), { filename: "recording.webm", contentType: "audio/webm" }).expect(202);
  const id = receipt.body.pendingPrompt.id, url = `/api/conversations/${conversation.id}/pending-prompts/${id}`;
  instance.db.sqlite.prepare("UPDATE jobs SET agent_model='antigravity:test' WHERE id=?").run(job.id);
  await agent.post(url + "/steer").set("X-CSRF-Token", csrf).expect(409);
  assert.equal(instance.db.getPendingPrompt(id)?.steer_expired, 1);
  instance.db.sqlite.prepare("UPDATE jobs SET agent_model=? WHERE id=?").run(conversation.agent_model, job.id);
  let calls = 0;
  instance.runner.steer = async (jobId, text) => {
    calls++; assert.equal(jobId, job.id); assert.match(text, /typed context\nrecognized/); assert.match(text, /quote/);
    entered(); await delivered; return "turn-fixture";
  };
  await agent.post(url + "/steer").set("X-CSRF-Token", csrf).expect(409);
  await agent.post(url + "/steer").set("X-CSRF-Token", csrf)
    .send({action:"steer",targetJobId:job.id,expectedSteerVersion:instance.db.getPendingPrompt(id)?.steer_version}).expect(202);
  await agent.post(url + "/steer").set("X-CSRF-Token", csrf).expect(202); assert.equal(calls, 0);
  resolve("recognized"); await delivering;
  await agent.delete(url).set("X-CSRF-Token", csrf).expect(409);
  await agent.post(url + "/edit").set("X-CSRF-Token", csrf).expect(409);
  await agent.post(url + "/steer").set("X-CSRF-Token", csrf).expect(202);
  deliveryResolve(); await instance.waitForBackgroundTasks();
  assert.equal(calls, 1); assert.equal(instance.db.listMessages(conversation.id).length, 1);
  assert.equal(instance.db.getPendingPrompt(id), undefined);
});

test("failed first action holds already recognized followers across restart until an explicit retry", async t => {
  const f = fixture(t);
  const target = f.db.createJob(crypto.randomUUID(), f.input.conversation.id, null, f.input.selection);
  const received: string[] = [];
  const service = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async (_file, context) => {
    if (context?.draftText?.startsWith("A")) throw new Error("first recognition failed");
    return "ready";
  } }, () => {}, () => {});
  const upload = (content: string) => service.accept({ ...f.input, content, recordingId: crypto.randomUUID() })!;
  const c = upload("C"), b = upload("B");
  await service.pump();
  const a = upload("A");
  for (const item of [a,b,c]) service.requestSteer(LEGACY_USER_ID, item.id, "steer", target.id);
  await service.pump();
  assert.equal(f.db.getPendingPrompt(a.id)?.voiceSubmission?.state, "failed");
  assert.equal(f.db.getPendingPrompt(b.id)?.content, "B\nready");
  assert.equal(f.db.getPendingPrompt(c.id)?.voiceSubmission?.steer_state, "requested");
  assert.deepEqual(f.db.listDispatchablePendingPrompts(), []);
  service.stop();
  const recovered = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async () => "retried" },
    () => {}, () => {}, async item => {
      received.push(item.id);
      assert.equal(item.voiceSubmission?.target_job_id, target.id);
      assert.equal(f.db.materializeSteeredPrompt(item.id, crypto.randomUUID())!.id, item.id);
    });
  await recovered.pump();
  assert.deepEqual(received, []);
  f.db.updateJob(target.id, "running");
  assert.ok(recovered.retry(LEGACY_USER_ID, a.id));
  await Promise.all([recovered.pump(), recovered.pump()]);
  assert.deepEqual(received, [a.id,b.id,c.id]);
  assert.deepEqual(f.db.listMessages(f.input.conversation.id).map(m => [m.id,m.voice_delivery]),
    received.map(id => [id,"steer"]));
});

test("ordinary steer survives a queued target and an unready executor, holds FIFO and records one receipt", async t => {
  const f = fixture(t);
  const { conversation, selection } = f.input;
  const job = f.db.createJob(crypto.randomUUID(), conversation.id, null, selection);
  const prompts = ["second", "first"].map(content => f.db.createPendingPrompt(crypto.randomUUID(), conversation.id, content, selection));
  const [second, first] = prompts;
  const initial = new VoiceSubmissionService(f.config, f.db, { audioRoot: f.audioRoot, transcribe: async () => "unused" }, () => {}, () => {});
  for (const item of [first, first, second]) initial.requestSteer(LEGACY_USER_ID, item.id, "steer", job.id);
  await initial.pump();
  assert.equal(f.db.getPendingPrompt(first.id)?.target_job_id, job.id);
  assert.equal(f.db.getPendingPrompt(first.id)?.steer_state, "requested");
  initial.stop();

  const received: string[] = [];
  let attempts = 0;
  const db = new AppDatabase(f.config.dataRoot, undefined, false);
  const recovered = new VoiceSubmissionService(f.config, db, { audioRoot: f.audioRoot, transcribe: async () => "unused" },
    () => {}, () => {}, async item => {
      assert.equal(item.target_job_id, job.id);
      assert.equal(db.restorePendingPrompt(item.id), undefined);
      assert.equal(db.materializePendingPrompt(item.id, crypto.randomUUID(), crypto.randomUUID()), undefined);
      if (attempts++ === 0) throw new Error("执行端尚未就绪，等待引导");
      received.push(item.content);
      assert.equal(db.materializeSteeredPrompt(item.id, crypto.randomUUID(), { jobId: job.id, turnId: "test-turn" })?.id, item.id);
    });
  try {
    db.updateJob(job.id, "running");
    await recovered.pump();
    assert.equal(attempts, 1);
    assert.deepEqual(received, []);
    assert.equal(db.listPendingPrompts(conversation.id).length, 2);
    assert.equal(db.listPendingPrompts(conversation.id, "editing").length, 0);
    const limit = Date.now() + 5000;
    while (received.length < 2 && Date.now() < limit) await new Promise(resolve => setTimeout(resolve, 30));
    await Promise.all([recovered.pump(), recovered.pump()]);
    assert.deepEqual(received, ["first", "second"]);
    assert.deepEqual(db.listMessages(conversation.id).map(m => [m.id,m.voice_delivery]), [[first.id,"steer"],[second.id,"steer"]]);
    assert.equal(db.listActiveJobsForConversation(conversation.id).length, 1);
  } finally { recovered.stop(); await recovered.wait(); db.close(); }
});

for (const firstReady of [true,false]) test(`idle direct voice receives both guides in order across concurrent pumps and restart, firstReady=${firstReady}`,async t=>{
  const f=fixture(t), cid=f.input.conversation.id, id=()=>crypto.randomUUID();
  const deliver=async (item:{id:string})=>f.db.materializePendingPrompt(item.id,id(),id());
  const service=new VoiceSubmissionService(f.config,f.db,{audioRoot:f.audioRoot,transcribe:async (_file,context)=>{
    if(!firstReady && context?.draftText?.startsWith("A")) throw Error("retry A");
    return "recognized";
  }},()=>{},()=>{},deliver);
  const fileId=id();
  f.db.saveComposerDraft(cid,"A",f.input.quote);
  f.db.addFile({id:fileId,conversation_id:cid,message_id:null,composer_draft_id:cid,original_name:"fixture.txt",
    relative_path:"uploads/fixture.txt",mime_type:"text/plain",size:3,kind:"upload",created_at:new Date().toISOString()});
  const a=service.accept({...f.input,content:"A"})!;
  if(firstReady) await service.pump();
  const guide=(content:string)=>{
    const item=service.accept({...f.input,recordingId:id(),content})!;
    return service.requestSteer(LEGACY_USER_ID,item.id,"steer",null,{id:a.id,slotAt:a.voiceSubmission!.slot_at!});
  };
  const b=guide("B"), c=guide("C");
  await Promise.all([service.pump(),service.pump()]);
  service.stop();
  assert.deepEqual(f.db.listActiveJobsForConversation(cid),[]);
  const db=new AppDatabase(f.config.dataRoot,undefined,false);
  t.after(()=>db.close());
  const received:string[]=[];
  const resumed=new VoiceSubmissionService(f.config,db,{audioRoot:f.audioRoot,transcribe:async ()=>"retried"},()=>{},()=>{},
    async item=>{
      received.push(item.id);
      const target=item.voiceSubmission!.target_job_id!;
      assert.equal(db.getJob(target)?.message_id,a.id);
      assert.ok(db.materializeSteeredPrompt(item.id,id(),{jobId:target,turnId:id()}));
    });
  if(!firstReady) {
    db.reorderPendingPrompts(cid,[c.id,b.id,a.id]);
    assert.ok(resumed.retry(LEGACY_USER_ID,a.id));
  }
  assert.equal(db.voiceDeliveryStates(cid)[a.id],undefined);
  await resumed.pump();
  assert.equal(db.listDispatchablePendingPrompts()[0]?.id,a.id);
  assert.ok(db.materializePendingPrompt(a.id,id(),id()));
  assert.equal(f.db.materializePendingPrompt(a.id,id(),id()),undefined);
  assert.equal(db.getFile(fileId)?.message_id,a.id);
  assert.equal(db.voiceDeliveryStates(cid)[a.id],"queued");
  await Promise.all([resumed.pump(),resumed.pump()]);
  assert.equal(resumed.accept({...f.input,content:"A"}),null);
  assert.deepEqual(db.listActiveJobsForConversation(cid).map(j=>j.message_id),[a.id]);
  const [job]=db.listRunnableQueuedJobs();
  assert.equal(job.agent_model,f.input.selection.model);
  db.updateJob(job.id,"running");
  assert.equal(db.voiceDeliveryStates(cid)[a.id],"dispatching");
  db.sqlite.prepare("INSERT INTO remote_controlled_turns VALUES(?,?,?,?,?,?)").run("remote:test","thread",id(),job.id,"accepted",new Date().toISOString());
  assert.equal(f.db.voiceDeliveryStates(cid)[a.id],"running");
  const deadline=Date.now()+3000;
  while(received.length<2 && Date.now()<deadline) await new Promise(r=>setTimeout(r,25));
  await resumed.wait();
  assert.deepEqual(received,[b.id,c.id]);
  for(const item of [a,b,c]){
    assert.equal(db.getMessage(item.id)?.created_at,item.voiceSubmission?.slot_at);
    assert.equal(db.getMessage(item.id)?.quote_excerpt,"quote");
    assert.equal(db.sqlite.prepare("SELECT count(*) n FROM voice_transcriptions WHERE message_id=?").get(item.id)?.n,1);
  }
  db.finishJob(job.id,cid,"completed");db.workflows.settled(job.id);
  assert.equal(db.voiceDeliveryStates(cid)[a.id],"completed");
  assert.equal(db.listPendingPrompts(cid).length,0);
  resumed.stop();
});
