import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../server/app.js";
import { HOST_ROOT_USER_ID } from "../server/host-root-user.js";
import { HOST_EXECUTOR_ID } from "../server/remote-worker-protocol.js";
import type { ClaudeAccountRequest } from "../server/claude-account-types.js";
import type { AgentOptions } from "../server/model-options.js";
import { ensureTenantWorkspace } from "../server/paths.js";

test("Claude account routes retain owner-only authorization, CSRF, node scope and no-store", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-api-"));
  const instance = createApp({ projectRoot: process.cwd(), dataRoot: path.join(root, "data"), tenantRoot: path.join(root, "tenants"), queueAutoStart: false,
    username: "tenant", passwordHash: bcrypt.hashSync("Tenant-Test-2026!", 8), sessionSecret: "fixture-session-secret-longer-than-thirty-two-characters" });
  t.after(() => { instance.remoteWorkers.close(); instance.db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const now = new Date().toISOString();
  instance.db.createUser({ id: HOST_ROOT_USER_ID, username: "host", display_name: "Host", password_hash: bcrypt.hashSync("Host-Test-2026!", 8), role: "owner", status: "active", created_at: now, updated_at: now });
  const calls: Array<{ userId: string; request: ClaudeAccountRequest; executorId: string }> = [];
  const state = { accounts: [], activeAccountId: null, runtimeAvailable: false, loginAvailable: true };
  t.mock.method(instance.runner, "claudeAccounts", async (userId: string, operation: ClaudeAccountRequest, executorId: string) => { calls.push({ userId, request: operation, executorId }); return { state }; });
  await request(instance.app).get("/api/claude-accounts").expect(401);
  const tenant = request.agent(instance.app);
  const tenantSession = await tenant.post("/api/auth/login").send({ username: "tenant", password: "Tenant-Test-2026!" }).expect(200);
  await tenant.get("/api/claude-accounts").expect(403);
  await tenant.post("/api/claude-accounts/logins").set("X-CSRF-Token", tenantSession.body.csrfToken).send({ label: "test" }).expect(403);
  assert.equal(calls.length, 0);
  const owner = request.agent(instance.app);
  const login = await owner.post("/api/auth/login").send({ username: "host", password: "Host-Test-2026!" }).expect(200);
  const list = await owner.get("/api/claude-accounts").expect(200);
  assert.deepEqual(list.body, state); assert.match(list.headers["cache-control"], /no-store/);
  assert.deepEqual(calls[0], { userId: HOST_ROOT_USER_ID, request: { action: "list" }, executorId: HOST_EXECUTOR_ID });
  await owner.post("/api/claude-accounts/logins").send({ label: "test" }).expect(403);
  await owner.get("/api/claude-accounts?executorId=nonexistent").expect(404);
  const id = crypto.randomUUID();
  await owner.post(`/api/claude-accounts/logins/${id}/code`).set("X-CSRF-Token", login.body.csrfToken).send({ code: "bad\ncode" }).expect(400);
  assert.equal(calls.length, 1);
  await owner.post(`/api/claude-accounts/logins/${id}/code`).set("X-CSRF-Token", login.body.csrfToken).send({ code: "fixture-code" }).expect(200);
  assert.equal(calls[1]!.request.action, "login_code"); assert.equal(calls[1]!.request.loginId, id);
});

