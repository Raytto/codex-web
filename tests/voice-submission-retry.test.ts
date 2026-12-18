import assert from "node:assert/strict";
import { randomUUID as uuid } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AppDatabase, LEGACY_USER_ID as user } from "../server/db.js";
import { loadConfig } from "../server/config.js";
import { persistVoiceRecording, sha256File } from "../server/voice-recording.js";
import { VoiceSubmissionService } from "../server/voice-submissions.js";
import { contentRejection, VoiceRetrySchedule, type VoiceRetryProgress } from "../server/transcription-retry.js";
import { readVoiceRetry } from "../server/voice-submission-state.js";

const selection = { model: "fixture", reasoningEffort: "low" };
function progress(attempt: number, phase: VoiceRetryProgress["phase"] = "waiting"): VoiceRetryProgress {
  return { attempt, phase, maxAttempts: 5, retryAt: Date.now() };
}
function deferred<T>() {
  let resolve!: (t: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
}

function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pp-voice-retry-"));
  const config = loadConfig({ dataRoot: root, tenantRoot: path.join(root, "tenants"), queueAutoStart: false, transcriptionProvider: "openai" });
  const db = new AppDatabase(root, undefined, false);
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const conversation = db.createConversation(uuid(), "fixture");
  const filePath = path.join(root, "voice.webm");
  fs.writeFileSync(filePath, "recording");
  const input = { conversation, filePath, content: "original", quote: "quote", selection, recordingId: uuid(),
    maximumBytes: 1024 * 1024, voiceIds: [] as string[], mimeType: "audio/webm" };
  const claim = { userId: user, clientRecordingId: input.recordingId, provider: "openai" as const, purpose: "composer" as const,
    conversationId: conversation.id, projectId: conversation.project_id, audioBytes: fs.statSync(filePath).size, audioSha256: sha256File(filePath) };
  const changes: string[] = [];
  const service = (transcribe: ConstructorParameters<typeof VoiceSubmissionService>[2]["transcribe"],
    deliver?: ConstructorParameters<typeof VoiceSubmissionService>[5],
    inFlight?: ConstructorParameters<typeof VoiceSubmissionService>[6], database = db,
    cancelDraft?: ConstructorParameters<typeof VoiceSubmissionService>[7]) =>
    new VoiceSubmissionService(config, database, { audioRoot: root, transcribe }, id => changes.push(id), () => {}, deliver, inFlight, cancelDraft);
  return { db, input, claim, root, changes, service };
}

test("handoff mirrors the in-flight countdown and failure, manual switching sends only audio and retains the steer once", async t => {
  const { db, claim, input, changes, service } = fixture(t);
  const direct = deferred<void>();
  const calls: string[] = [], deliveries: string[] = [];
  const claimed = db.claimVoiceTranscriptionReceipt(claim);
  const v = service(async (name, context, opts) => {
    calls.push(opts!.provider!);
    assert.equal(opts!.isolatedSwitch, true);
    assert.equal(opts!.retryFrom, undefined);
    assert.deepEqual(context, { purpose: "composer" });
    assert.equal(fs.readFileSync(path.join(path.dirname(input.filePath), name), "utf8"), "recording");
    return "recognized";
  }, async p => {
    assert.equal(p.content, "original\nrecognized");
    assert.equal(p.quote_excerpt, "quote");
    assert.equal(p.files[0]?.original_name, "private.txt");
    assert.equal(p.voiceSubmission?.steer_action, "steer");
    assert.equal(p.voiceSubmission?.target_job_id, "target");
    deliveries.push(p.id);
  }, () => direct.promise);
  db.saveComposerDraft(input.conversation.id, input.content, input.quote);
  db.addFile({ id: uuid(), conversation_id: input.conversation.id, message_id: null, composer_draft_id: input.conversation.id,
    kind: "upload", original_name: "private.txt", relative_path: "uploads/private.txt", mime_type: "text/plain", size: 123, created_at: new Date().toISOString() });
  const before = progress(3);
  v.draftRetry(user, input.recordingId, "openai", before, false, claimed.attempts);
  db.setTranscriptionProvider(user, "dashscope");
  assert.throws(() => v.accept({ ...input, provider: "dashscope" }));
  const pending = v.accept(input)!;
  const voice = () => db.getPendingPrompt(pending.id)!.voiceSubmission!;
  assert.deepEqual(voice().retry, before);
  assert.equal(voice().provider, "openai");
  assert.equal(voice().retryVersion, 0);
  v.requestSteer(user, pending.id, "steer", "target");
  const running = v.pump();
  const size = changes.length;
  const next = progress(3, "retrying");
  v.draftRetry(user, input.recordingId, "openai", next, false, 0);
  v.draftRetry(user, input.recordingId, "openai", before, false, 0);
  v.draftRetry(user, input.recordingId, "openai", progress(2), false, 0);
  v.draftRetry(uuid(), input.recordingId, "openai", progress(4), false, 0);
  v.draftRetry(user, input.recordingId, "dashscope", progress(5), false, 0);
  assert.deepEqual(voice().retry, next);
  assert.equal(changes.length, size + 1);
  db.updateVoiceTranscriptionReceipt({ ...claim, state: "failed", error: "exhausted", expectedAttempt: 0 });
  direct.reject(new Error("exhausted"));
  await running;
  assert.equal(voice().state, "failed");
  assert.equal(voice().retry, null);
  assert.deepEqual(calls, []);
  assert.deepEqual(deliveries, []);
  const id = voice().id;
  assert.equal(v.retry(uuid(), pending.id, "dashscope", id, 0), false);
  assert.equal(v.retry(user, pending.id, "dashscope", uuid(), 0), false);
  db.setTranscriptionProvider(user, "openai");
  assert.ok(v.retry(user, pending.id, "dashscope", id, 0));
  assert.equal(v.retry(user, pending.id, "dashscope", id, 0), false);
  await Promise.all([v.pump(), v.pump()]);
  assert.deepEqual(calls, ["dashscope"]);
  assert.deepEqual(deliveries, [pending.id]);
  assert.equal(voice().state, "completed");
  assert.equal(voice().retry, null);
  assert.equal(voice().id, id);
  assert.equal(db.getVoiceTranscriptionByClientRecordingId(user, input.recordingId)?.provider, "dashscope");
  assert.equal(db.getTranscriptionProvider(user, "dashscope"), "openai");
});

