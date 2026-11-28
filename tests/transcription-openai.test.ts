import { TRANSCRIPTION_FIXED_TERMS } from '../server/transcription-keywords.js';
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import https from "node:https";
import net, { type AddressInfo, type Socket } from "node:net";
import http from "node:http";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../server/config.js";
import { loadTranscriptionConfig } from "../server/transcription-config.js";
import { buildOpenAITranscriptionPrompt, selectTranscriptionKeywords, TranscriptionService, transcriptionIdentity } from "../server/transcription.js";
import { OPENAI_TRANSCRIPTION_MAX_BYTES, transcribeOpenAI, openaiTranscriptionFetch } from "../server/transcription-openai.js";

function wav(seconds = 1) {
  const b = Buffer.alloc(44 + seconds * 32000);
  b.write("RIFF"); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20); b.writeUInt16LE(1,22); b.writeUInt32LE(16000,24); b.writeUInt32LE(32000,28);
  b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write("data",36); b.writeUInt32LE(b.length-44,40);
  for(let i=44;i<b.length;i+=2) b.writeInt16LE(Math.round(Math.sin(i/2 * Math.PI/40) * 3000),i);
  return b;
}
function setup(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "transcribe-provider-"));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const config = loadConfig({ dataRoot: root, transcriptionProvider: "openai", openaiTranscriptionApiKey: "fixture-key", openaiTranscriptionModel: "gpt-transcribe",
    dashscopeApiKey: "", openaiTranscriptionLanguages: ["zh","en"], transcriptionTimeoutMs: 2000 });
  const filePath = path.join(root,"input.wav"); fs.writeFileSync(filePath,wav());
  return {root,config,filePath};
}
test("provider compatibility and explicit language/proxy configuration", () => {
  const ali = loadTranscriptionConfig({transcriptionProvider:"dashscope"});
  assert.equal(ali.transcriptionProvider,"dashscope");
  assert.equal(loadTranscriptionConfig({openaiTranscriptionLanguages:[]}).openaiTranscriptionLanguages.length,0);
  assert.deepEqual(loadTranscriptionConfig({openaiTranscriptionLanguages:["zh","en","zh"]}).openaiTranscriptionLanguages,["zh","en"]);
  assert.throws(()=>loadTranscriptionConfig({transcriptionProvider:"unknown" as "openai"}));
  assert.throws(()=>loadTranscriptionConfig({openaiTranscriptionLanguages:["zh-CN"]}));
  assert.throws(()=>loadTranscriptionConfig({openaiTranscriptionProxy:""}));
  const c=loadConfig({transcriptionProvider:"dashscope",openaiTranscriptionApiKey:"",openaiTranscriptionModel:"gpt-transcribe",dashscopeApiKey:"ali-only"});
  assert.equal(transcriptionIdentity(c).provider,"dashscope");
  assert.equal(transcriptionIdentity({...c,transcriptionProvider:"openai"}).model,"gpt-transcribe");
});
test("keyword validation keeps whole canonical terms and prompt excludes the keyword list", () => {
  const picked=selectTranscriptionKeywords([" Codex Web ","Codex  Web","", "  ", "<bad>","line\rbreak","line\nbreak","x".repeat(161),"AtlasWidget","AtlasWidget"]);
  assert.deepEqual(picked.values,["Codex Web","AtlasWidget"]); assert.equal(picked.skipped,8);
  assert.deepEqual(selectTranscriptionKeywords(["12345678","AB"],2).values,["AB"]);
  const prompt=buildOpenAITranscriptionPrompt({draftText:"Project background",personalizedTerms:["AtlasWidget"],recentMessages:[{role:"system",content:"not context"}]},100);
  assert.match(prompt,/Project background/); assert.doesNotMatch(prompt,/AtlasWidget|not context|常用技术词/);
});
test("actual serialized multipart separates context, keyword and language arrays; text-only OpenAI skips image preparation", async t => {
  const f=setup(t);let count=0,seconds=0,images=0;
  const fake=(async (url,init)=>{
    count++; assert.match(String(url),/\/v1\/audio\/transcriptions$/);
    const wire=new Request(String(url),init); const bytes=await wire.arrayBuffer();
    const form=await new Response(bytes,{headers:{"content-type":wire.headers.get("content-type")!}}).formData();
    assert.deepEqual(form.getAll("keywords[]"),[...TRANSCRIPTION_FIXED_TERMS,"AtlasWidget"]);
    assert.deepEqual(form.getAll("languages[]"),["zh","en"]); assert.equal(form.has("language"),false);
    assert.equal(form.get("model"),"gpt-transcribe");assert.equal(form.get("response_format"),"json");
    assert.match(String(form.get("prompt")),/Project background/);assert.doesNotMatch(String(form.get("prompt")),/AtlasWidget/);
    assert.equal((form.get("file") as File).type,"audio/wav");
    assert.deepEqual([...form.keys()].sort(),["file",...Array(TRANSCRIPTION_FIXED_TERMS.length+1).fill("keywords[]"),"languages[]","languages[]","model","prompt","response_format"].sort());
    return Response.json({text:"不改成 12，keep 20 ms.",usage:{type:"duration",seconds:1}});
  }) as typeof fetch;
  const service=new TranscriptionService(f.config,fake,async (_i,o)=>fs.writeFileSync(o,wav()),async()=>{images++;return [];});
  const name=crypto.randomUUID()+".wav";const original=wav();fs.writeFileSync(path.join(service.audioRoot,name),original);
  assert.equal(await service.transcribe(name,{draftText:"Project background",personalizedTerms:["Codex Web","AtlasWidget"],attachments:[{name:"photo.png",mimeType:"image/png"}]},{onUsage:s=>{seconds=s;}}),"不改成 12，keep 20 ms.");
  assert.equal(seconds,1);assert.equal(count,1);assert.equal(images,0);assert.deepEqual(fs.readFileSync(path.join(service.audioRoot,name)),original);
  assert.deepEqual(fs.readdirSync(service.audioRoot),[name]);
});
test("permanent errors, empty 200, transient retry, duration usage and cancellation", async t => {
  const f=setup(t);
  const base={...f,prompt:"background",keywords:["Codex Web"],timing:()=>{},retryDelays:[0,0],options:{}};
  for(const [status,body,match] of [
    [401,{},/认证/],[403,{},/权限/],[400,{},/参数/],[413,{},/大小/],
    [429,{error:{code:"credit_balance_exhausted"}},/额度不足/],[200,{text:" "},/清晰语音/],
  ] as const){let calls=0;await assert.rejects(()=>transcribeOpenAI({...base,fetch:(async()=>{calls++;return Response.json(body,{status});}) as typeof fetch}),match);assert.equal(calls,1);}
  let calls=0;
  assert.equal(await transcribeOpenAI({...base,fetch:(async()=>{calls++;return calls<3?Response.json({},{status:calls===1?429:503}):Response.json({text:"ok"});}) as typeof fetch}),"ok");assert.equal(calls,3);
  const controller=new AbortController();calls=0;
  await assert.rejects(()=>transcribeOpenAI({...base,options:{signal:controller.signal},fetch:(async()=>{calls++;controller.abort();throw new Error("abort");}) as typeof fetch}),{name:"AbortError"});assert.equal(calls,1);
  await assert.rejects(()=>transcribeOpenAI({...base,config:{...f.config,transcriptionTimeoutMs:1},fetch:(async(_u,i)=>{await new Promise((_,reject)=>{i!.signal!.addEventListener("abort",()=>reject(new Error("timeout")));setTimeout(()=>{},5);});return Response.json({});}) as typeof fetch}),/超时/);
});
test("oversized converted file is rejected before network and missing proxy never falls back direct", async t => {
  const f=setup(t); fs.truncateSync(f.filePath,OPENAI_TRANSCRIPTION_MAX_BYTES+1);
  await assert.rejects(()=>transcribeOpenAI({...f,prompt:"",keywords:[],options:{},timing:()=>{},retryDelays:[],fetch:(async()=>{assert.fail("no network");}) as typeof fetch}),/25 MB/);
  const old=process.env.CODEX_PRIMARY_HTTP_PROXY;delete process.env.CODEX_PRIMARY_HTTP_PROXY;
  try{await assert.rejects(()=>openaiTranscriptionFetch("https://api.openai.com/v1/audio/transcriptions",{method:"POST"},"codex"),/代理未配置/);}finally{if(old!==undefined)process.env.CODEX_PRIMARY_HTTP_PROXY=old;}
});
test("ten minutes survives real PCM conversion below provider size cap without truncating the tail", async t => {
  const f=setup(t);let bytes=0;
  const service=new TranscriptionService(f.config,(async(_u,init)=>{const form=init!.body as FormData;const b=Buffer.from(await (form.get("file") as File).arrayBuffer());bytes=b.length;assert.equal(b.readUInt32LE(24),16000);assert.ok(b.subarray(-32000).some(n=>n!==0));return Response.json({text:"tail present"});}) as typeof fetch);
  const name=crypto.randomUUID()+".wav", original=wav(600);fs.writeFileSync(path.join(service.audioRoot,name),original);
  assert.equal(await service.transcribe(name),"tail present");assert.ok(bytes>=19_200_000&&bytes<OPENAI_TRANSCRIPTION_MAX_BYTES);
  assert.deepEqual(fs.readFileSync(path.join(service.audioRoot,name)),original);
});

