import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DurableOutbox } from "../remote-worker/src/durable-outbox.js";
import { isPersistableWorkerMessage } from "../remote-worker/src/protocol-validation.js";

test("disconnected Worker replays the shared server wire fixtures after restart", t => {
  const cases = JSON.parse(fs.readFileSync(new URL("./fixtures/remote-replay-contract.json", import.meta.url), "utf8"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pp-worker-contract-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "outbox.json");
  const outbox = new DurableOutbox(file);
  const expected = [];
  for (const { name, message, valid } of cases) {
    assert.equal(isPersistableWorkerMessage(message), valid, name);
    if (valid) {
      outbox.enqueue(message);
      if (name !== "old-heartbeat") expected.push(message); // Superseded by the reconnect heartbeat.
    }
  }
  const replay: unknown[] = [];
  new DurableOutbox(file).flush(message => replay.push(message));
  assert.deepEqual(replay, expected);
  assert.equal(new DurableOutbox(file).length, 0);
});
