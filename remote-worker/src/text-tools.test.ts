import assert from "node:assert/strict";
import test from "node:test";
import { probeTextTools, diagnoseTextTools, classifyTextToolFailure, textToolInstructions } from "./text-tools.js";

test("installed/authenticated alone is not a usable catalog; auth and loading are distinct", () => {
  assert.equal(diagnoseTextTools({data:[]}).state,"not_loaded");
  const s = {name:"lg-text",authStatus:"oAuth",tools:{},runtimeStatus:"starting"};
  assert.equal(diagnoseTextTools({data:[s]}).state,"not_loaded");
  assert.equal(diagnoseTextTools({data:[{...s,authStatus:"notLoggedIn"}]}).state,"login_required");
  assert.equal(diagnoseTextTools({data:[{...s,runtimeStatus:"connected",tools:{describe:{},query:{}}}]}).state,"ready");
  assert.equal(diagnoseTextTools({data:[{...s,name:"unrelated",tools:{query:{}}}]}).state,"not_loaded");
});

test("business rejection never triggers OAuth or write replay; credentials are not echoed", () => {
  assert.equal(classifyTextToolFailure({error:{code:"MCP_WRITE_VALIDATION_FAILED",message:"键值重复"}}),"business_validation");
  assert.equal(classifyTextToolFailure({error:{status:403}}),"permission_denied");
  assert.equal(classifyTextToolFailure({error:{status:401}}),null);
  assert.equal(classifyTextToolFailure({error:{status:401,message:"unauthorized"}}),"login_required");
  assert.equal(classifyTextToolFailure({error:{message:"connection timed out"}}),null);
  assert.equal(classifyTextToolFailure({result:{content:[{text:"Documentation: MCP_WRITE_VALIDATION_FAILED"}]}}),null);
  assert.equal(classifyTextToolFailure({result:{structuredContent:{can_commit:false,code:"MCP_WRITE_VALIDATION_FAILED"}}}),"business_validation");
  const hint=textToolInstructions({state:"timeout",toolCount:0});
  assert.match(hint,/登录状态未知/);assert.match(hint,/先查回执/);assert.match(hint,/一次正式 OAuth/);
});

test("diagnostic is bounded, thread-scoped and never invokes plugin/list", async () => {
  let calls=0;
  const d=await probeTextTools(async (method, params)=>{
    calls++; assert.equal(method,"mcpServerStatus/list");assert.equal(params.threadId,"old-thread");
    return new Promise(()=>{});
  },"old-thread",20);
  assert.equal(d.state,"timeout");assert.equal(calls,1);
  const failed=await probeTextTools(async()=>{throw new Error("secret-token upstream error");},"old-thread",20);
  assert.equal(failed.state,"unknown");assert.ok(!textToolInstructions(failed).includes("secret-token"));
});

test("real lg-text 401 no permission is a write permission failure even when app-server strips isError", () => {
  const content=[{type:"text",text:"web api error: status=401 message=no permission"}];
  for (const result of [{content},{content,isError:true}]) {
    assert.equal(classifyTextToolFailure({status:"completed",result}),"permission_denied");
  }
  assert.equal(classifyTextToolFailure({status:"failed",error:{message:"web api error: status=401 message=no permission"}}),"permission_denied");
  assert.equal(classifyTextToolFailure({result:{content:[{text:"web api error: status=401 message=unauthorized"}]}}),"login_required");
  assert.equal(classifyTextToolFailure({result:{content:[{text:"Documentation: web api error: status=401 message=no permission"}]}}),null);
  assert.match(textToolInstructions(),/HTTP 401 本身不足/);
});
