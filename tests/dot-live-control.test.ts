import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DotCall } from '../server/dot-live.js';
import { CONVERSATION_VOICE_INTERRUPTION_INSTRUCTIONS } from '../server/conversation-voice.js';
import { VoiceTranscripts } from '../server/voice-transcripts.js';
import { VoiceRecovery } from '../src/voice-recovery.js';
import { getEncoding } from 'js-tiktoken';

// One independent reference tokenizer per test process. Do not verify the
// application's token limit using its own truncation implementation.
let reference: ReturnType<typeof getEncoding> | undefined;
const countTokens = (text: string) => (reference ??= getEncoding('o200k_base')).encode(text).length;

const calls:any[]=[];test.afterEach(()=>{for(const c of calls.splice(0)){c.ended=true;clearInterval(c.outputTimer);clearInterval(c.inputTimer);clearTimeout(c.textTimer);for(const t of c.delegationTimers)clearTimeout(t);}});
function fixture() {
  const browser=new EventEmitter(),sent:any[]=[],upstream:any[]=[],records:any[]=[],writes:any[]=[];
  const scope={playback:()=>{},fragment:()=>true,record:(...v:any[])=>records.push(v),event:()=>{},checkpoint:()=>({}),spokenResult:()=>undefined,callTable:'calls'};
  const gateway={scope:()=>scope,store:{sql:{prepare:()=>({run:(...v:any[])=>writes.push(v)})}},allCalls:new Set(),limits:{maxDurationMs:1200000}};
  const call=new DotCall(gateway as any,{} as any,browser as any),c=call as any;calls.push(c);
  let closed=false,startCount=0;
  const ws=new EventEmitter() as any;ws.readyState=1;ws.send=(e:string)=>upstream.push(JSON.parse(e));
  ws.close=()=>{closed=true;ws.readyState=3;ws.emit('close');};ws.terminate=ws.close;
  Object.assign(c,{upstream:ws,callId:'old',started:true,upstreamGeneration:1});
  call.send=e=>sent.push(e);call.up=e=>upstream.push(e);
  call.start=async()=>{assert.ok(closed,'old transport must be closed before replacement');startCount++;Object.assign(c,{callId:'new',upstreamGeneration:2});c.event({type:'session.started'});};
  return {call,c,sent,records,writes,upstream,ws,startCount:()=>startCount,receive:(m:any)=>browser.emit('message',JSON.stringify(m)),event:(e:any)=>c.event(e),finish:()=>c.event({type:'session.closed',usage:{}})};
}

test('prepared dialogue instructions stay on ordinary interruptions without replacing Dot or stop behavior',()=>{
 const ordinary=fixture(),dot=fixture(),stopped=fixture();
 ordinary.c.scope.dot=false;dot.c.scope.dot=true;stopped.c.scope.dot=false;
 for(const f of [ordinary,dot])f.receive({type:'interrupt',recoveryId:1,reason:'interruption'});
 stopped.receive({type:'interrupt',recoveryId:1,reason:'stop_audio'});
 const instruction=(f:ReturnType<typeof fixture>)=>f.upstream.find(e=>e.type==='session.instructions.append').content;
 assert.equal(instruction(ordinary),CONVERSATION_VOICE_INTERRUPTION_INSTRUCTIONS);
 assert.ok(countTokens(instruction(ordinary))<=480);
 assert.doesNotMatch(instruction(dot),/prepared documents/);
 assert.match(instruction(dot),/application receipt/);
 assert.match(instruction(stopped),/Listen for a new request/);
 assert.doesNotMatch(instruction(stopped),/prepared question/);
 for(const f of [ordinary,dot,stopped]){
  assert.equal(f.upstream.filter(e=>e.type==='session.output_audio.fixture.play').length,1);
  assert.equal(f.c.suppressed,true);assert.equal(f.c.inputHeld,true);
  assert.equal(f.startCount(),0,'instruction selection must not replace the physical call');
 }
});

