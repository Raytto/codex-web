import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { api, ApiError, type PendingPrompt, type VoiceRetryProgress } from "../src/api";
import { ConversationVoicePanel } from "../src/conversation/ConversationVoiceInput";
import { PendingVoiceStatus, retryLabel } from "../src/conversation/VoiceRecovery";

const waiting: VoiceRetryProgress = { phase: "waiting", attempt: 1, maxAttempts: 5, retryAt: 11_000 };
const retrying: VoiceRetryProgress = { ...waiting, phase: "retrying" };
const submission = { id: "recording", retryVersion: 0, state: "failed", error: "暂时无法转录", provider: "openai",
  steer_state: null, steer_action: null, steer_error: null } as const;

test("direct, queued, edited and guided recordings distinguish waiting, retrying and delivery failures", () => {
  assert.equal(retryLabel(waiting, 1000), "正在转录（上次失败，10 秒后重试 1/5）");
  assert.match(retryLabel(waiting, 10_900), /1 秒后重试/);
  assert.match(retryLabel(waiting, 11_100), /即将重试/);
  assert.equal(retryLabel({ ...retrying, attempt: 5 }, 12_000), "正在转录（上次失败，正在重试 5/5）");
  type Voice = ComponentProps<typeof ConversationVoicePanel>["voice"];
  const voice = { state: "transcribing", retry: retrying, pendingDraft: { scope: "main-composer" } } as Voice;
  const direct = renderToStaticMarkup(createElement(ConversationVoicePanel, { voice }));
  assert.match(direct, /正在重试 1\/5/);
  assert.doesNotMatch(direct, /切换模型|重试识别语音/);
  const render = (updates: Partial<NonNullable<PendingPrompt["voiceSubmission"]>>) =>
    renderToStaticMarkup(createElement(PendingVoiceStatus, {
      prompt: { voiceSubmission: { ...submission, ...updates } } as PendingPrompt, disabled: false, onRetry: async () => {},
    }));
  for (const editable of [0, 1]) {
    const current = render({ editable, state: "processing", retry: retrying, steer_state: "requested", steer_action: "steer" });
    assert.match(current, /正在重试 1\/5/);
    assert.doesNotMatch(current, /重试识别|切换模型|暂时无法转录/);
  }
  const failed = render({ retry: retrying });
  assert.match(failed, /重试识别/);
  assert.match(failed, /切换模型/);
  assert.doesNotMatch(failed, /正在重试/);
  for (const canSwitch of [false, 0]) assert.doesNotMatch(render({ canSwitch }), /切换模型/);
  assert.doesNotMatch(render({ provider: null }), /切换模型/);
  assert.doesNotMatch(render({ retryVersion: undefined }), /切换模型/);
  const guide = render({ state: "completed", steer_state: "failed", steer_action: "steer" });
  assert.match(guide, /引导未确认/);
  assert.doesNotMatch(guide, /重试识别|切换模型/);
});

test("only explicit retries send a provider, preserve submission identity and never update account settings", async t => {
  const writes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/conversations/a/pending-prompts/b/retry-voice");
    assert.equal(init.method, "POST");
    writes.push(JSON.parse(String(init.body)));
    return Response.json({ accepted: true });
  });
  await api.retryVoiceMessage("a", "b", { id: "recording", retryVersion: 0 });
  await api.retryVoiceMessage("a", "b", { id: "recording", retryVersion: 5 }, "dashscope");
  assert.deepEqual(writes, [
    { submissionId: "recording", retryVersion: 0 },
    { submissionId: "recording", retryVersion: 5, provider: "dashscope" },
  ]);
});

test("one recording switches without sending draft hints and carries the choice into send and edit handoff", async t => {
  const calls: Array<{ url: string; body: FormData }> = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "XMLHttpRequest");
  class Xhr {
    url = ""; status = 200; responseText = "{}"; upload = {};
    onload?: () => void;
    open(_method: string, url: string) { this.url = url; }
    send(body: FormData) {
      calls.push({ url: this.url, body });
      if (this.url === "/api/transcriptions") {
        this.status = 503;
        this.responseText = JSON.stringify({ error: "稍后重试", provider: "dashscope", canSwitch: false });
      }
      this.onload?.();
    }
  }
  Object.defineProperty(globalThis, "XMLHttpRequest", { configurable: true, value: Xhr });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "XMLHttpRequest", original);
    else Reflect.deleteProperty(globalThis, "XMLHttpRequest");
  });
  const upload = { provider: "dashscope" as const, onUploadProgress: () => {} };
  const file = new Blob(["voice"]);
  await assert.rejects(api.transcribeAudio(file, "test.wav", { ...upload, clientRecordingId: "id",
    draftText: "private", attachmentNames: ["private.txt"] }), (error: unknown) =>
    error instanceof ApiError && error.transcription?.provider === "dashscope" && error.transcription.canSwitch === false);
  assert.equal(calls[0].body.get("attachmentNames"), "[]");
  assert.equal(calls[0].body.get("draftText"), "");
  assert.match(String(calls[0].body.get("requestId")), /^[a-f0-9-]{36}$/);
  await api.sendVoiceMessage("a", file, "test.wav", "id", "text", "quote", [], upload);
  await api.sendPendingVoiceEdit("a", "b", { expectedUpdatedAt: "stamp", insertAt: 1, removedFileIds: [], files: [],
    transcriptionIds: [] }, file, "test.wav", "id", "text", "quote", upload);
  assert.deepEqual(calls.map(call => call.url), ["/api/transcriptions", "/api/conversations/a/voice-messages",
    "/api/conversations/a/pending-prompts/b/voice-edit"]);
  for (const { body } of calls) {
    assert.equal(body.get("clientRecordingId"), "id");
    assert.equal(body.get("provider"), "dashscope");
  }
  for (const { body } of calls.slice(1)) assert.equal(body.has("requestId"), false);
  await api.sendVoiceMessage("a", file, "test.wav", "other", "", "", [], { onUploadProgress: () => {} });
  assert.equal(calls.at(-1)?.body.has("provider"), false);
});

test("a transport replay shares a request ID, an explicit retry gets a new ID, and search has neither", async t => {
  const bodies: FormData[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    bodies.push(init.body as FormData);
    return Response.json({ text: "fixture", transcriptionId: "transcription" });
  });
  const audio = new Blob(["voice"]);
  await api.transcribeAudio(audio, "test.wav", { clientRecordingId: "recording" });
  await api.transcribeAudio(audio, "test.wav", { clientRecordingId: "recording", purpose: "composer" });
  await api.transcribeAudio(audio, "test.wav", { clientRecordingId: "recording", purpose: "search" });
  await api.transcribeAudio(audio, "test.wav");
  const first = bodies[0].get("requestId");
  assert.match(String(first), /^[a-f0-9-]{36}$/);
  const request = new Request("https://fixture.invalid/", { method: "POST", body: bodies[0] });
  const replay = request.clone();
  assert.equal((await request.formData()).get("requestId"), first);
  assert.equal((await replay.formData()).get("requestId"), first);
  assert.match(String(bodies[1].get("requestId")), /^[a-f0-9-]{36}$/);
  assert.notEqual(bodies[1].get("requestId"), first);
  assert.equal(bodies[2].has("requestId"), false);
  assert.equal(bodies[3].has("requestId"), false);
});