test("restart continues the saved attempt and stale callbacks cannot rewind it or deliver twice", async t => {
  const { db, root, input, service } = fixture(t);
  let late!: (progress: VoiceRetryProgress) => void;
  const original = deferred<string>();
  const first = service(async (_, __, opts) => {
    late = opts!.onRetry!;
    late(progress(4, "retrying"));
    return original.promise;
  });
  const item = first.accept(input)!;
  const active = first.pump();
  const saved = db.getPendingPrompt(item.id)!.voiceSubmission!.retry!;
  assert.equal(saved.phase, "retrying");
  assert.equal(saved.attempt, 4);
  db.setTranscriptionProvider(user, "dashscope");
  const reopened = new AppDatabase(root, undefined, false);
  t.after(() => reopened.close());
  const calls: number[] = [];
  const second = service(async (_, __, opts) => {
    assert.deepEqual(opts!.retryFrom, saved);
    assert.equal(opts!.provider, "openai");
    const schedule = new VoiceRetrySchedule([0, 0, 0, 0, 0], Date.now() + 20000, opts!);
    calls.push(await schedule.start());
    assert.equal(await schedule.next(5), false);
    return "resumed";
  }, undefined, undefined, reopened);
  const restarted = second.pump();
  late(progress(5, "waiting"));
  original.resolve("stale");
  await Promise.all([active, restarted]);
  assert.deepEqual(calls, [5]);
  assert.equal(reopened.getPendingPrompt(item.id)!.content, "original\nresumed");
  assert.equal(reopened.getPendingPrompt(item.id)!.voiceSubmission!.retry, null);
  assert.equal(reopened.sqlite.prepare("SELECT COUNT(*) n FROM voice_transcriptions").get()!.n, 1);
  first.stop(); second.stop();
});