test('stop fences the stream immediately, but only new credible speech opens the verified boundary',()=>{
  const f=fixture();f.receive({type:'interrupt',recoveryId:1,reason:'stop_audio'});
  const fence=f.c.fence;assert.ok(fence);assert.ok(f.upstream.some(e=>e.type==='session.output_audio.fixture.play'));
  f.event({type:'session.output_audio.delta',delta:Buffer.from('old').toString('base64')});
  f.event({type:'session.input_transcript.delta',event_id:'late',delta:'old words',start_ms:0,end_ms:200});
  f.event({type:'session.instructions.appended',client_event_id:fence.instructionId});
  assert.equal(f.sent.filter(e=>e.type==='playback_ready'||e.type==='audio').length,0);
  f.event({type:'session.output_audio.fixture.played',client_event_id:fence.fixtureId});
  f.event({type:'session.output_audio.delta',delta:Buffer.concat([Buffer.from('old late'),fence.marker.subarray(0,400)]).toString('base64')});
  f.event({type:'session.output_audio.delta',delta:Buffer.concat([fence.marker.subarray(400),Buffer.from('unrequested')]).toString('base64')});
  assert.equal(f.sent.filter(e=>e.type==='playback_ready'||e.type==='audio').length,0);
  f.receive({type:'speech',callId:'old',active:true});
  assert.equal(f.sent.filter(e=>e.type==='playback_ready').length,1);
  assert.equal(f.upstream.filter(e=>e.type==='session.output_audio.fixture.play').length,1,'do not erase the new answer at utterance-end');
  f.event({type:'session.output_audio.delta',delta:Buffer.from('fresh').toString('base64')});
  assert.deepEqual(f.sent.filter(e=>e.type==='audio').map(e=>[Buffer.from(e.delta,'base64').toString(),e.callId,e.recoveryId]),[['fresh','old',1]]);
  assert.equal(f.startCount(),0);assert.ok(f.upstream.every(e=>e.type!=='session.close'));
});
test('duplicate invalidations close once; stale playback receipts cannot mark new audio played',async()=>{
  const f=fixture();f.receive({type:'resync',recoveryId:1,reason:'transport_lost'});f.receive({type:'resync',recoveryId:1,reason:'transport_lost'});
  assert.equal(f.upstream.filter(e=>e.type==='session.close').length,1);
  f.receive({type:'played',callId:'old',recoveryId:0,seq:999});assert.equal(f.c.played,0);
  f.finish();await new Promise(r=>setImmediate(r));f.receive({type:'resume_audio',recoveryId:1});
  f.event({type:'session.output_audio.delta',delta:'fresh'});
  f.receive({type:'played',callId:'old',recoveryId:1,seq:1});assert.equal(f.c.played,0);
  f.receive({type:'played',callId:'new',recoveryId:1,seq:1});assert.equal(f.c.played,1);
});
test('ordinary input fragments do not clear audio, rotate, or append resume commands',()=>{
  const f=fixture();for(const delta of ['Hello',' there'])f.event({type:'session.input_transcript.delta',delta});
  assert.deepEqual(f.upstream,[]);assert.equal(f.sent.filter(e=>e.type==='clear_audio').length,0);clearTimeout(f.c.textTimer);
});
for (const reason of ['interruption', 'output_congestion', 'transport_delay', 'capture_delay', undefined, 'unknown']) {
  test(`old resync ${reason} stops with a refresh instruction instead of rebuilding the upstream`, async () => {
    const f=fixture(); let closed=''; f.call.close=async reason=>{closed=reason;};
    f.receive({type:'resync',recoveryId:1,reason});
    assert.equal(closed,'client_protocol_mismatch');
    assert.ok(f.sent.some(e=>e.code==='client_protocol_mismatch'&&/刷新/.test(e.message)));
    assert.equal(f.upstream.filter(e=>e.type==='session.close').length,0);
    assert.equal(f.c.recoveryTimes.length,0);
  });
}
test('pending delegation survives physical recovery without early acceptance or cancellation',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'], now:Date.now()});
  const f=fixture();let delegates=0;f.c.scope.delegate=async()=>{delegates++;return {mode:'queued_next_turn'};};
  f.event({type:'session.delegation.created',delegation:{id:'old-task'}});
  assert.equal(f.c.delegationTimers.size,1);assert.ok(!f.upstream.some(e=>String(e.content).includes('交由')));
  f.receive({type:'resync',recoveryId:1,reason:'transport_lost'});assert.equal(f.c.delegationTimers.size,1);
  f.finish();await new Promise(r=>setImmediate(r));f.receive({type:'resume_audio',recoveryId:1});
  t.mock.timers.tick(1300);await f.c.delegating;assert.equal(delegates,0,'a stalled microphone must not be mistaken for a finished request');
  f.receive({type:'audio',callId:'new',recoveryId:1,captureSeq:0,audio:'AAAAAA=='});
  t.mock.timers.tick(499);await f.c.delegating;assert.equal(delegates,0);
  t.mock.timers.tick(1);await f.c.delegating;assert.equal(delegates,1);
  assert.ok(f.upstream.every(e=>!String(e.type).includes('cancel')));
});
test('timestamped overlapping fragments are grouped in event order, not fixed role order',()=>{
  const saved:any[]=[],t=new VoiceTranscripts(s=>saved.push(s)),birth=Date.UTC(2026,0,1);
  t.add('assistant',{event_id:'a',delta:'Old answer',start_ms:100,end_ms:400},'one',birth);
  t.add('user',{event_id:'b',delta:'New ',start_ms:300,end_ms:500},'one',birth);
  t.add('user',{event_id:'c',delta:'request',start_ms:510,end_ms:700},'one',birth);
  t.add('assistant',{event_id:'d',delta:'Late but earlier',start_ms:0,end_ms:50},'one',birth,true);
  t.flush();assert.deepEqual(saved.map(s=>[s.role,s.text]),[['assistant','Late but earlier'],['assistant','Old answer'],['user','New request']]);
  assert.equal(saved[2].createdAt,'2026-01-01T00:00:00.300Z');assert.equal(saved[0].withheld,true);
  t.add('user',{event_id:'late',delta:'earlier user',start_ms:60,end_ms:80},'one',birth);t.flush();assert.equal(saved[3].createdAt,'2026-01-01T00:00:00.060Z');assert.equal(saved[3].source,saved[2].source);
  t.add('user',{event_id:'b',delta:'New ',start_ms:300,end_ms:500},'two',birth+10000);t.flush();assert.notEqual(saved[4].source,saved[2].source);
});
for(const stall of [2,5,10])test(`browser retains complete correction through ${stall}s recovery and rejects late binds`,()=>{
  const sent:any[]=[],issues:string[]=[],c=new VoiceRecovery(e=>sent.push(e),e=>issues.push(e));c.bind('old',0);
  c.activity(true,0,0);c.capture({seq:1,at:0,audio:'start'},.1);c.invalidate(1,'transport_lost',.1,0);
  for(let i=2;i<stall*10;i++)c.capture({seq:i,at:i/10,audio:`part${i}`},i/10);
  c.recoveryReady(1);assert.equal(sent.filter(e=>e.type==='resume_audio').length,1);
  c.activity(false,stall,0);assert.equal(sent.filter(e=>e.type==='resume_audio').length,1);
  assert.equal(c.bind('old',0),false);assert.equal(c.bind('old',1),false);assert.equal(c.bind('fresh',1),true);
  for(let i=0;i<stall*10+10;i++)c.drain(stall+3+i/10);
  const audio=sent.filter(e=>e.type==='audio');assert.equal(audio[0].audio,'start');assert.equal(new Set(audio.map(e=>e.captureSeq)).size,audio.length);
  assert.ok(audio.every(e=>e.callId==='fresh'&&e.recoveryId===1));assert.equal(issues.length,1);
});
test('ordinary stopped output still sends a 60 second utterance once without 20 second overflow',()=>{
  const sent:any[]=[],issues:string[]=[],c=new VoiceRecovery(e=>sent.push(e),e=>issues.push(e));c.bind('old',0);
  c.invalidate(1,'stop_audio',1,0);c.activity(true,2,2);
  for(let i=0;i<600;i++){c.capture({seq:i,at:2+i/10,audio:'x'},2+i/10);c.drain(2+i/10);}
  c.activity(false,62,2);for(let i=0;i<5;i++)c.drain(62+i/10);
  const audio=sent.filter(e=>e.type==='audio');assert.equal(audio.length,600);assert.equal(new Set(audio.map(e=>e.captureSeq)).size,600);assert.equal(issues.length,0);
  assert.equal(sent.filter(e=>e.type==='resync'||e.type==='resume_audio').length,0);
  assert.equal(sent.at(-1).active,false);
});
test('events from a physically replaced socket and old async callback are ignored',async()=>{
  const f=fixture();let resolve:any,executed=0;f.c.scope.delegate=()=>{executed++;return new Promise(r=>resolve=r);};
  f.event({type:'session.delegation.created',delegation:{id:'already-started'}});
  await new Promise(r=>setTimeout(r,1400));assert.equal(executed,1);
  f.receive({type:'resync',recoveryId:1,reason:'transport_lost'});f.finish();await new Promise(r=>setImmediate(r));f.receive({type:'resume_audio',recoveryId:1});
  resolve({mode:'accepted',message:'old result'});await new Promise(r=>setImmediate(r));
  const n=f.sent.length;f.c.event({type:'session.output_audio.delta',delta:'old physical PCM'},1);f.c.event({type:'session.input_transcript.delta',delta:'old physical caption'},1);f.c.event({type:'session.closed'},1);
  assert.equal(f.sent.length,n);assert.ok(f.sent.filter(e=>e.type==='execution').every(e=>!String(e.message).includes('old result')));assert.equal(f.c.callId,'new');
});
test('recovery input is paced in real time and long waiting silence does not overflow the saved utterance',()=>{
 const sent:any[]=[],c=new VoiceRecovery(e=>sent.push(e),()=>{});c.bind('old',0);c.activity(true,0,0);c.capture({seq:1,at:0,audio:'first'},0);c.invalidate(1,'transport_lost',.1,0);
 for(let i=2;i<=10;i++)c.capture({seq:i,at:i/10,audio:'part'},i/10);c.activity(false,2,0);
 for(let i=30;i<300;i++)c.capture({seq:i,at:i/10,audio:'silence'},i/10);assert.equal(c.bufferedFrames,10);
 c.recoveryReady(1);assert.equal(c.bind('new',1),true);c.drain(31);assert.equal(sent.filter(e=>e.type==='audio').length,1);for(let i=0;i<9;i++)c.drain(31+(i+1)/10);assert.equal(sent.filter(e=>e.type==='audio').length,10);
});

