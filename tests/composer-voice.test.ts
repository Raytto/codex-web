import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../server/app.js";
import { AppDatabase, LEGACY_USER_ID, type VoiceTranscriptionRow } from "../server/db.js";
import { TranscriptionService } from "../server/transcription.js";

test("recognized draft survives a fresh browser and sends its original transcription without browser IDs", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "composer-voice-"));
  t.mock.method(TranscriptionService.prototype, "transcribe", async () => "safe spoken fixture");
  const instance = createApp({ projectRoot: process.cwd(), dataRoot: path.join(root, "data"), tenantRoot: path.join(root, "tenants"),
    username: "tester", passwordHash: bcrypt.hashSync("draft-voice-test", 4), sessionSecret: "draft-voice-test-session-secret-at-least32characters", queueAutoStart: false });
  t.after(async () => { instance.beginShutdown(); await instance.waitForBackgroundTasks(); instance.db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const first = request.agent(instance.app);
  const login = await first.post("/api/auth/login").send({ username: "tester", password: "draft-voice-test" }).expect(200);
  const csrf = login.body.csrfToken;
  const conversation = instance.db.createConversation(crypto.randomUUID(), "draft voice fixture");
  const transcript = await first.post("/api/transcriptions").set("X-CSRF-Token", csrf)
    .field("conversationId", conversation.id).field("clientRecordingId", crypto.randomUUID())
    .attach("audio", Buffer.from("isolated adapter fixture"), { filename: "recording.webm", contentType: "audio/webm" }).expect(200);
  const voiceId = transcript.body.transcriptionId as string;
  const save = (id: string, ids: string[]) => first.put(`/api/conversations/${id}/draft`).set("X-CSRF-Token", csrf)
    .send({ content: transcript.body.text, voiceTranscriptionIds: ids });
  await save(conversation.id, [voiceId]).expect(200);
  const other = instance.db.createConversation(crypto.randomUUID(), "other draft");
  await save(other.id, [voiceId]).expect(400);
  const foreignId = crypto.randomUUID();
  instance.db.createVoiceTranscription({ id: foreignId, userId: LEGACY_USER_ID, conversationId: other.id,
    rawText: "foreign fixture", model: "fixture", promptVersion: "fixture", selectedTermIds: [] });
  await save(conversation.id, [foreignId]).expect(400);
  // Also reject a record belonging to another account, even if the draft text
  // and request contain a valid UUID. No other account's text is returned.
  const otherUser = crypto.randomUUID(), now = new Date().toISOString();
  instance.db.sqlite.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)")
    .run(otherUser, "other-draft-fixture", "Other", "unused", now, now);
  const privateId = crypto.randomUUID();
  instance.db.createVoiceTranscription({ id: privateId, userId: otherUser, rawText: "private fixture", model: "fixture", promptVersion: "fixture", selectedTermIds: [] });
  await save(conversation.id, [privateId]).expect(400);
  const second = request.agent(instance.app);
  const secondLogin = await second.post("/api/auth/login").send({ username: "tester", password: "draft-voice-test" }).expect(200);
  const detail = await second.get(`/api/conversations/${conversation.id}`).expect(200);
  assert.equal(detail.body.composerDraft.content, "safe spoken fixture");
  // Ordinary autosave does not carry the old browser's in-memory voice IDs.
  await second.put(`/api/conversations/${conversation.id}/draft`).set("X-CSRF-Token", secondLogin.body.csrfToken)
    .send({ content: "edited safe spoken fixture" }).expect(200);
  const sent = await second.post(`/api/conversations/${conversation.id}/messages`).set("X-CSRF-Token", secondLogin.body.csrfToken)
    .field("message", "edited safe spoken fixture").field("useComposerDraft", "true").expect(202);
  assert.equal((instance.db.sqlite.prepare("SELECT * FROM voice_transcriptions WHERE id=?").get(voiceId) as VoiceTranscriptionRow | undefined)?.message_id, sent.body.message.id);
  assert.equal(instance.db.getComposerDraft(conversation.id), undefined);
  await save(conversation.id, [voiceId]).expect(400);
  assert.equal((instance.db.sqlite.prepare("SELECT * FROM voice_transcriptions WHERE id=?").get(voiceId) as VoiceTranscriptionRow | undefined)?.raw_text, "safe spoken fixture");

  // A second recognized draft while the first job is queued must carry its
  // link into the pending prompt, with no client ID required on Send either.
  const nextId = crypto.randomUUID();
  instance.db.createVoiceTranscription({ id: nextId, userId: LEGACY_USER_ID, conversationId: conversation.id,
    rawText: "next speech", model: "fixture", promptVersion: "fixture", selectedTermIds: [] });
  await save(conversation.id, [nextId]).expect(200);
  const queued = await second.post(`/api/conversations/${conversation.id}/messages`).set("X-CSRF-Token", secondLogin.body.csrfToken)
    .field("message", "next speech").field("useComposerDraft", "true").expect(202);
  assert.equal((instance.db.sqlite.prepare("SELECT * FROM voice_transcriptions WHERE id=?").get(nextId) as VoiceTranscriptionRow | undefined)?.pending_prompt_id, queued.body.pendingPrompt.id);
});

