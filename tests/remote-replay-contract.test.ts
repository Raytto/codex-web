import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { parseRemoteWorkerMessage } from "../server/remote-worker-message.js";

test("server accepts the same replay messages the Worker stores offline", () => {
  const cases = JSON.parse(fs.readFileSync(new URL("./fixtures/remote-replay-contract.json", import.meta.url), "utf8"));
  for (const { name, message, valid } of cases) {
    const parsed = parseRemoteWorkerMessage(JSON.stringify(message));
    assert.equal(parsed.ok, valid, name);
    if (parsed.ok) assert.deepEqual(parsed.message, message);
  }
});