test("three active workers preserve a late draft failure without another provider round and discard cancelled callbacks", async t => {
  const { db, input, claim, service } = fixture(t);
  const pending = new Map<string, ReturnType<typeof deferred<string>>>();
  let count = 0, peak = 0;
  const callbacks = new Map<string, (p: VoiceRetryProgress) => void>();
  const v = service(async (_, ctx, opts) => {
    const key = ctx!.draftText!.split("\n")[0];
    const waiter = deferred<string>();
    peak = Math.max(peak, ++count);
    pending.set(key, waiter);
    callbacks.set(key, opts!.onRetry!);
    opts!.onRetry!(progress(2));
    try { return await waiter.promise; } finally { count--; }
  });
  const group = ["a", "b", "c"].map(content => v.accept({ ...input, recordingId: uuid(), content })!);
  const work = v.pump();
  assert.equal(count, 3);
  db.claimVoiceTranscriptionReceipt(claim);
  const last = v.accept(input)!;
  v.draftRetry(user, input.recordingId, "openai", progress(5, "retrying"), false);
  db.updateVoiceTranscriptionReceipt({ ...claim, state: "failed", error: "already tried five times" });
  const other = v.pump();
  v.cancel(group[1].id);
  callbacks.get("b")!(progress(3));
  pending.get("b")!.resolve("must not commit");
  pending.get("c")!.resolve("third");
  pending.get("a")!.resolve("first");
  await Promise.all([work, other]);
  assert.equal(peak, 3);
  assert.equal(pending.size, 3);
  assert.equal(db.getPendingPrompt(group[1].id)?.voiceSubmission?.state, "cancelled");
  assert.equal(db.getPendingPrompt(group[1].id)?.voiceSubmission?.retry, null);
  assert.equal(db.getPendingPrompt(group[0].id)?.content, "a\nfirst");
  assert.equal(db.getPendingPrompt(group[2].id)?.content, "c\nthird");
  assert.equal(db.getPendingPrompt(last.id)?.voiceSubmission?.state, "failed");
  assert.equal(db.getPendingPrompt(last.id)?.voiceSubmission?.retry, null);
  assert.match(db.getPendingPrompt(last.id)!.voiceSubmission!.error!, /five times/);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM voice_transcriptions").get()!.n, 2);
});

test("a switched edit is bound to the failed receipt, clip cursor and original conversation", async t => {
  const { db, input, claim, service } = fixture(t);
  const cid = input.conversation.id;
  const other = db.createConversation(uuid(), "other");
  const pid = uuid();
  db.createPendingPrompt(pid, cid, "old", selection);
  const edit = { ...input, pendingId: pid, expectedUpdatedAt: db.beginEditingPendingPrompt(pid)!.updated_at,
    content: "甲乙", insertAt: 1, files: [], removeFileIds: [], fileHashes: [], provider: "dashscope" as const };
  let count = 0;
  const v = service(async (_, ctx, opts) => {
    assert.deepEqual(ctx, { purpose: "composer" });
    assert.equal(opts!.isolatedSwitch, true);
    assert.equal(opts!.provider, "dashscope");
    opts!.onRetry!(progress(1, "retrying"));
    if (++count < 3) throw Error("temporary");
    return "中";
  });
  assert.throws(() => v.acceptEdit(edit));
  db.claimVoiceTranscriptionReceipt(claim);
  assert.throws(() => v.accept({ ...input, conversation: other }));
  assert.throws(() => db.claimVoiceTranscriptionReceipt({ ...claim, conversationId: other.id }));
  assert.throws(() => db.claimVoiceTranscriptionReceipt({ ...claim, purpose: "search" }));
  db.updateVoiceTranscriptionReceipt({ ...claim, state: "failed" });
  const accepted = v.acceptEdit(edit).pendingPrompt!;
  assert.equal(accepted.voiceSubmission?.provider, "dashscope");
  assert.equal(v.acceptEdit(edit).replay, true);
  await v.pump();
  const sid = accepted.voiceSubmission!.id;
  assert.equal(v.retry(user, pid, undefined, sid, 0), true);
  await v.pump();
  assert.equal(v.retry(user, pid, undefined, sid, 0), false);
  assert.equal(v.retry(user, pid, undefined, sid, 1), true);
  await v.pump();
  assert.equal(count, 3);
  assert.equal(db.getPendingPrompt(pid)!.content, "甲中乙");
  assert.equal(db.getPendingPrompt(pid)!.voiceSubmission!.id, sid);
  assert.equal(db.getNextDispatchablePendingPrompt()!.id, pid);
  assert.equal(db.getTranscriptionProvider(user, "openai"), "openai");
});

test("content refusal prevents provider changes and does not block explicit retries at the original provider", async t => {
  const { db, input, claim, service } = fixture(t);
  let calls = 0;
  const v = service(async (_, __, opts) => {
    calls++;
    assert.equal(opts?.provider, "openai");
    throw contentRejection();
  });
  db.claimVoiceTranscriptionReceipt(claim);
  db.updateVoiceTranscriptionReceipt({ ...claim, state: "failed", canSwitch: false });
  assert.throws(() => db.claimVoiceTranscriptionReceipt({ ...claim, provider: "dashscope", isolatedSwitch: true }));
  assert.throws(() => v.accept({ ...input, provider: "dashscope" }));
  const item = v.accept(input)!;
  await v.pump();
  assert.equal(calls, 0);
  assert.equal(v.retry(user, item.id, "dashscope"), false);
  assert.equal(v.retry(user, item.id), true);
  await v.pump();
  assert.equal(calls, 1);
  assert.equal(db.getPendingPrompt(item.id)!.voiceSubmission!.canSwitch, 0);
  assert.equal(v.retry(user, item.id, "dashscope"), false);
  const second = v.accept({ ...input, recordingId: uuid() })!;
  await v.pump();
  assert.equal(db.getPendingPrompt(second.id)!.voiceSubmission!.canSwitch, 0);
  assert.equal(v.retry(user, second.id, "dashscope"), false);
});