test('marker without played and stale marker after a second stop never releases stale audio',()=>{
 const f=fixture();f.receive({type:'interrupt',recoveryId:1,reason:'interruption'});f.c.continueOutput();const first=f.c.fence;
 f.event({type:'session.instructions.appended',client_event_id:first.instructionId});
 f.event({type:'session.output_audio.delta',delta:Buffer.concat([first.marker,Buffer.from('fresh-but-not-yet-approved')]).toString('base64')});
 assert.equal(f.sent.filter(e=>e.type==='audio').length,0);
 f.receive({type:'interrupt',recoveryId:2,reason:'stop_audio'});
 f.event({type:'session.output_audio.fixture.played',client_event_id:first.fixtureId});
 assert.equal(f.sent.filter(e=>e.type==='playback_ready'||e.type==='audio').length,0);assert.equal(f.c.inputHeld,false);
 assert.equal(f.c.waitForSpeech,true);assert.equal(f.startCount(),0);
});
test('microphone frames are retained only during the short fixture window, not a whole utterance',()=>{
 const f=fixture();f.receive({type:'audio',callId:'old',recoveryId:0,captureSeq:1,audio:'AAAAAA=='});
 assert.ok(f.upstream.some(e=>e.type==='session.input_audio.append'));
 f.receive({type:'speech',callId:'old',active:true});f.receive({type:'interrupt',recoveryId:1,reason:'interruption'});const gate=f.c.fence;
 const before=f.upstream.filter(e=>e.type==='session.input_audio.append').length;
 for(let i=2;i<5;i++)f.receive({type:'audio',callId:'old',recoveryId:1,captureSeq:i,audio:'AAAAAA=='});
 assert.equal(f.upstream.filter(e=>e.type==='session.input_audio.append').length,before);assert.equal(f.c.inputFrames.length,3);
 f.event({type:'session.output_audio.fixture.played',client_event_id:gate.fixtureId});assert.equal(f.c.inputHeld,false);
 f.event({type:'session.output_audio.delta',delta:Buffer.concat([gate.marker,Buffer.from('new answer')]).toString('base64')});
 assert.equal(f.sent.filter(e=>e.type==='playback_ready').length,1,'marker works while the caller is still speaking');
 for(let i=0;i<3;i++)f.c.drainInput();assert.equal(f.upstream.filter(e=>e.type==='session.input_audio.append').length,before+3);
 f.receive({type:'speech',callId:'old',active:false,endCaptureSeq:4});f.c.continueOutput();
 assert.equal(f.upstream.filter(e=>e.type==='session.output_audio.fixture.play').length,1);
});
test('delegation waits for the captured utterance end, not an empty never-ending silence stream',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'], now:Date.now()});
 const f=fixture();let n=0;f.c.scope.delegate=async()=>{n++;return {mode:'queued_next_turn'};};
 f.c.inputHeld=true;for(let i=1;i<=8;i++)f.receive({type:'audio',callId:'old',recoveryId:0,captureSeq:i,audio:'AAAAAA=='});
 f.receive({type:'speech',callId:'old',active:false,endCaptureSeq:4});f.c.speechChangedAt=0;f.event({type:'session.delegation.created',delegation:{id:'watermark'}});
 t.mock.timers.tick(1300);await f.c.delegating;assert.equal(n,0);
 f.c.inputHeld=false;for(let i=0;i<4;i++)f.c.drainInput();f.c.lastAudioAt=Date.now();
 t.mock.timers.tick(499);await f.c.delegating;assert.equal(n,0);
 t.mock.timers.tick(1);await f.c.delegating;assert.equal(n,1);assert.equal(f.c.inputFrames.length,4);
});