test("draft voice links survive database reopening and clear without deleting original history", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "draft-voice-restart-"));
  let db = new AppDatabase(root, undefined, false);
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const conversation = db.createConversation(crypto.randomUUID(), "voice restart fixture"), id = crypto.randomUUID();
  db.createVoiceTranscription({ id, userId: LEGACY_USER_ID, conversationId: conversation.id,
    rawText: "safe text", model: "fixture", promptVersion: "fixture", selectedTermIds: [] });
  db.saveComposerDraft(conversation.id, "safe text", null, [id]);
  db.close(); db = new AppDatabase(root, undefined, false);
  assert.deepEqual(db.getComposerDraftVoiceTranscriptionIds(conversation.id), [id]);
  db.saveComposerDraft(conversation.id, "", "retained quote");
  assert.deepEqual(db.getComposerDraftVoiceTranscriptionIds(conversation.id), []);
  assert.ok((db.sqlite.prepare("SELECT * FROM voice_transcriptions WHERE id=?").get(id) as VoiceTranscriptionRow | undefined));
  db.saveComposerDraft(conversation.id, "safe text", null, [id]);
  db.deleteComposerDraft(conversation.id);
  assert.deepEqual(db.getComposerDraftVoiceTranscriptionIds(conversation.id), []);
  assert.ok((db.sqlite.prepare("SELECT * FROM voice_transcriptions WHERE id=?").get(id) as VoiceTranscriptionRow | undefined));
});

for (const timing of ['recognizing', 'recognized', 'queue-first', 'failed'] as const) {
  test(`draft recognition can hand off to the durable queue: ${timing}`, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-handoff-'));
    let release!: () => void, started!: () => void, calls = 0;
    const gate = new Promise<void>(r => { release = r; });
    const began = new Promise<void>(r => { started = r; });
    t.mock.method(TranscriptionService.prototype, 'transcribe', async () => {
      calls++; started(); await gate;
      if (timing === 'failed' && calls === 1) throw new Error('controlled ASR failure');
      return 'spoken handoff fixture';
    });
    const instance = createApp({ projectRoot: process.cwd(), dataRoot: path.join(root, 'data'), tenantRoot: path.join(root, 'tenants'),
      username: 'pp', passwordHash: bcrypt.hashSync('handoff-test', 4), sessionSecret: 'handoff-test-secret-at-least-32-characters', queueAutoStart: false });
    t.after(async () => { release(); instance.beginShutdown(); await instance.waitForBackgroundTasks(); instance.db.close(); fs.rmSync(root, { recursive: true, force: true }); });
    const agent = request.agent(instance.app);
    const login = await agent.post('/api/auth/login').send({ username: 'pp', password: 'handoff-test' }).expect(200);
    const csrf = login.body.csrfToken, id = instance.db.createConversation(crypto.randomUUID(), 'handoff fixture').id;
    const recordingId = crypto.randomUUID(), audio = Buffer.from('handoff audio fixture');
    const transcribe = () => agent.post('/api/transcriptions').set('X-CSRF-Token', csrf)
      .field('conversationId', id).field('clientRecordingId', recordingId)
      .attach('audio', audio, { filename: 'fixture.webm', contentType: 'audio/webm' }).then(r => r);
    const send = (bytes = audio) => agent.post(`/api/conversations/${id}/voice-messages`).set('X-CSRF-Token', csrf)
      .field('clientRecordingId', recordingId).field('message', 'typed context')
      .attach('audio', bytes, { filename: 'fixture.webm', contentType: 'audio/webm' });
    let draft: ReturnType<typeof transcribe> | undefined;
    if (timing !== 'queue-first') { draft = transcribe(); await began; }
    if (timing === 'recognized') { release(); assert.equal((await draft!).status, 200); }
    const accepted = await send().expect(202);
    const pendingId = accepted.body.pendingPrompt.id;
    if (timing === 'queue-first') { await began; draft = transcribe(); }
    assert.equal((await send().expect(202)).body.pendingPrompt.id, pendingId);
    await send(Buffer.from('different audio')).expect(409);
    if (timing !== 'recognized') {
      assert.equal(instance.db.getPendingPrompt(pendingId)?.voiceSubmission?.state, 'processing');
      assert.equal(instance.db.listMessages(id).length, 0);
    }
    release(); await draft; await instance.waitForBackgroundTasks();
    if (timing === 'failed') {
      assert.equal(instance.db.getPendingPrompt(pendingId)?.voiceSubmission?.state, 'failed');
      await agent.post(`/api/conversations/${id}/pending-prompts/${pendingId}/retry-voice`).set('X-CSRF-Token', csrf).expect(202);
      await instance.waitForBackgroundTasks();
    }
    assert.equal(calls, timing === 'failed' ? 2 : 1, 'reuse in-flight/result, never duplicate recognition');
    const pending = instance.db.getPendingPrompt(pendingId)!;
    assert.equal(pending.voiceSubmission?.state, 'completed');
    assert.equal(pending.content, 'typed context\nspoken handoff fixture');
    const transcript = instance.db.getVoiceTranscriptionByClientRecordingId(LEGACY_USER_ID, recordingId)!;
    assert.equal(transcript.pending_prompt_id, pendingId);
    assert.equal((instance.db.sqlite.prepare('SELECT count(*) AS n FROM voice_transcriptions WHERE client_recording_id=?').get(recordingId) as { n: number }).n, 1);
    assert.equal(fs.readdirSync(path.join(root, 'data', 'voice-recordings'), { recursive: true }).filter(name => fs.statSync(path.join(root, 'data', 'voice-recordings', String(name))).isFile()).length, 1, 'handoff removes the redundant draft audio');
    assert.equal(instance.db.listPendingPrompts(id).length, 1);
    instance.db.materializePendingPrompt(pendingId, crypto.randomUUID(), crypto.randomUUID());
    await send().expect(202);
    assert.equal(instance.db.listMessages(id).length, 1);
    assert.equal(instance.db.listPendingPrompts(id).length, 0);
  });
}

