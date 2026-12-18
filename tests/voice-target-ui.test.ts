import assert from "node:assert/strict";
import test from "node:test";
import { api, type PendingPrompt, type PendingAction, type Job } from "../src/api";
import { guideFor, pendingDestination } from "../src/conversation/pending-target";

const selection = { agent_model: "model", reasoning_effort: "high", conversation_id: "c" };
const running: Job = { ...selection, id: "active", status: "running" };
const queued = { ...running, id: "queued", status: "queued" };
function prompt(id: string, position: number, slot: string | null, action: "insert" | "steer" | null = null): PendingPrompt {
  return {
    ...selection, id, content: "typed", quote_excerpt: "quote", files: [], status: "queued",
    position, created_at: "created-" + id, updated_at: id,
    voiceSubmission: { id: "recording-" + id, slot_at: slot, state: "processing", error: null,
      steer_action: action, steer_state: action ? "requested" : null, steer_error: null },
  };
}
const first = prompt("start", 1, "11:23");
const guide = prompt("guide", 2, "11:44", "steer");
const a = prompt("a", 3, null), b = prompt("b", 4, null);
const bound = { action: "steer", targetPendingId: first.id, targetSlotAt: "11:23" };

test("two supplements bind to a slow first recording before a job exists, preserving content and order", () => {
  const rows = [b, guide, a, first];
  const before = structuredClone(rows);
  const target = pendingDestination("c", { ...running, status: "completed" }, null, rows);
  assert.deepEqual(guideFor(a, target), bound);
  assert.deepEqual(guideFor(b, target), bound);
  assert.equal(guideFor(first, target), null);
  assert.equal(guideFor(guide, target), null);
  assert.deepEqual(rows, before);
  assert.equal(guideFor(a, null), null);
  assert.equal(guideFor(a, pendingDestination("c", null, null, [a])), null);
});

test("typed messages and unreserved recordings can be the first anchor, with no reverse or foreign binding", () => {
  const text = { ...first, voiceSubmission: undefined };
  const target = pendingDestination("c", null, null, [b, a, text]);
  assert.deepEqual(guideFor(a, target), { ...bound, targetSlotAt: text.created_at });
  const other = pendingDestination("c", null, null, [b, a]);
  assert.deepEqual(guideFor(b, other), { action: "steer", targetPendingId: a.id, targetSlotAt: a.created_at });
  assert.equal(guideFor(text, other), null);
  assert.equal(guideFor({ ...b, conversation_id: "other" }, other), null);
  assert.deepEqual(guideFor({ ...b, voiceSubmission: undefined }, target), { ...bound, targetSlotAt: text.created_at });
  assert.equal(guideFor({ ...b, steer_continuation: 1 }, other), null);
});

test("legacy actions, delegated, cancelled, editing and incompatible messages do not become independent tasks", () => {
  const legacy = prompt("old", 1, "11:10", "insert");
  const cancelled = prompt("cancelled", 1, "11:19");
  cancelled.voiceSubmission!.state = "cancelled";
  const rows = [legacy, guide, cancelled, { ...first, voice_editor: 1 }, { ...first, conversation_id: "foreign" },
    { ...first, voiceDelegation: true }, { ...first, steer_state: "failed" as const }];
  assert.equal(pendingDestination("c", { ...running, conversation_id: "foreign" }, null, rows), null);
  assert.equal(pendingDestination(null, null, null, rows), null);
  assert.deepEqual(pendingDestination("c", queued, running, rows)?.intent, { action: "steer", targetJobId: "active" });
  const target = pendingDestination("c", queued, null, rows);
  assert.deepEqual(target?.intent, { action: "steer", targetJobId: "queued" });
  const lower = { ...a, reasoning_effort: "low" };
  assert.deepEqual(guideFor(lower, target), { action: "steer", targetJobId: "queued" });
  assert.deepEqual(guideFor(lower, pendingDestination("c", running, null, [])), { action: "steer", targetJobId: "active" });
  assert.deepEqual(guideFor(lower, pendingDestination("c", null, null, [first])), bound);
  assert.equal(lower.reasoning_effort, "low");
  assert.equal(running.reasoning_effort, "high");
  assert.equal(guideFor({ ...a, agent_model: "other" }, target), null);
  assert.equal(guideFor(legacy, target), null);
  legacy.voiceSubmission!.steer_state = "failed";
  assert.deepEqual(guideFor({ ...legacy, steer_expired: 1 }, target), target?.intent);
});

test("unconfirmed attempts retain their target, only a rejected and reselected guide can resolve a previous round", () => {
  const current = pendingDestination("c", running, null, []);
  const unconfirmed = { ...a, steer_state: "failed" as const, target_job_id: "old" };
  assert.deepEqual(guideFor(unconfirmed, current), { action: "steer", targetJobId: "old" });
  assert.deepEqual(guideFor({ ...unconfirmed, target_pending_id: first.id, target_slot_at: "11:23" }, current), bound);
  assert.equal(guideFor({ ...unconfirmed, target_job_id: null }, current), null);
  const expired = { ...unconfirmed, steer_expired: 1 };
  assert.deepEqual(guideFor(expired, null), { action: "steer" });
  assert.deepEqual(guideFor(expired, current), { action: "steer", targetJobId: "active" });
});

test("only steering with the observed version is sent, stale operations and unexpected receipts fail closed", async t => {
  const requests: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method, "POST");
    assert.equal(init.keepalive, true);
    assert.equal(url, "/api/conversations/c/pending-prompts/a/steer");
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ ok: true, mode: requests.length === 4 ? "insert" : "deferred" });
  });
  await api.steerPendingPrompt("c", "a", guideFor(a, pendingDestination("c", null, null, [first, guide]))!, 0);
  await api.steerPendingPrompt("c", "a", { action: "steer", targetJobId: "active" }, 2);
  await api.steerPendingPrompt("c", "a", { action: "steer" }, 4);
  for (const action of ["insert", "steer"]) await assert.rejects(
    api.steerPendingPrompt("c", "a", { action, targetJobId: null } as unknown as PendingAction, 1), /目标/);
  assert.deepEqual(requests, [
    { ...bound, expectedSteerVersion: 0 },
    { action: "steer", targetJobId: "active", expectedSteerVersion: 2 },
    { action: "steer", expectedSteerVersion: 4 },
  ]);
  await assert.rejects(api.steerPendingPrompt("c", "a", { action: "steer" }, 5), /回执/);
});

test("an ordinary send reuses its request ID on transport replay and gets another on a deliberate follow-up", async t => {
  const ids: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/conversations/c/messages");
    const body = init.body as FormData;
    const id = String(body.get("requestId"));
    assert.match(id, /^[a-f0-9-]{36}$/i);
    for (let i = 0; i < 2; i++) {
      const form = await new Request("https://example.invalid", init).formData();
      assert.equal(form.get("requestId"), id);
      assert.equal(form.get("message"), "supplement");
      assert.equal((form.get("files") as File).name, "example.txt");
    }
    ids.push(id);
    return Response.json({ queued: true }, { status: 202 });
  });
  const files = [new File(["example"], "example.txt")];
  await api.sendMessage("c", "supplement", files);
  await api.sendMessage("c", "supplement", files);
  assert.notEqual(ids[0], ids[1]);
});

test("a broken acknowledgement never clears the draft or repeats the write", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response("{", { status: 202 });
  });
  await assert.rejects(api.sendMessage("c", "supplement", []), /回执未确认/);
  assert.equal(calls, 1);
});
