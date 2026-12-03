import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadPersonalContextForTurn as load } from "../server/personal-context.js";

test("only the receiving native session can reuse identical bounded personal context", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "context-receipt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const account of ["a", "b"]) {
    const files = path.join(root, account, "personal");
    fs.mkdirSync(files, { recursive: true });
    fs.writeFileSync(path.join(files, "ENABLED"), "");
    fs.writeFileSync(path.join(files, "PROFILE.md"), "## 稳定背景\n初始偏好");
  }
  const a = path.join(root, "a"), b = path.join(root, "b");
  const first = load(a, null, 0, 7, "", null)!;
  assert.match(first.content, /初始偏好/);
  assert.equal(load(a, "thread", 7, 7, "different question", first.fingerprint), undefined);
  assert.equal(load(a, "thread", 7, 8, "", first.fingerprint)?.revision, 8);
  assert.equal(load(a, null, 7, 7, "", first.fingerprint)?.content, first.content);
  assert.equal(load(a, "new binding", 7, 7, "", null)?.content, first.content);
  assert.notEqual(load(b, "thread", 7, 7, "", first.fingerprint)?.fingerprint, first.fingerprint);
  const profile = path.join(a, "personal", "PROFILE.md");
  const original = fs.statSync(profile);
  fs.writeFileSync(profile, "## 稳定背景\n编辑偏好");
  fs.utimesSync(profile, original.atime, original.mtime);
  const edited = load(a, "thread", 7, 7, "", first.fingerprint)!;
  assert.match(edited.content, /编辑偏好/);
  assert.notEqual(edited.fingerprint, first.fingerprint);
  const enabled = path.join(a, "personal", "ENABLED");
  fs.renameSync(enabled, enabled + ".old");
  assert.equal(load(a, "thread", 7, 7, "", edited.fingerprint), undefined);
  fs.writeFileSync(enabled, "");
  assert.equal(load(a, "thread", 7, 7, "", edited.fingerprint)?.content, edited.content);
});

test("receipt survives reopen, rejects older callbacks and follows engine binding", async t => {
  const { AppDatabase } = await import("../server/db.js");
  const { bindEngineSession, recordEngineNativeId } = await import("../server/agent-engine-sessions.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "context-receipt-db-"));
  let db = new AppDatabase(root);
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  db.createConversation("conversation", "synthetic");
  function bind(jobId: string, engine: "codex" | "antigravity", executorId: string) {
    db.createJob(jobId, "conversation");
    return bindEngineSession(db.sqlite, { conversationId: "conversation", jobId, engine, executorId, accountId: "synthetic", legacyCodexThreadId: null }).session.id;
  }
  const first = bind("job-1", "codex", "executor-1");
  db.recordPersonalContextReceipt("job-1", 0, "a".repeat(64));
  assert.equal(db.personalContextReceipt(first), undefined);
  recordEngineNativeId(db.sqlite, first, "native");
  db.recordPersonalContextReceipt("job-1", 0, "a".repeat(64));
  db.close();
  db = new AppDatabase(root, undefined, false);
  assert.equal(db.personalContextReceipt(first)?.fingerprint, "a".repeat(64));
  const next = bind("job-2", "codex", "executor-1");
  assert.equal(next, first);
  db.recordPersonalContextReceipt("job-2", 1, "b".repeat(64));
  db.recordPersonalContextReceipt("job-1", 0, "a".repeat(64));
  assert.equal(db.personalContextReceipt(first)?.fingerprint, "b".repeat(64));
  const moved = bind("job-3", "codex", "executor-2");
  assert.notEqual(moved, first);
  assert.equal(db.personalContextReceipt(moved), undefined);
  const switched = bind("job-4", "antigravity", "executor-2");
  assert.notEqual(switched, moved);
  assert.equal(db.personalContextReceipt(switched), undefined);
});