test('repeated marker holds recover pacing during verified trailing silence without dropping speech or bursting',t=>{
 t.mock.timers.enable({apis:['Date'],now:1000000});
 const f=fixture(),silence=Buffer.alloc(4800).toString('base64'),speech=Buffer.alloc(4800);for(let i=0;i<speech.length;i+=2)speech.writeInt16LE(2000,i);
 let seq=0;
 for(let round=0;round<15;round++){
  f.receive({type:'speech',callId:'old',active:true});f.c.inputHeld=true;
  for(let i=0;i<10;i++){t.mock.timers.tick(100);f.receive({type:'audio',callId:'old',recoveryId:0,captureSeq:++seq,audio:speech.toString('base64')});if(i===3)f.c.inputHeld=false;f.c.drainInput();}
  f.receive({type:'speech',callId:'old',active:false,endCaptureSeq:seq});
  for(let i=0;i<20;i++){
   t.mock.timers.tick(100);const n=f.upstream.filter(e=>e.type==='session.input_audio.append').length;
   f.receive({type:'audio',callId:'old',recoveryId:0,captureSeq:++seq,audio:silence});f.c.drainInput();
   assert.ok(f.upstream.filter(e=>e.type==='session.input_audio.append').length-n<=1,'no input-rate burst');
  }
  assert.ok(f.c.inputFrames.length<=2,'silence cannot lock in accumulated fixture delay');
 }
 assert.equal(f.upstream.filter(e=>e.audio===speech.toString('base64')).length,150,'every spoken frame exactly once');
 assert.ok(f.c.trimmedSilenceFrames>0);
});
test('quiet or nonquiet frames within the captured utterance and its tail are preserved',()=>{
 const f=fixture();f.c.inputHeld=true;
 const send=(seq:number,audio=Buffer.alloc(4800).toString('base64'))=>f.receive({type:'audio',callId:'old',recoveryId:0,captureSeq:seq,audio});
 f.receive({type:'speech',callId:'old',active:true});for(let i=0;i<20;i++)send(i);
 f.receive({type:'speech',callId:'old',active:false,endCaptureSeq:19});for(let i=20;i<23;i++)send(i);
 assert.equal(f.c.inputFrames.length,23);
 send(23,Buffer.alloc(4800,99).toString('base64'));assert.equal(f.c.inputFrames.length,24,'never discard nonquiet tail based only on VAD');
 send(24);assert.equal(f.c.inputFrames.length,24,'only surplus quiet tail can be omitted');
});

test('background context waits for captured speech, transcript and reply without consuming its watermark',()=>{
 const f=fixture(),now=Date.now();
 f.c.gateway.store.db={getSession:()=>({})};
 f.c.scope.reconcile=()=>{};
 f.c.scope.events=(after:number)=>after<1?[{seq:1,kind:'message_assistant',content:JSON.stringify({content:'Original Agent image result: red',historical:false})}]:[];
 Object.assign(f.c,{speechActive:false,speechChangedAt:now-10000,lastInput:now,speechEndSeq:20,lastForwardedSeq:10});
 f.c.tick();assert.equal(f.c.lastSeq,0,'queued speech must reach upstream before background updates');
 f.c.lastForwardedSeq=20;f.c.speechChangedAt=now-1800;f.c.tick();assert.equal(f.c.lastSeq,0,'brief pause is not the end of a long request');
 f.c.speechChangedAt=now-10000;f.c.latestInputAt=now;f.c.tick();assert.equal(f.c.lastSeq,0,'late input transcript still belongs to current turn');
 f.c.latestInputAt=now-10000;f.c.latestOutputAt=now;f.c.tick();assert.equal(f.c.lastSeq,0,'do not inject another result into a spoken reply');
 f.c.latestOutputAt=now-10000;f.c.inputHeld=true;f.c.tick();assert.equal(f.c.lastSeq,0,'append events are invalid during a media fixture');
 f.c.inputHeld=false;f.c.tick();assert.equal(f.c.lastSeq,1);
 f.c.tick();assert.equal(f.upstream.filter(e=>e.type==='session.thinking.append').length,1,'quiet updates still arrive once');
});

