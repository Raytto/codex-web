import assert from "node:assert/strict";
import test from "node:test";
import { AgentSelectionQueue } from "../src/conversation/agentSelectionQueue.js";

const initial = { model: "a", reasoningEffort: "high" };
const middle = { model: "b", reasoningEffort: "medium" };
const final = { model: "c", reasoningEffort: "low" };

test("rapid selections show immediately, serialize and coalesce even across stale detail/catalog reads", async () => {
  const queue = new AgentSelectionQueue(() => {});
  queue.opened("chat", initial);
  const before = queue.beginRead("chat");
  const gate = Promise.withResolvers<void>();
  const writes: string[] = [];
  const first = queue.save("chat", middle, async () => {
    writes.push("first");
    await gate.promise;
    return middle;
  });
  await Promise.resolve();
  const during = queue.beginRead("chat");
  void queue.save("chat", initial, async () => { writes.push("obsolete"); return initial; });
  const last = queue.save("chat", final, async () => { writes.push("last"); return final; });
  before(initial);
  assert.deepEqual(queue.get("chat")?.pending, final);
  assert.deepEqual(writes, ["first"]);
  gate.resolve();
  await first;
  assert.deepEqual(queue.get("chat")?.pending, final);
  await last;
  during(middle);
  before(initial);
  assert.deepEqual(writes, ["first", "last"]);
  assert.deepEqual(queue.get("chat")?.confirmed, final);
  assert.equal(queue.get("chat")?.pending, undefined);
  queue.beginRead("chat")(initial);
  assert.deepEqual(queue.get("chat")?.confirmed, initial);
});

test("ignore obsolete rejection, preserve opening choice and isolate conversation failures", async () => {
  const queue = new AgentSelectionQueue(() => {});
  const gate = Promise.withResolvers<void>();
  const first = queue.save("chat", middle, async () => { await gate.promise; throw Error("old"); });
  await Promise.resolve();
  const last = queue.save("chat", final, async () => final);
  const other = queue.save("opening", middle, async () => { throw Error("latest"); });
  queue.opened("opening", initial);
  assert.deepEqual(queue.get("opening")?.pending, middle);
  gate.resolve();
  await first;
  assert.equal(queue.get("chat")?.error, undefined);
  await Promise.all([last, other]);
  assert.deepEqual(queue.get("chat")?.confirmed, final);
  assert.deepEqual(queue.get("opening")?.confirmed, initial);
  assert.match(queue.get("opening")!.error!, /latest/);
  await queue.save("opening", middle, async () => middle);
  assert.equal(queue.get("opening")?.error, undefined);
  assert.deepEqual(queue.get("opening")?.confirmed, middle);
});

test("a failed final write rolls back to the last acknowledgement, skipping unsaved guesses", async () => {
  const queue = new AgentSelectionQueue(() => {});
  queue.opened("chat", initial);
  const gate = Promise.withResolvers<void>();
  void queue.save("chat", middle, async () => { await gate.promise; return middle; });
  await Promise.resolve();
  void queue.save("chat", initial, async () => initial);
  const last = queue.save("chat", final, async () => { throw Error("rejected"); });
  gate.resolve();
  await last;
  assert.deepEqual(queue.get("chat")?.confirmed, middle);
  assert.equal(queue.get("chat")?.pending, undefined);
  assert.match(queue.get("chat")!.error!, /rejected/);
});