test("an interrupted direct receipt keeps its countdown, identity and isolation through handoff", async t => {
  const { db, input, claim, service } = fixture(t);
  const saved = progress(4);
  const calls: number[] = [];
  const v = service(async (_, ctx, opts) => {
    assert.equal(opts?.provider, "dashscope");
    assert.deepEqual(ctx, { purpose: "composer" });
    assert.equal(opts?.isolatedSwitch, true);
    assert.deepEqual(opts?.retryFrom, saved);
    calls.push(await new VoiceRetrySchedule([0, 0, 0, 0, 0], Date.now() + 20000, opts!).start());
    return "done";
  });
  db.claimVoiceTranscriptionReceipt(claim);
  db.updateVoiceTranscriptionReceipt({ ...claim, state: "failed" });
  const next = { ...claim, provider: "dashscope" as const, isolatedSwitch: true };
  const switched = db.claimVoiceTranscriptionReceipt(next);
  v.draftRetry(user, input.recordingId, "dashscope", saved, true, switched.attempts);
  const pending = v.accept({ ...input, provider: "dashscope" })!;
  assert.equal(db.recoverVoiceTranscriptionReceipts(), 1);
  const recovered = db.getVoiceTranscriptionReceipt(user, input.recordingId)!;
  assert.equal(recovered.interrupted, 1);
  assert.equal(recovered.provider, "dashscope");
  assert.equal(recovered.isolated_switch, 1);
  assert.deepEqual(readVoiceRetry(recovered.retry_json), saved);
  assert.equal(db.pruneVoiceTranscriptionReceipts("2100-01-01"), 0);
  await v.pump();
  assert.deepEqual(calls, [4]);
  assert.equal(db.getPendingPrompt(pending.id)?.content, "original\ndone");
  assert.equal(db.getPendingPrompt(pending.id)?.voiceSubmission?.retry, null);
  const completed = db.getVoiceTranscriptionReceipt(user, input.recordingId)!;
  assert.equal(completed.state, "succeeded");
  assert.equal(completed.transcription_id, pending.voiceSubmission!.id);
  assert.equal(completed.retry_json, null);
  assert.equal(completed.interrupted, 0);
  assert.equal(completed.isolated_switch, 1);
  assert.equal(completed.provider, "dashscope");
  assert.equal(db.pruneVoiceTranscriptionReceipts("2100-01-01"), 1);
});

test("deleting a handed-off recording cancels only that direct attempt and ignores late completions", async t => {
  const { db, input, claim, service } = fixture(t);
  const direct = deferred<void>();
  const cancelled: string[][] = [];
  let calls = 0;
  const v = service(async () => { calls++; return "unexpected"; }, undefined, () => direct.promise, db, (owner, id) => {
    cancelled.push([owner, id]);
    direct.reject(Error("cancelled"));
  });
  const first = db.claimVoiceTranscriptionReceipt(claim);
  const pending = v.accept(input)!;
  const waiting = v.pump();
  v.draftRetry(user, input.recordingId, "openai", progress(2), false, first.attempts);
  v.cancel(pending.id);
  v.cancel(pending.id);
  db.updateVoiceTranscriptionReceipt({ ...claim, expectedAttempt: first.attempts, state: "succeeded", transcriptionId: uuid() });
  v.draftRetry(user, input.recordingId, "openai", progress(4), false, first.attempts);
  await waiting;
  assert.equal(calls, 0);
  assert.deepEqual(cancelled, [[user, input.recordingId]]);
  const receipt = db.getVoiceTranscriptionReceipt(user, input.recordingId)!;
  assert.equal(receipt.state, "failed");
  assert.equal(receipt.transcription_id, null);
  assert.equal(receipt.retry_json, null);
  assert.equal(db.getPendingPrompt(pending.id)?.voiceSubmission?.state, "cancelled");
  assert.equal(db.getPendingPrompt(pending.id)?.voiceSubmission?.retry, null);
  assert.equal(db.getVoiceTranscriptionByClientRecordingId(user, input.recordingId), undefined);
  db.deletePendingPrompt(pending.id);

  for (const changed of ["attempts=attempts+1", "audio_sha256='different'", "audio_bytes=audio_bytes+1",
      "conversation_id='elsewhere'", "project_id='elsewhere'", "purpose='search'"]) {
    const id = uuid();
    db.claimVoiceTranscriptionReceipt({ ...claim, clientRecordingId: id });
    const pending = v.accept({ ...input, recordingId: id })!;
    db.sqlite.prepare(`UPDATE voice_transcription_receipts SET ${changed} WHERE user_id=? AND client_recording_id=?`).run(user, id);
    v.cancel(pending.id);
    assert.equal(db.getVoiceTranscriptionReceipt(user, id)?.state, "processing", changed);
    assert.equal(cancelled.length, 1, changed);
    db.deletePendingPrompt(pending.id);
  }
});