test('long multilingual background context fits the Live append budget and retains its source kind',()=>{
 const f=fixture();f.c.gateway.store.db={getSession:()=>({})};f.c.scope.reconcile=()=>{};
 f.c.scope.events=()=>[{seq:1,kind:'message_assistant',content:JSON.stringify({sourceId:'owned-result',content:'后台图片说明与中文结果。'.repeat(400)})}];
 f.c.tick();const sent=f.upstream.filter(e=>e.type==='session.thinking.append');assert.equal(sent.length,1);
 assert.ok(countTokens(sent[0].content)<=480);
 assert.match(sent[0].content,/message_assistant/);assert.match(sent[0].content,/owned-result/);
});

test('verified voice result speaks once for its original delegation after a duplicate, with all quiet guards intact',async()=>{
 const f=fixture();f.c.gateway.store.db={getSession:()=>({})};f.c.scope.reconcile=()=>{};
 f.c.scope.delegate=async(id:string)=>({mode:id==='original'?'queued_next_turn':'no_new_input'});
 f.event({type:'session.delegation.created',delegation:{id:'original'}});
 f.event({type:'session.delegation.created',delegation:{id:'duplicate'}});
 await new Promise(r=>setTimeout(r,1450));
 assert.deepEqual(f.upstream.filter(e=>['session.thinking.append','session.commentary.append'].includes(e.type)).map(e=>[e.type,e.delegation_id]),[['session.commentary.append','original'],['session.thinking.append','duplicate']]);
 f.upstream.length=0;
 f.c.scope.events=(after:number)=>after<1?[{seq:1,kind:'message_assistant',source_id:'result',content:JSON.stringify({historical:false,content:'verified'})}]:[];
 f.c.scope.spokenResult=(id:string)=>id==='result'?{delegationId:'original',content:'ORCHID-73 '+('已核实的文件结果。'.repeat(400))}:undefined;
 for(const flag of ['speechActive','inputHeld','localBlocked','waitForSpeech','retiring','rotating']){
  f.c[flag]=true;f.c.tick();assert.equal(f.c.lastSeq,0,flag);assert.equal(f.upstream.length,0);f.c[flag]=false;
 }
 f.c.queuedDelegations.add('pending-correction');f.c.tick();assert.equal(f.c.lastSeq,0,'resolve a new delegation before deciding whether an older result is current');f.c.queuedDelegations.clear();
 f.c.speechEndSeq=20;f.c.lastForwardedSeq=10;f.c.tick();assert.equal(f.c.lastSeq,0);
 f.c.lastForwardedSeq=20;
 for(const key of ['speechChangedAt','latestInputAt','latestOutputAt']){f.c[key]=Date.now();f.c.tick();assert.equal(f.c.lastSeq,0,key);f.c[key]=0;}
 f.c.tick();f.c.tick();
 const spoken=f.upstream.filter(e=>e.type==='session.commentary.append');assert.equal(spoken.length,1);assert.equal(spoken[0].delegation_id,'original');
 assert.match(spoken[0].content,/ORCHID-73/);assert.ok(countTokens(spoken[0].content)<=480);
 assert.equal(f.upstream.filter(e=>e.type==='session.thinking.append').length,0);
});
test('a rejected prepared-context lookup returns a direct reply cue rather than a false work receipt',async()=>{
 const f=fixture();f.c.scope.delegate=async()=>({mode:'prepared_context',message:'已准备本会话接续资料，可直接回顾。'});
 f.event({type:'session.delegation.created',delegation:{id:'recall'}});
 await new Promise(r=>setTimeout(r,1450));
 const reply=f.upstream.find(e=>e.type==='session.commentary.append');assert.equal(reply?.delegation_id,'recall');
 assert.match(reply.content,/No backend request was sent/);assert.doesNotMatch(reply.content,/still pending/);
 assert.equal(f.sent.find(e=>e.type==='execution'&&e.mode==='prepared_context')?.message,'已准备本会话接续资料，可直接回顾。');
});
test('caller no-work rejection continues direct dialogue without a false queue receipt and stays quiet when muted',async()=>{
 const open=fixture(),muted=fixture();muted.c.muted=true;
 for(const f of [open,muted]){f.c.scope.delegate=async()=>({mode:'conversation_only',message:'当前要求不创建后台工作，继续直接对话；已有任务不受影响。'});f.event({type:'session.delegation.created',delegation:{id:'conversation-only'}});}
 await new Promise(r=>setTimeout(r,1450));
 const reply=open.upstream.find(e=>e.type==='session.commentary.append');assert.equal(reply?.delegation_id,'conversation-only');assert.match(reply.content,/No backend request was sent/);assert.match(reply.content,/Existing accepted work is unaffected/);assert.doesNotMatch(reply.content,/Application receipt only/);assert.ok(countTokens(reply.content)<=480);
 assert.ok(open.sent.some(e=>e.type==='execution'&&e.mode==='conversation_only'));assert.equal(muted.upstream.filter(e=>e.type==='session.commentary.append').length,0);assert.ok(muted.upstream.some(e=>e.type==='session.thinking.append'));
});
test('results from a previous physical session use general context, while progress and legacy data stay quiet',()=>{
 const f=fixture();f.c.gateway.store.db={getSession:()=>({})};f.c.scope.reconcile=()=>{};
 f.c.delegationGenerations.set('old-request',0);f.c.delegation='unrelated-latest';
 const events=[{seq:1,kind:'message_assistant',source_id:'result',content:JSON.stringify({historical:false})},{seq:2,kind:'message_assistant',source_id:'stale',content:JSON.stringify({historical:true})},{seq:3,kind:'job_state',source_id:'progress',content:JSON.stringify({historical:false,status:'running'})},{seq:4,kind:'message_assistant',source_id:'legacy',content:'unverified legacy data'}];
 f.c.scope.events=(after:number)=>events.filter(e=>e.seq>after);
 f.c.scope.spokenResult=(id:string)=>id==='result'?{delegationId:'old-request',content:'Verified current result'}:undefined;
 f.c.tick();f.c.tick();
 const spoken=f.upstream.filter(e=>e.type==='session.commentary.append');assert.equal(spoken.length,1);assert.equal(spoken[0].delegation_id,null);
 const quiet=f.upstream.filter(e=>e.type==='session.thinking.append');assert.equal(quiet.length,2);assert.ok(quiet.every(e=>e.delegation_id===null));
});

