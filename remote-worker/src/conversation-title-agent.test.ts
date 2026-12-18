import assert from "node:assert/strict";
import test from "node:test";
import { conversationTitleAgentArguments, TITLE_AGENT_MODEL, TITLE_AGENT_REASONING_EFFORT } from "./conversation-title-agent.js";

test("remote conversation title agent is ephemeral, explicitly configured and low with no tools or history", () => {
  assert.throws(() => conversationTitleAgentArguments("schema.json", "output.json"), /not configured/);
  const args = conversationTitleAgentArguments("schema.json", "output.json", "synthetic-title-model");
  assert.equal(TITLE_AGENT_MODEL, "");
  assert.ok(args.includes("synthetic-title-model"));
  assert.equal(TITLE_AGENT_REASONING_EFFORT, "low");
  assert.ok(args.includes("--ephemeral"));
  assert.ok(args.includes("--ignore-rules"));
  assert.ok(args.includes('model_reasoning_effort="low"'));
  assert.ok(args.includes('history.persistence="none"'));
  assert.ok(args.includes("tools.web_search=false"));
  assert.ok(args.includes("features.view_image=false"));
  assert.ok(!args.some((arg) => arg.startsWith("tools.view_image=")));
  assert.ok(args.includes("--ignore-user-config"));
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  assert.ok(args.includes("features.unified_exec=false"));
  assert.ok(args.includes("features.shell_tool=false"));
  assert.ok(args.includes("agents.enabled=false"));
  assert.ok(args.includes("--output-schema"));
});