test("direct request identity deduplicates lost failure responses, preserves restart progress and allows legacy retries", t => {
  const { db, input, claim, service } = fixture(t);
  const first = { ...claim, requestId: uuid() };
  assert.equal(db.claimVoiceTranscriptionReceipt(first).request_id, first.requestId);
  db.updateVoiceTranscriptionReceipt({ ...claim, state: "failed", error: "timeout", expectedAttempt: 0 });
  const failed = db.getVoiceTranscriptionReceipt(user, input.recordingId)!;
  assert.deepEqual(db.claimVoiceTranscriptionReceipt(first), failed);
  assert.throws(() => db.claimVoiceTranscriptionReceipt({ ...first, audioSha256: "different" }));
  assert.throws(() => db.claimVoiceTranscriptionReceipt({ ...first, conversationId: uuid() }));
  const next = { ...claim, requestId: uuid(), provider: "dashscope" as const, isolatedSwitch: true };
  const retry = db.claimVoiceTranscriptionReceipt(next);
  assert.equal(retry.request_id, next.requestId);
  assert.equal(retry.attempts, 1);
  const v = service(async () => "unused");
  const saved = progress(4);
  v.draftRetry(user, input.recordingId, "dashscope", saved, true, 1);
  assert.equal(db.recoverVoiceTranscriptionReceipts(), 1);
  const resumed = db.claimVoiceTranscriptionReceipt({ ...next, isolatedSwitch: undefined });
  assert.equal(resumed.state, "processing");
  assert.equal(resumed.attempts, 2);
  assert.equal(resumed.isolated_switch, 1);
  assert.deepEqual(readVoiceRetry(resumed.retry_json), saved);
  db.updateVoiceTranscriptionReceipt({ ...claim, state: "failed", expectedAttempt: 1 });
  assert.equal(db.getVoiceTranscriptionReceipt(user, input.recordingId)?.state, "processing");
  db.updateVoiceTranscriptionReceipt({ ...claim, state: "failed", expectedAttempt: 2 });
  assert.equal(db.claimVoiceTranscriptionReceipt(next).state, "failed");
  assert.equal(db.claimVoiceTranscriptionReceipt(next).attempts, 2);
  const legacy = db.claimVoiceTranscriptionReceipt({ ...next, requestId: undefined });
  assert.equal(legacy.state, "processing");
  assert.equal(legacy.attempts, 3);
  assert.equal(legacy.request_id, null);
  assert.equal(legacy.retry_json, null);
});

test("in-flight success reuses the original transcript exactly once and never starts a second recognition", async t => {
  const { db, input, claim, service, root } = fixture(t);
  const direct = deferred<void>();
  let calls = 0;
  const v = service(async () => { calls++; return "unexpected"; }, undefined, () => direct.promise);
  db.claimVoiceTranscriptionReceipt(claim);
  const pending = v.accept(input)!;
  const waiting = v.pump();
  const id = uuid();
  const audio = persistVoiceRecording({ dataRoot: root, sourcePath: input.filePath, userId: user, transcriptionId: id, mimeType: input.mimeType });
  db.createVoiceTranscription({ id, userId: user, clientRecordingId: input.recordingId, conversationId: input.conversation.id,
    rawText: "once", model: "fixture", promptVersion: "fixture", selectedTermIds: [], provider: "openai", audio });
  db.updateVoiceTranscriptionReceipt({ ...claim, state: "succeeded", expectedAttempt: 0, transcriptionId: id });
  direct.resolve();
  await waiting;
  assert.equal(v.accept(input)?.id, pending.id);
  await v.pump();
  assert.equal(calls, 0);
  assert.equal(db.getPendingPrompt(pending.id)?.content, "original\nonce");
  assert.equal(db.getVoiceTranscriptionByClientRecordingId(user, input.recordingId)?.id, id);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM voice_transcriptions").get()!.n, 1);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM pending_prompts").get()!.n, 1);
  assert.equal(fs.existsSync(path.join(root, audio.relativePath)), false);
});