test('pending backend work does not time out the silent caller before returning its result',()=>{
 const f=fixture();f.c.lastInput=Date.now()-130000;f.c.scope.hasPendingVoiceWork=()=>true;let closed='';f.call.close=async r=>{closed=r;};
 f.c.scope.reconcile=()=>{};f.c.scope.events=()=>[];f.c.gateway.store.db={getSession:()=>true};f.c.tick();assert.equal(closed,'');
 f.c.scope.hasPendingVoiceWork=()=>false;f.c.tick();assert.equal(closed,'idle_timeout');
});

test('a technical playback delay permits continuation without pretending the caller requested silence',()=>{
 const f=fixture();f.receive({type:'interrupt',recoveryId:1,reason:'output_age'});
 const instruction=f.upstream.find(e=>e.type==='session.instructions.append').content;
 assert.match(instruction,/not a request from the caller to stop/);assert.match(instruction,/resume the unfinished thought/);
 assert.equal(f.c.waitForSpeech,false);const fence=f.c.fence;
 f.event({type:'session.output_audio.fixture.played',client_event_id:fence.fixtureId});
 f.event({type:'session.output_audio.delta',delta:Buffer.concat([fence.marker,Buffer.from('continuation')]).toString('base64')});
 assert.equal(f.sent.filter(e=>e.type==='playback_ready').length,1);assert.ok(f.sent.some(e=>e.type==='audio'));
});