test("long audio survives a slow 500 followed by a response beyond the old 90/120 second caps", async t => {
 const f=setup(t); const seen:number[]=[]; const timeout=AbortSignal.timeout.bind(AbortSignal);
 t.mock.method(AbortSignal,"timeout",(ms:number)=>{seen.push(ms);return timeout(Math.max(1,ms/1000));});
 let calls=0;
 const result=await transcribeOpenAI({...f,prompt:"",keywords:[],options:{},timing:()=>{},retryDelays:[0],
 budget:{attemptMs:200000,totalMs:400000,audioSeconds:261,samples:0,rate:1.6,redundancy:1.75},
 fetch:(async(_u,init)=>{const n=++calls;await new Promise<void>((resolve,reject)=>{const timer=setTimeout(resolve,n===1?80:110);init!.signal!.addEventListener("abort",()=>{clearTimeout(timer);reject(new Error("timeout"));},{once:true});});return n===1?Response.json({},{status:500}):Response.json({text:"complete"});}) as typeof fetch});
 assert.equal(result,"complete");assert.equal(calls,2);assert.deepEqual(seen,[200000,200000]);
});

test("real request failure switches only codex traffic to the existing backup, never direct", async t => {
 const f=setup(t), routes:string[]=[];
 const result=await transcribeOpenAI({...f,config:{...f.config,openaiTranscriptionProxy:"codex"},prompt:"",keywords:[],options:{},timing:()=>{},retryDelays:[0,0],
 transport:async(_url,_init,proxy)=>{routes.push(proxy);return routes.length===1?Response.json({},{status:500}):Response.json({text:"recovered"});}});
 assert.equal(result,"recovered");assert.deepEqual(routes,["codex","codex-backup"]);
 routes.length=0;
 await assert.rejects(()=>transcribeOpenAI({...f,config:{...f.config,openaiTranscriptionProxy:"codex"},prompt:"",keywords:[],options:{},timing:()=>{},retryDelays:[0,0],
 transport:async(_url,_init,proxy)=>{routes.push(proxy);throw new Error("unreachable");}}),/无法连接/);
 assert.deepEqual(routes,["codex","codex-backup","codex-backup"]);
});