test("a failed receipt rolls back the voice link, original draft and job, retry leaves a newer draft untouched", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "composer-voice-receipt-"));
  const app = createApp({ projectRoot: process.cwd(), dataRoot: path.join(root, "data"), tenantRoot: path.join(root, "tenants"),
    username: "fixture-user", passwordHash: bcrypt.hashSync("fixture", 4), sessionSecret: "composer-voice-test-session-secret-at-least32characters", queueAutoStart: false });
  const { db } = app;
  t.after(async () => { app.beginShutdown(); await app.waitForBackgroundTasks(); db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const client = request.agent(app.app);
  const { body } = await client.post("/api/auth/login").send({ username: "fixture-user", password: "fixture" }).expect(200);
  const conversation = db.createConversation(crypto.randomUUID(), "isolated voice retry");
  const id = crypto.randomUUID(), requestId = crypto.randomUUID();
  db.createVoiceTranscription({ id, userId: LEGACY_USER_ID, conversationId: conversation.id,
    rawText: "original", model: "fixture", promptVersion: "fixture", selectedTermIds: [] });
  db.saveComposerDraft(conversation.id, "original", null, [id]);
  const send = () => client.post(`/api/conversations/${conversation.id}/messages`).set("X-CSRF-Token", body.csrfToken)
    .field("message", "original").field("requestId", requestId).field("useComposerDraft", "true");
  const assigned = () => db.sqlite.prepare("SELECT message_id FROM voice_transcriptions WHERE id=?").get(id)?.message_id;
  const count = () => db.sqlite.prepare("SELECT count(*) AS n FROM jobs WHERE conversation_id=?").get(conversation.id)?.n;
  db.sqlite.exec("CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON conversation_input_receipts BEGIN SELECT RAISE(ABORT, 'receipt fixture'); END");
  await send().expect(500);
  assert.equal(db.sqlite.isTransaction, false);
  assert.equal(assigned(), null);
  assert.equal(count(), 0);
  assert.deepEqual(db.getComposerDraftVoiceTranscriptionIds(conversation.id), [id]);
  db.sqlite.exec("DROP TRIGGER fail_receipt");
  const sent = await send().expect(202);
  assert.equal(assigned(), sent.body.message.id);
  db.saveComposerDraft(conversation.id, "second draft", null, []);
  const replay = await send().expect(202);
  assert.equal(replay.body.replay, true);
  assert.equal(replay.body.message.id, sent.body.message.id);
  assert.equal(count(), 1);
  assert.equal(db.getComposerDraft(conversation.id)?.content, "second draft");
});