function openProvisional(f:ReturnType<typeof fixture>){
 const active=f.c.speechActive;f.c.speechActive=true;f.c.speechEndSeq=0;f.c.lastForwardedSeq=0;
 f.receive({type:'barge_candidate',callId:'old',recoveryId:0});f.receive({type:'interrupt',recoveryId:1,reason:'speech_candidate'});
 const fence=f.c.fence;f.event({type:'session.output_audio.fixture.played',client_event_id:fence.fixtureId});
 f.event({type:'session.output_audio.delta',delta:fence.marker.toString('base64')});
 f.c.speechActive=active;
}
test('the final captured frame starts recovery immediately without a later output poll or an input burst',()=>{
 const f=fixture();f.receive({type:'speech',callId:'old',active:true});
 f.receive({type:'audio',callId:'old',recoveryId:0,captureSeq:0,audio:'AAAAAA=='});
 f.receive({type:'barge_candidate',callId:'old',recoveryId:0});f.receive({type:'interrupt',recoveryId:1,reason:'speech_candidate'});
 for(const seq of [1,2])f.receive({type:'audio',callId:'old',recoveryId:1,captureSeq:seq,audio:'AAAAAA=='});
 const first=f.c.fence;
 f.event({type:'session.output_audio.fixture.played',client_event_id:first.fixtureId});
 f.event({type:'session.output_audio.delta',delta:first.marker.toString('base64')});
 f.receive({type:'speech',callId:'old',active:false,endCaptureSeq:2});
 assert.equal(f.c.fence,first);f.c.drainInput();assert.equal(f.c.fence,first);
 assert.equal(f.upstream.filter(e=>e.type==='session.input_audio.append').length,2);
 f.c.drainInput();assert.notEqual(f.c.fence,first,'the completed watermark advances the gate immediately');
 assert.equal(f.upstream.filter(e=>e.type==='session.input_audio.append').length,3);
 assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,0);
 assert.equal(f.sent.filter(e=>e.type==='playback_ready').length,0);
});
for(const last of ['marker','played','speech-end'])test(`provisional recovery advances when ${last} is the final confirmed prerequisite`,()=>{
 const f=fixture();f.receive({type:'speech',callId:'old',active:true});
 f.receive({type:'audio',callId:'old',recoveryId:0,captureSeq:0,audio:'AAAAAA=='});
 f.receive({type:'barge_candidate',callId:'old',recoveryId:0});f.receive({type:'interrupt',recoveryId:1,reason:'speech_candidate'});
 const first=f.c.fence,events={marker:()=>f.event({type:'session.output_audio.delta',delta:Buffer.concat([first.marker,Buffer.from('withheld-old-audio')]).toString('base64')}),played:()=>f.event({type:'session.output_audio.fixture.played',client_event_id:first.fixtureId}),'speech-end':()=>f.receive({type:'speech',callId:'old',active:false,endCaptureSeq:0})};
 for(const key of ['marker','played','speech-end'].filter(k=>k!==last)){events[key as keyof typeof events]();assert.equal(f.c.fence,first);}
 events[last as keyof typeof events]();assert.notEqual(f.c.fence,first);
 assert.equal(f.upstream.filter(e=>e.type==='session.output_audio.fixture.play').length,2);
 assert.equal(f.upstream.filter(e=>e.type==='session.instructions.append').length,1);
 assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,0);
 assert.equal(f.sent.filter(e=>e.type==='audio'||e.type==='playback_ready').length,0);
});
test('an absent caller-end watermark cannot resume a provisional interruption',()=>{
 const f=fixture();f.receive({type:'barge_candidate',callId:'old',recoveryId:0});f.receive({type:'interrupt',recoveryId:1,reason:'speech_candidate'});
 const first=f.c.fence;f.event({type:'session.output_audio.fixture.played',client_event_id:first.fixtureId});f.event({type:'session.output_audio.delta',delta:first.marker.toString('base64')});
 f.c.continueOutput();assert.equal(f.c.fence,first);assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,0);
});
test('a transcribed acknowledgment remains an acknowledgment after delayed transport and processing',()=>{
 const f=fixture();openProvisional(f);f.c.bargeInputText='Mm';f.c.bargeStartedAt=Date.now()-5000;f.c.continueOutput();
 assert.equal(f.c.bargeMode,'ack');const last=f.c.fence;
 f.event({type:'session.output_audio.fixture.played',client_event_id:last.fixtureId});f.event({type:'session.output_audio.delta',delta:last.marker.toString('base64')});
 const cue=f.upstream.find(e=>e.type==='session.commentary.append').content;
 assert.match(cue,/Continue YOUR unfinished sentence/);assert.match(cue,/do not mirror the acknowledgment/);
 assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,1);
});
test('provisional interruption holds all output through input drain and then opens a new verified boundary',()=>{
 const f=fixture();f.c.speechActive=true;openProvisional(f);
 f.event({type:'session.input_transcript.delta',delta:'Please say green'});
 assert.equal(f.sent.filter(e=>e.type==='playback_ready').length,0);
 f.event({type:'session.output_audio.delta',delta:Buffer.from('old late words').toString('base64')});assert.equal(f.sent.filter(e=>e.type==='audio').length,0);
 f.c.speechActive=false;f.c.speechEndSeq=10;f.c.lastForwardedSeq=9;f.c.continueOutput();assert.equal(f.sent.filter(e=>e.type==='playback_ready').length,0);
 f.c.lastForwardedSeq=10;f.c.continueOutput();const fresh=f.c.fence;assert.ok(fresh);
 assert.equal(f.upstream.filter(e=>e.type==='session.instructions.append').length,1,'do not ask for a new answer before interrupting inference with its fixture');
 assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,0);
 f.event({type:'session.output_audio.delta',delta:fresh.marker.toString('base64')});
 assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,0,'the marker alone does not prove mixer drain');
 f.event({type:'session.output_audio.fixture.played',client_event_id:fresh.fixtureId});
 assert.equal(f.sent.filter(e=>e.type==='playback_ready').length,1);f.c.continueOutput();f.c.continueOutput();
 const resumed=f.upstream.filter(e=>e.type==='session.commentary.append');assert.equal(resumed.length,1);assert.match(resumed[0].content,/latest complete microphone intent/);
 assert.equal(f.c.recoveryId,1);assert.equal(f.startCount(),0);
});
test('physical session binding drops stale continuation anchors',()=>{
 const f=fixture();f.c.assistantTail='OLD_PHYSICAL_REPLY';f.c.bargeResumeAnchor='OLD_PHYSICAL_REPLY';f.c.bargeReplyEpoch=5;
 f.event({type:'session.started'});assert.equal(f.c.assistantTail,'');assert.equal(f.c.bargeResumeAnchor,'');assert.equal(f.c.bargeReplyEpoch,-1);
});
test('the verified recovery cue does not recur when output audio starts',()=>{
 const f=fixture();openProvisional(f);f.c.continueOutput();const gate=f.c.fence;
 f.event({type:'session.output_audio.fixture.played',client_event_id:gate.fixtureId});f.event({type:'session.output_audio.delta',delta:gate.marker.toString('base64')});
 assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,1);
 f.event({type:'session.output_audio.delta',delta:Buffer.alloc(4800,80).toString('base64')});
 f.c.continueOutput();assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,1);
});
test('a reply caption cannot open playback or cause another control while its PCM is still pending',()=>{
 const f=fixture();openProvisional(f);f.c.continueOutput();const gate=f.c.fence;
 f.event({type:'session.output_transcript.delta',delta:'withheld'});
 assert.equal(f.sent.filter(e=>e.type==='playback_ready').length,0,'a caption cannot bypass the media boundary');
 f.event({type:'session.output_audio.fixture.played',client_event_id:gate.fixtureId});f.event({type:'session.output_audio.delta',delta:gate.marker.toString('base64')});
 assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,1);
 f.event({type:'session.output_transcript.delta',delta:'I'});
 for(let i=0;i<20;i++)f.c.continueOutput();
 assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,1,'do not cut the first word with another cue before its audio arrives');
 f.event({type:'session.output_transcript.delta',delta:' choose the color green.'});f.event({type:'session.output_audio.delta',delta:Buffer.alloc(4800,80).toString('base64')});
 assert.equal(f.sent.filter(e=>e.type==='audio').length,1);assert.equal(f.startCount(),0);
});
test('a replacement request does not inherit the old answer or an unconditional silence instruction',()=>{
 const f=fixture();f.c.speechActive=true;openProvisional(f);f.c.bargeResumeAnchor='OBSOLETE_STORY';
 f.event({type:'session.input_transcript.delta',delta:'Stop the old story and answer my new question.'});
 f.c.speechActive=false;f.c.continueOutput();
 const gate=f.c.fence;f.event({type:'session.output_audio.fixture.played',client_event_id:gate.fixtureId});f.event({type:'session.output_audio.delta',delta:gate.marker.toString('base64')});
 const update=f.upstream.find(e=>e.type==='session.commentary.append').content;
 assert.match(update,/fulfill the new request/);assert.match(update,/silence without a replacement request/);assert.doesNotMatch(update,/OBSOLETE_STORY|explicit request to stop means remain quiet/i);
 assert.equal(f.c.waitForSpeech,false);assert.equal(f.startCount(),0);
});
test('new caller speech during the final fixture cannot trigger the prior-turn reply cue',()=>{
 const f=fixture();openProvisional(f);f.c.continueOutput();const gate=f.c.fence;
 f.receive({type:'speech',callId:'old',active:true});f.receive({type:'speech',callId:'old',active:false});
 f.event({type:'session.output_audio.fixture.played',client_event_id:gate.fixtureId});f.event({type:'session.output_audio.delta',delta:gate.marker.toString('base64')});
 assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,0);assert.equal(f.startCount(),0);
});
test('explicit microphone mute cancels a pending automatic continuation',()=>{
 const f=fixture();openProvisional(f);f.receive({type:'mute',muted:true});f.receive({type:'mute',muted:false});
 f.c.continueOutput();assert.equal(f.c.waitForSpeech,true);assert.equal(f.upstream.filter(e=>e.type==='session.commentary.append').length,0);
});