for (const proxyMode of [false,true]) test(`native HTTPS ${proxyMode ? "CONNECT" : "direct"} upload timeout is disarmed after finish while a slow model is still processing`, async t => {
 const fixture=JSON.parse(fs.readFileSync(new URL("./fixtures/egress-test-tls.json",import.meta.url),"utf8"));
 const sockets=new Set<Socket>();
 const origin=https.createServer(fixture,(req,res)=>{req.resume();req.once("end",()=>setTimeout(()=>{res.setHeader("connection","close");res.end(JSON.stringify({text:"slow complete"}));},100));});
 origin.on("connection",socket=>{sockets.add(socket);socket.once("close",()=>sockets.delete(socket));});
 await new Promise<void>(resolve=>origin.listen(0,"127.0.0.1",resolve));
 t.after(async()=>{for(const s of sockets)s.destroy();await new Promise<void>(resolve=>origin.close(()=>resolve()));});
 let proxy="direct";
 if(proxyMode){
  const tunnel=http.createServer();tunnel.on("connect",(_req,downstream,head)=>{
   const upstream=net.connect((origin.address() as AddressInfo).port,"127.0.0.1",()=>{downstream.write("HTTP/1.1 200 Connection established\r\n\r\n");if(head.length)upstream.write(head);downstream.pipe(upstream).pipe(downstream);});
   sockets.add(downstream);sockets.add(upstream);downstream.on("error",()=>upstream.destroy());upstream.on("error",()=>downstream.destroy());
  });
  await new Promise<void>(resolve=>tunnel.listen(0,"127.0.0.1",resolve));
  t.after(()=>new Promise<void>(resolve=>tunnel.close(()=>resolve())));
  proxy=`http://127.0.0.1:${(tunnel.address() as AddressInfo).port}`;
 }
 let client:ReturnType<typeof https.request>|undefined;
 const realRequest=https.request;
 t.mock.method(https,"request",(url:string,options:https.RequestOptions,callback:(res:IncomingMessage)=>void)=>{
  assert.equal(new URL(url).hostname,"127.0.0.1");
  const req=realRequest(url,{...options,ca:fixture.cert,checkServerIdentity:()=>undefined},callback);
  client=req;
  const setTimeout=req.setTimeout.bind(req);
  t.mock.method(req,"setTimeout",(ms:number,callback?:()=>void)=>setTimeout(ms===60000?25:ms,callback));
  return req;
 });
 const stages:string[]=[];
 const response=await openaiTranscriptionFetch(`https://127.0.0.1:${(origin.address() as AddressInfo).port}/transcribe`,
  {method:"POST",body:"audio-fixture",signal:AbortSignal.timeout(2000)},proxy,stage=>{stages.push(stage);if(stage==="upload_flushed")assert.equal(client?.socket?.timeout,0);});
 assert.equal((await response.json()).text,"slow complete");
 assert.ok(stages.indexOf("upload_flushed")<stages.indexOf("response_headers"));
});
