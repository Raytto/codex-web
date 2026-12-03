import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppDatabase, LEGACY_USER_ID } from "../server/db.js";
import { DEFAULT_OPTIONAL_AGENT_CAPABILITIES as defaults, resolveProjectTextCapabilities, buildOptionalCapabilityConfig } from "../server/optional-capabilities.js";

test("Work project defaults repair inferred false without naming a connector and honor explicit choices", () => {
  for (const prompt of ["查一下这个文本 TEXT_SAMPLE_DESCRIPTION", "补英文", "继续上次待办", "无需提插件名即可访问文本平台"]) {
    const c = resolveProjectTextCapabilities(defaults, [prompt], true);
    assert.equal(c.apps, true); assert.equal(c.remotePlugin, true); assert.equal(c.workTextTools, true);
    assert.equal((buildOptionalCapabilityConfig(c).features as any).plugins, true);
  }
  assert.equal(resolveProjectTextCapabilities(defaults, ["不用插件", "补英文"], true).workTextTools, false);
  const disabled = resolveProjectTextCapabilities(defaults, ["关闭 lg-text", "继续"], true);
  assert.equal(disabled.workTextTools, false);
  assert.equal(resolveProjectTextCapabilities(disabled, ["关闭 lg-text", "启用 lg-text"], true).workTextTools, true);
  assert.equal(resolveProjectTextCapabilities(defaults, ["查一下这个文本 TEXT_SAMPLE_DESCRIPTION"], false).remotePlugin, false);
  const enabled = resolveProjectTextCapabilities(defaults, ["补英文"], true);
  assert.equal(resolveProjectTextCapabilities(enabled, ["继续"], false).remotePlugin, false);
});

test("project policy persists only for exact owner/node/root and leaves old tasks and thread identity intact", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "text-policy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let db = new AppDatabase(root, undefined, false);
  const p = db.createProject("work-project", LEGACY_USER_ID, "work", "E:\\projects\\text", "remote:node");
  const c = db.createConversation("legacy-thread", "existing", { model: "gpt-test", reasoningEffort: "high" }, LEGACY_USER_ID, p.id);
  db.sqlite.prepare("UPDATE conversations SET codex_thread_id=? WHERE id=?").run("native-original", c.id);
  db.setConversationOptionalCapabilities(c.id, defaults);
  assert.equal(db.projectTextToolsEnabled(p), false);
  db.setProjectTextTools(p, true);
  db.close();
  db = new AppDatabase(root, undefined, false);
  t.after(() => db.close());
  assert.equal(db.projectTextToolsEnabled(p), true);
  for (const delta of [{ id: "other" }, { user_id: "other" }, { executor_id: "remote:other" }, { root_path: "E:\\other" }]) {
    assert.equal(db.projectTextToolsEnabled({ ...p, ...delta }), false);
  }
  assert.equal(db.getConversation(c.id)?.codex_thread_id, "native-original");
  assert.equal(db.getConversationOptionalCapabilities(c.id)?.apps, false);
  db.setProjectTextTools(p, false);
  assert.equal(db.projectTextToolsEnabled(p), false);
});

import request from "supertest";
import bcrypt from "bcryptjs";
import { createApp } from "../server/app.js";
import { HOST_ROOT_USER_ID } from "../server/host-root-user.js";

test("text project policy API requires owner, CSRF and an owned remote project", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "text-policy-api-"));
  const password = "Text-Policy-Test-Password!";
  const app = createApp({ projectRoot: process.cwd(), dataRoot:path.join(root,"data"),tenantRoot:path.join(root,"tenants"), username:"pp",passwordHash:bcrypt.hashSync(password,8),sessionSecret:"text-policy-test-session-secret-at-least-32-characters",queueAutoStart:false });
  t.after(()=>{app.db.close();fs.rmSync(root,{recursive:true,force:true});});
  const now=new Date().toISOString();
  app.db.createUser({id:HOST_ROOT_USER_ID,username:"host",display_name:"Host",password_hash:bcrypt.hashSync(password,8),role:"owner",status:"active",created_at:now,updated_at:now});
  const p=app.db.createProject("owned-work",HOST_ROOT_USER_ID,"work","E:\\work","remote:node");
  const other=app.db.createProject("other-work",LEGACY_USER_ID,"work","E:\\work","remote:node");
  const owner=request.agent(app.app),member=request.agent(app.app);
  const a=await owner.post('/api/auth/login').send({username:'host',password}).expect(200);
  const b=await member.post('/api/auth/login').send({username:'pp',password}).expect(200);
  await owner.put(`/api/projects/${p.id}/text-tools`).send({enabled:true}).expect(403);
  await member.put(`/api/projects/${p.id}/text-tools`).set('X-CSRF-Token',b.body.csrfToken).send({enabled:true}).expect(403);
  await owner.put(`/api/projects/${other.id}/text-tools`).set('X-CSRF-Token',a.body.csrfToken).send({enabled:true}).expect(404);
  await owner.put(`/api/projects/${p.id}/text-tools`).set('X-CSRF-Token',a.body.csrfToken).send({enabled:'true'}).expect(400);
  const ok=await owner.put(`/api/projects/${p.id}/text-tools`).set('X-CSRF-Token',a.body.csrfToken).send({enabled:true}).expect(200);
  assert.equal(ok.body.project.text_tools_enabled,true);
  assert.equal(app.db.projectTextToolsEnabled(other),false);
  const c=app.db.createConversation(randomUUID(),"old work",{model:"gpt-test",reasoningEffort:"high"},HOST_ROOT_USER_ID,p.id);
  const j=app.db.createJob(randomUUID(),c.id);
  app.db.updateJob(j.id,"running");
  let delivered=0;
  app.remoteWorkers.steer=async()=>{delivered++;return "same-turn";};
  app.db.setConversationOptionalCapabilities(c.id,defaults);
  await assert.rejects(app.runner.steer(j.id,"补英文",[]),/下一轮/);
  assert.equal(delivered,0);
  app.db.setConversationOptionalCapabilities(c.id,resolveProjectTextCapabilities(defaults,["补英文"],true));
  assert.equal(await app.runner.steer(j.id,"仅补这个词条的英文",[]),"same-turn");
  assert.equal(delivered,1);
  await assert.rejects(app.runner.steer(j.id,"关闭 lg-text",[]),/保留在待发送队列/);
  assert.equal(delivered,1);
  assert.equal(app.db.getJob(j.id)?.status,"running");

  await owner.put(`/api/projects/${p.id}/text-tools`).set('X-CSRF-Token',a.body.csrfToken).send({enabled:false}).expect(200);
  assert.equal(app.db.projectTextToolsEnabled(p),false);
});

import { remoteUserMessageMatchesJob } from "../server/remote-execution-prompt.js";
test("diagnostic prefix remains execution metadata and cannot duplicate the user's turn", () => {
  const original="查一下这个文本 TEXT_SAMPLE_DESCRIPTION";
  assert.equal(remoteUserMessageMatchesJob(`<pp_agent_text_tools>\n已加载\n</pp_agent_text_tools>\n\n${original}`,original),true);
  assert.equal(remoteUserMessageMatchesJob(`<pp_agent_text_tools>\n${original}`,original),false);
});
