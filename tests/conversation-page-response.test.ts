import assert from "node:assert/strict";
import test from "node:test";
import { api } from "../src/api";

test("conversation list reads reject incomplete pages and distinguish a valid empty project", async (t) => {
  const empty = { conversations: [], total: 0, hasMore: false, nextOffset: null };
  let response: Response;
  t.mock.method(globalThis, "fetch", async () => response);
  for (const body of ['{"conversations":[', "{}", "null", JSON.stringify({ ...empty, conversations: [null] })]) {
    response = new Response(body);
    await assert.rejects(api.conversations(), /任务列表数据不完整/);
  }
  response = new Response(null, { status: 204 });
  await assert.rejects(api.conversationBodyMatches({ query: "test" }), /任务列表数据不完整/);
  response = new Response(JSON.stringify(empty));
  assert.deepEqual(await api.conversations(), empty);
});