test('interruption recovery context stays under the Live append budget even with multilingual anchors',()=>{
 const f=fixture();f.c.speechActive=true;openProvisional(f);f.c.bargeResumeAnchor='𠮷😀'.repeat(120);
 f.c.speechActive=false;f.c.continueOutput();const gate=f.c.fence;
 f.event({type:'session.output_audio.fixture.played',client_event_id:gate.fixtureId});f.event({type:'session.output_audio.delta',delta:gate.marker.toString('base64')});
 const content=f.upstream.find(e=>e.type==='session.commentary.append').content;
 assert.ok(countTokens(content)<=480);
});

test('a technical interruption cannot take the floor from a caller who explicitly has more to say',()=>{
 const f=fixture();f.c.callerFloor.holding=true;f.receive({type:'interrupt',recoveryId:1,reason:'capture_delay'});
 const content=f.upstream.find(e=>e.type==='session.instructions.append').content;assert.match(content,/retains the floor/);assert.match(content,/no question or substantive answer until handover/);
 assert.ok(countTokens(content)<=480);
});

test('caller handover cannot truncate an answer already started before late input captions settle',()=>{
 const f=fixture();f.c.callerFloor.observe("I haven't finished. Please listen until I finish.");
 f.c.callerFloor.observe('I have finished. Please ask me one question.');
 Object.assign(f.c,{speechActive:false,speechEndSeq:10,lastForwardedSeq:9,latestInputAt:Date.now()-1000});
 f.event({type:'session.output_transcript.delta',delta:'那如果要你举一个'});
 f.event({type:'session.output_audio.delta',delta:Buffer.alloc(4800,20).toString('base64')});
 f.c.continueOutput();assert.equal(f.c.callerFloor.holding,true,'captured input must finish draining first');
 f.c.lastForwardedSeq=10;f.c.continueOutput();f.c.continueOutput();
 assert.equal(f.c.callerFloor.holding,false);assert.equal(f.sent.filter(e=>e.type==='caller_floor'&&e.holding===false).length,1);
 assert.equal(f.upstream.length,0,'a conditional hold has expired; do not inject a new model control into its live answer');
 f.event({type:'session.output_transcript.delta',delta:'具体的时刻，会是哪一刻？'});
 f.event({type:'session.output_audio.delta',delta:Buffer.alloc(4800,30).toString('base64')});
 assert.equal(f.sent.filter(e=>e.type==='audio').length,2);assert.equal(f.c.suppressed,false);assert.equal(f.startCount(),0);
});


test('a delayed proxy cannot flush concurrent frames and a recoverable rate error keeps the browser attached',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1000000});
 const f=fixture();
 const pcm=Buffer.alloc(4800,23).toString('base64');
 for(let i=1;i<=20;i++)f.receive({type:'audio',callId:'old',recoveryId:0,captureSeq:i,audio:pcm});
 assert.equal(f.c.inputFrames.length,19);
 for(let i=0;i<19;i++){t.mock.timers.tick(100);f.c.drainInput();}
 assert.equal(f.upstream.filter(e=>e.type==='session.input_audio.append').length,20);
 f.event({type:'error',error:{code:'input_audio_rate_limit_exceeded'}});
 assert.equal(f.c.ended,false);
 assert.equal(f.sent.filter(e=>e.type==='resync_required').length,1);
 f.receive({type:'resync',reason:'upstream_unresponsive',recoveryId:1});
 f.finish();await new Promise(r=>setImmediate(r));f.receive({type:'resume_audio',recoveryId:1});
 assert.equal(f.startCount(),1);
 assert.equal(f.c.started,true);
});

test('20-minute gateway rollover takes a quiet boundary and rejects old output after rebind',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1000000});
 const f=fixture();
 f.c.gateway.store.db={getSession:()=>true};
 Object.assign(f.c.scope,{reconcile:()=>{},events:()=>[]});
 t.mock.timers.tick(1200001);f.c.lastInput=Date.now();f.c.speechActive=true;f.c.tick();
 assert.equal(f.c.recoveryPending,false);
 f.c.speechActive=false;f.c.speechChangedAt=Date.now();f.c.tick();
 assert.equal(f.c.recoveryPending,false);
 t.mock.timers.tick(3501);f.c.tick();f.c.tick();
 assert.equal(f.sent.filter(e=>e.type==='resync_required'&&e.reason==='context_rotation').length,1);
 f.receive({type:'resync',reason:'context_rotation',recoveryId:1});
 f.finish();await new Promise(r=>setImmediate(r));f.receive({type:'resume_audio',recoveryId:1});
 f.c.event({type:'session.output_audio.delta',delta:'AAAA'},1);
 assert.equal(f.sent.filter(e=>e.type==='audio').length,0);
 assert.equal(f.startCount(),1);
});
