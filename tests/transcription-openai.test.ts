process.env.CWW_NATIVE_AUDIO_MODEL = "fixture-audio";
import { TRANSCRIPTION_FIXED_TERMS } from '../server/transcription-keywords.js';
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import http from "node:http";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../server/config.js";
import { loadTranscriptionConfig } from "../server/transcription-config.js";
import { buildOpenAITranscriptionPrompt, selectTranscriptionKeywords, TranscriptionError, TranscriptionService, transcriptionIdentity } from "../server/transcription.js";
import { OPENAI_TRANSCRIPTION_MAX_BYTES, transcribeOpenAI, openaiTranscriptionFetch } from "../server/transcription-openai.js";
import { createTranscriptionAudit } from "../server/transcription.js";
import { HOST_ROOT_USER_ID } from "../server/host-root-user.js";
import { heavySample } from "./verification-samples.js";
import { execFileSync } from "node:child_process";

function wav(seconds = 1, rate = 16000) {
  const b = Buffer.alloc(44 + seconds * rate * 2);
  b.write("RIFF"); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20); b.writeUInt16LE(1,22); b.writeUInt32LE(rate,24); b.writeUInt32LE(rate * 2,28);
  b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write("data",36); b.writeUInt32LE(b.length-44,40);
  const cycle = Buffer.alloc(160);
  for(let i=0;i<cycle.length;i+=2) cycle.writeInt16LE(Math.round(Math.sin((44+i)/2 * Math.PI/40) * 3000),i);
  b.fill(cycle, 44);
  return b;
}
function setup(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "transcribe-provider-"));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const config = loadConfig({ dataRoot: root, transcriptionProvider: "openai", openaiTranscriptionApiKey: "fixture-key", openaiTranscriptionBaseUrl: "https://audio.invalid/v1", openaiTranscriptionModel: "gpt-transcribe",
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
test("neither Astra nor multipart accepts a bypassed config or a mock transport outside the test runner", async t => {
  const f = setup(t);
  let requests = 0;
  const mock = async () => { requests++; return Response.json({}); };
  const input = { ...f, prompt:"", keywords:[], options:{}, timing:()=>{}, retryDelays:[] };
  for (const astra of [false, true]) {
    await assert.rejects(transcribeOpenAI({...input, astra, fetch:mock,
      config:{...f.config,openaiTranscriptionProxy:"direct"}}), /代理未配置/);
  }
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    await assert.rejects(transcribeOpenAI({...input, fetch:mock}), /必须使用代理/);
    await assert.rejects(transcribeOpenAI({...input, astra:true, transport:mock}), /必须使用代理/);
  } finally {
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
  }
  assert.equal(requests, 0);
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
test("ten minutes survives real PCM conversion below provider size cap without truncating the tail", { skip: !heavySample("voice") }, async t => {
  const f=setup(t);let bytes=0;
  const service=new TranscriptionService(f.config,(async(_u,init)=>{const form=init!.body as FormData;const b=Buffer.from(await (form.get("file") as File).arrayBuffer());bytes=b.length;assert.equal(b.readUInt32LE(24),16000);assert.ok(b.subarray(-32000).some(n=>n!==0));return Response.json({text:"tail present"});}) as typeof fetch);
  const name=crypto.randomUUID()+".wav", original=wav(600);fs.writeFileSync(path.join(service.audioRoot,name),original);
  assert.equal(await service.transcribe(name),"tail present");assert.ok(bytes>=19_200_000&&bytes<OPENAI_TRANSCRIPTION_MAX_BYTES);
  assert.deepEqual(fs.readFileSync(path.join(service.audioRoot,name)),original);
});

function astraResult(text = "周五，不对，周六下午三点，把 Codex Web 的版本名发给我。") {
  return { status: "completed", model: "fixture-audio", reasoning: { effort: "low" },
    output: [{ type: "reasoning" }, { type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
    usage: { input_tokens: 339, output_tokens: 24, total_tokens: 363, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
}

test("Astra recovers from consecutive 400 invalid_response with one saved result and unchanged audio and route", async t => {
  const f = setup(t);
  const bodies: string[] = [], routes: string[] = [], events: string[] = [];
  let saved = 0, usage = 0;
  const result = await transcribeOpenAI({ ...f, config: { ...f.config, openaiTranscriptionProxy: "codex" },
    astra: true, prompt: "project", keywords: ["Codex Web"], retryDelays: [0,0,0,0,0],
    timing: stage => events.push(stage), options: { onAstraUsage: () => saved++, onUsage: n => usage += n },
    budget: { attemptMs: 500, totalMs: 1500, audioSeconds: 1, samples: 0, rate: 1.6, redundancy: 1.75 },
    transport: async (url, init, proxy) => {
      assert.match(url, /\/responses$/);
      routes.push(proxy); bodies.push(String(init.body));
      return bodies.length < 4 ? Response.json({error:{type:"invalid_request_error",code:"invalid_response",param:null}},{status:400})
        : Response.json(astraResult("only once"));
    } });
  assert.equal(result, "only once");
  assert.equal(new Set(bodies).size, 1);
  assert.deepEqual(routes, ["codex","codex","codex","codex"]);
  assert.equal(saved, 1); assert.equal(usage, 1);
  assert.equal(events.filter(x => x === "upstream_retry").length, 3);
});

test("Astra response retries are bounded, cancellable and exclude request, policy, parameter, quota and legacy errors", async t => {
  const base = { ...setup(t), astra:true, prompt:"", keywords:[], options:{}, timing:()=>{}, retryDelays:[0,0,0,0,0] };
  const invalid = {code:"invalid_response"};
  for (const [status,error,expected,headers,astra,delays] of [
    [400,invalid,6], [400,invalid,1,{"x-should-retry":"false"}],
    [400,{...invalid,param:"audio_url"},1], [400,{...invalid,type:"policy_violation"},1],
    [400,{code:"invalid_request_error"},1], [400,{code:"invalid_prompt"},1],
    [400,{code:"audio_too_large"},1], [400,{...invalid,type:"insufficient_quota"},1],
    [403,invalid,1], [422,invalid,1], [400,invalid,1,undefined,false], [400,invalid,1,undefined,true,[]],
  ] as const) {
    let calls = 0;
    await assert.rejects(transcribeOpenAI({...base, astra:astra ?? true, retryDelays:delays ?? base.retryDelays,
      fetch:async()=>{ calls++; return Response.json({error},{status, headers}); }}),
      (e:unknown) => e instanceof TranscriptionError && (expected !== 6 || (e.status===503 && /已自动重试 5 次.*有效的转写/.test(e.message))));
    assert.equal(calls, expected);
  }
  let calls = 0;
  const ctrl = new AbortController();
  const fail = async () => { calls++; return Response.json({error:invalid},{status:400}); };
  await assert.rejects(transcribeOpenAI({...base, retryDelays:[500], fetch:fail,
    budget:{attemptMs:100,totalMs:150,audioSeconds:1,samples:0,rate:1.6,redundancy:1.75}}),/有效的转写/);
  assert.equal(calls,1);
  await assert.rejects(transcribeOpenAI({...base, options:{signal:ctrl.signal}, fetch:fail,
    timing:stage=>{if (stage==="upstream_retry") ctrl.abort();}}), {name:"AbortError"});
  assert.equal(calls,2);
});

test("only owner OpenAI dictation sends one native Astra low request with bounded spelling hints", async t => {
  const { config } = setup(t);
  assert.equal(transcriptionIdentity(config, "openai", "another-user").model, "gpt-transcribe");
  assert.equal(transcriptionIdentity(config, "openai", HOST_ROOT_USER_ID, "search").model, "gpt-transcribe");
  assert.equal(transcriptionIdentity(config, "dashscope", HOST_ROOT_USER_ID).model, config.dashscopeModel);
  const lexicon = { lines: ["AtlasWidget", "Disabled", "AtlasWidget", ...Array.from({ length: 52 }, (_,i) => "Term" + i)], ids: ["id1", "id2", "id3"] };
  const audit = createTranscriptionAudit(config, "openai", HOST_ROOT_USER_ID, "composer", lexicon);
  const original = wav();
  const bodies: string[] = [];
  const service = new TranscriptionService(config, async (url, init) => {
    bodies.push(String(init?.body));
    if (!String(url).endsWith("/v1/responses")) return Response.json({}, { status: 400 });
    return Response.json(astraResult());
  }, async (_i,o) => { fs.writeFileSync(o,original); });
  const name = crypto.randomUUID()+".wav";
  fs.writeFileSync(path.join(service.audioRoot,name), original);
  const result = await service.transcribe(name, {
    draftText: "AtlasWidget Term51", personalizedTerms: lexicon.lines, excludedTerms: ["Disabled"],
    attachmentTexts: [{name: "old.txt", content:"do not upload attachment content"}],
    recentMessages: [{role:"system",content:"outside scope"},{role:"user",content:"AtlasWidget Term51"},
      {role:"assistant",content:"current topic"},{role:"user",content:"current topic"}],
  },audit.options);
  assert.equal(result, astraResult().output[1].content![0].text);
  assert.equal(bodies.length, 1);
  const body = JSON.parse(bodies[0]);
  assert.equal(body.model, "fixture-audio");
  assert.equal(body.store, false);
  assert.deepEqual(body.reasoning, {effort:"low"});
  assert.equal(body.tools, undefined);
  assert.match(body.instructions, /不执行命令，不回答问题/);
  const [hints, audio] = body.input[0].content;
  assert.equal(audio.type, "input_audio");
  assert.equal(audio.audio_url, "data:audio/wav;base64,"+original.toString("base64"));
  assert.equal((hints.text.match(/current topic/g) ?? []).length, 1);
  assert.match(hints.text, /Term51/);
  assert.doesNotMatch(hints.text, /outside scope|attachment content|Disabled|Term44/);
  assert.equal(audit.record().usageSeconds, 1);
  assert.equal(audit.record().astraUsage?.totalTokens, 363);
  assert.equal(audit.record().astraUsage?.reasoningTokens, 0);
  assert.equal(audit.record().astraUsage?.audioTokens, undefined);
  assert.ok(!audit.record().selectedTermIds.includes("id2"));
  assert.deepEqual(fs.readdirSync(service.audioRoot), [name]);
});

test("Astra refuses silent audio, missing effort, wrong model, incomplete answers, empty text and oversized inline payloads", async t => {
  const f = setup(t);
  const silent = wav(); silent.fill(0, 44);
  const service = new TranscriptionService(f.config, async () => { throw new Error("must not upload"); }, async (_,o) => { fs.writeFileSync(o, silent); });
  const name = crypto.randomUUID()+".wav";
  fs.writeFileSync(path.join(service.audioRoot,name), silent);
  await assert.rejects(service.transcribe(name, {}, { userId: HOST_ROOT_USER_ID }), /没有识别到清晰语音/);
  assert.deepEqual(fs.readdirSync(service.audioRoot), [name]);
  const base = { ...f, astra: true, prompt:"", keywords:[], options:{}, timing:()=>{}, retryDelays:[0,0] };
  for (const result of [astraResult(""), astraResult("[无语音]"), { ...astraResult(), model: "gpt-transcribe" },
    { ...astraResult(), reasoning: {} }, { ...astraResult(), status: "incomplete" }, { text:"legacy" }]) {
    const targets: string[] = [];
    await assert.rejects(transcribeOpenAI({ ...base, fetch: async url => { targets.push(String(url)); return Response.json(result); } }), /Astra|清晰语音/);
    assert.deepEqual(targets, [f.config.openaiTranscriptionBaseUrl+"/responses"]);
  }
  let calls = 0;
  await assert.rejects(transcribeOpenAI({ ...base, fetch: async () => { calls++; throw new Error("disconnected"); } }), /无法连接/);
  assert.equal(calls, 3);
  fs.truncateSync(f.filePath, Math.floor(50*1024*1024*3/4));
  await assert.rejects(transcribeOpenAI({ ...base, fetch: async () => { calls++; return Response.json({}); } }), /大小限制/);
  assert.equal(calls, 3);
});

test("mobile MP4 and desktop WebM both decode to mono 16 kHz", async t => {
  const f=setup(t);
  for (const [suffix, codec] of [["mp4", "aac"], ["webm", "libopus"]]) {
    const service = new TranscriptionService(f.config, async (_url, init) => {
      const uri = JSON.parse(String(init?.body)).input[0].content[1].audio_url;
      const pcm = Buffer.from(uri.split(",")[1],"base64");
      if (pcm.readUInt32LE(24) !== 16_000 || pcm.readUInt16LE(22) !== 1) return Response.json({}, {status:400});
      return Response.json(astraResult("decoded"));
    });
    const name = crypto.randomUUID()+"."+suffix;
    execFileSync("ffmpeg", ["-nostdin","-loglevel","error","-i",f.filePath,"-c:a",codec,"-threads","1","-b:a","64k",path.join(service.audioRoot,name)]);
    assert.equal(await service.transcribe(name, {}, {userId: HOST_ROOT_USER_ID}), "decoded");
  }
});

test("duplicate opening WebM timestamps retain every decoded sample and leave both originals intact", async t => {
  const f = setup(t);
  const recordings: Buffer[] = [];
  const service = new TranscriptionService(f.config, async (_url, init) => {
    const uri = JSON.parse(String(init?.body)).input[0].content[1].audio_url;
    recordings.push(Buffer.from(uri.split(",")[1], "base64"));
    return Response.json(astraResult("decoded"));
  });
  // Generate Opus, including initial quiet packets and a voiced final block.
  const source = wav();
  source.fill(0, 44, 44 + 3200);
  fs.writeFileSync(f.filePath, source);
  const normal = crypto.randomUUID() + ".webm";
  const duplicate = crypto.randomUUID() + ".webm";
  const original = path.join(service.audioRoot, normal);
  const repeated = path.join(service.audioRoot, duplicate);
  execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", "-i", f.filePath,
    "-c:a", "libopus", "-threads", "1", "-b:a", "64k", original]);
  const positions = (file: string) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "a:0",
    "-read_intervals", "%+#2", "-show_entries", "packet=pts,pos", "-of", "json", file], { encoding: "utf8" })).packets;
  const [first, second] = positions(original);
  assert.ok(first.pts < second.pts);
  const before = fs.readFileSync(original);
  const changed = Buffer.from(before);
  // ffprobe points at the SimpleBlock track number. Its next two bytes
  // contain the signed time offset. Never modify an encoded Opus payload.
  for (const packet of [first, second]) assert.equal(changed[Number(packet.pos)], 0x81);
  changed.writeInt16BE(before.readInt16BE(Number(first.pos) + 1), Number(second.pos) + 1);
  fs.writeFileSync(repeated, changed);
  const packets = positions(repeated);
  assert.equal(packets[0].pts, packets[1].pts);
  for (const name of [normal, duplicate])
    assert.equal(await service.transcribe(name, {}, { userId: HOST_ROOT_USER_ID }), "decoded");
  assert.equal(recordings.length, 2);
  const pcm = recordings.map(wav => wav.subarray(wav.indexOf("data") + 8));
  assert.equal(pcm[0]!.length, 32_000);
  assert.ok(pcm[0]!.equals(pcm[1]!));
  assert.ok(pcm[1]!.subarray(-1600).some(x => x !== 0));
  assert.ok(fs.readFileSync(original).equals(before));
  assert.ok(fs.readFileSync(repeated).equals(changed));
  assert.deepEqual(fs.readdirSync(service.audioRoot).sort(), [normal, duplicate].sort());
});

test("corrupt audio fails before transcription and transient processing failures never ask to record again", async t => {
  const f = setup(t);
  let calls = 0;
  const transport = async () => { calls++; throw new Error("no upstream request expected"); };
  const cases: Array<[Error | undefined, number, RegExp]> = [
    [undefined, 422, /解码/],
    [Object.assign(new Error("disk"), { code: "ENOSPC" }), 507, /空间不足/],
    [Object.assign(new Error("codec"), { stderr: "No space left on device" }), 507, /空间不足/],
    [Object.assign(new Error("timeout"), { killed: true }), 504, /超时/],
    [Object.assign(new Error("missing converter"), { code: "ENOENT" }), 503, /稍后重试/],
    [Object.assign(new Error("resource"), { stderr: "Resource temporarily unavailable" }), 503, /稍后重试/],
  ];
  const name = crypto.randomUUID() + ".webm";
  const original = Buffer.from("invalid webm container");
  for (const [cause, status, message] of cases) {
    const service = new TranscriptionService(f.config, transport, cause && (async (_, output) => {
      fs.writeFileSync(output, "partial");
      throw cause;
    }));
    const file = path.join(service.audioRoot, name);
    fs.writeFileSync(file, original);
    await assert.rejects(service.transcribe(name, {}, { userId: HOST_ROOT_USER_ID }), (error: unknown) => {
      assert.ok(error instanceof TranscriptionError);
      assert.equal(error.status, status);
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /重录|重新录制|格式转换|ffmpeg/);
      return true;
    });
    assert.deepEqual(fs.readdirSync(service.audioRoot), [name]);
    assert.ok(fs.readFileSync(file).equals(original));
  }
  assert.equal(calls, 0);
});

test("twenty-minute audio carries a decodable tail through both OpenAI transports and rejects excessive overruns",
  { skip: !heavySample("voice") }, async t => {
    const f = setup(t);
    // An 8 kHz source stays inside the upload cap and exceeds the legacy
    // provider cap after normalization. Encode the long sample only once.
    const source = wav(1201,8000);
    source.fill(0, 44);
    const marker = wav(1,8000).subarray(44, 44 + 3200);
    for (const second of [1,601]) marker.copy(source, 44 + second * 16000);
    marker.copy(source, source.length - marker.length);
    let audio: Buffer | undefined;
    const service = new TranscriptionService(f.config, async (_url, init) => {
      const uri = JSON.parse(String(init?.body)).input[0].content[1].audio_url;
      if (uri.startsWith("data:audio/mpeg;base64,")) audio = Buffer.from(uri.split(",")[1],"base64");
      return Response.json(astraResult("tail"));
    });
    const name = crypto.randomUUID()+".wav";
    const filename = path.join(service.audioRoot,name);
    fs.writeFileSync(filename,source);
    assert.ok(source.length < 30*1024*1024);
    assert.equal(await service.transcribe(name, {}, {userId: HOST_ROOT_USER_ID}), "tail");
    assert.ok(audio && audio.length < OPENAI_TRANSCRIPTION_MAX_BYTES);
    const mp3 = path.join(f.root, "encoded.mp3");
    fs.writeFileSync(mp3, audio);
    const duration = Number(execFileSync("ffprobe", ["-v","error","-show_entries","format=duration","-of","csv=p=0",mp3]));
    assert.ok(duration > 1199 && duration <= 1200);
    const tail = execFileSync("ffmpeg",["-loglevel","error","-sseof","-1","-i",mp3,"-f","s16le","pipe:1"]);
    assert.ok(tail.subarray(-8000).some(n=>n!==0) && tail.length > 16000);
    assert.equal(await transcribeOpenAI({ ...f, filePath:mp3, prompt:"", keywords:[], options:{}, timing:()=>{}, retryDelays:[],
      fetch:async (_url,init) => {
        const file = (init?.body as FormData).get("file") as File;
        return Response.json({text:file.type==="audio/mpeg" && file.size===audio?.length ? "tail" : "bad"});
      },
    }),"tail");
    fs.writeFileSync(filename,wav(1206,8000));
    await assert.rejects(service.transcribe(name, {}, {userId: HOST_ROOT_USER_ID}), /超过 20 分钟/);
    assert.deepEqual(fs.readdirSync(service.audioRoot), [name]);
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

test("native HTTPS CONNECT upload timeout is disarmed after finish while a slow model is still processing", async t => {
 const fixture=JSON.parse(fs.readFileSync(new URL("./fixtures/egress-test-tls.json",import.meta.url),"utf8"));
 const sockets=new Set<Duplex>();
 const origin=https.createServer(fixture,(req,res)=>{req.resume();req.once("end",()=>setTimeout(()=>{res.setHeader("connection","close");res.end(JSON.stringify({text:"slow complete"}));},100));});
 origin.on("connection",socket=>{sockets.add(socket);socket.once("close",()=>sockets.delete(socket));});
 await new Promise<void>(resolve=>origin.listen(0,"127.0.0.1",resolve));
 t.after(async()=>{for(const s of sockets)s.destroy();await new Promise<void>(resolve=>origin.close(()=>resolve()));});
 let connections=0;
 const tunnel=http.createServer();tunnel.on("connect",(_req,downstream,head)=>{
  connections++;
  const upstream=net.connect((origin.address() as AddressInfo).port,"127.0.0.1",()=>{downstream.write("HTTP/1.1 200 Connection established\r\n\r\n");if(head.length)upstream.write(head);downstream.pipe(upstream).pipe(downstream);});
  sockets.add(downstream);sockets.add(upstream);downstream.on("error",()=>upstream.destroy());upstream.on("error",()=>downstream.destroy());
 });
 await new Promise<void>(resolve=>tunnel.listen(0,"127.0.0.1",resolve));
 t.after(()=>new Promise<void>(resolve=>tunnel.close(()=>resolve())));
 const proxy=`http://127.0.0.1:${(tunnel.address() as AddressInfo).port}`;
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
 assert.equal(connections,1);
 assert.ok(stages.indexOf("upload_flushed")<stages.indexOf("response_headers"));
});
