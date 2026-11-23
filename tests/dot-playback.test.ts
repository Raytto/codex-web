import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import fs from 'node:fs';
const code=fs.readFileSync(new URL('../public/pp-dot-playback-worklet.js',import.meta.url),'utf8');
function fixture(rate=48000){let Processor;const events=[];vm.runInNewContext(code,{Int16Array,sampleRate:rate,AudioWorkletProcessor:class{constructor(){this.port={postMessage:e=>events.push(e)}}},registerProcessor:(_n,p)=>Processor=p});const p=new Processor(),message=data=>p.port.onmessage({data});message({type:'bind',callId:'old',recoveryId:0});return {p,events,message,add:(seq,n=2400,callId='old',recoveryId=0)=>message({type:'audio',seq,callId,recoveryId,samples:Int16Array.from({length:n},(_,i)=>Math.sin(i*.07)*16000)}),step:(mic=new Float32Array(128))=>{const out=new Float32Array(128);p.process([[mic]],[[out]]);return out}};}
test('long normal streaming preserves every sample and ordered playback receipts',()=>{const f=fixture();let seq=0;for(let i=0;i<3750;i++){if(i%38===0)f.add(++seq);f.step();}for(let i=0;i<800;i++)f.step();assert.equal(f.p.stats.played,f.p.stats.received);assert.equal(f.p.stats.cleared,0);assert.deepEqual(f.events.filter(e=>e.type==='played').map(e=>e.seq),Array.from({length:seq},(_,i)=>i+1));});
test('short phrase drains below the adaptive target at 44.1k and 48k',()=>{for(const rate of [44100,48000]){const f=fixture(rate);f.add(1);for(let i=0;i<300;i++)f.step();assert.equal(f.p.stats.played,2400);assert.equal(f.p.available,0);}});
test('late old PCM and bind cannot reopen invalidated player; fresh physical binding restores full output',()=>{const f=fixture();f.add(1);f.message({type:'invalidate',reason:'stop_audio'});f.add(2);f.message({type:'bind',callId:'old',recoveryId:1});for(let i=0;i<250;i++)assert.ok(f.step().every(x=>x===0));assert.equal(f.events.filter(e=>e.type==='played').length,0);f.message({type:'bind',callId:'new',recoveryId:1});f.add(3,2400,'old',0);f.add(4,2400,'new',1);for(let i=0;i<300;i++)f.step();assert.deepEqual(f.events.filter(e=>e.type==='played').map(e=>e.seq),[4]);assert.ok(f.p.stats.rejected>=4800);});
test('caller speech is reversible ducking, not a destructive playback command',()=>{
 const f=fixture();f.add(1,24000);for(let i=0;i<100;i++)f.step();assert.ok(f.p.stats.played>0);
 for(let i=0;i<94;i++)f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
 assert.equal(f.p.voice,true);assert.equal(f.p.blocked,false);assert.equal(f.p.stats.cleared,0);
 assert.equal(f.events.filter(e=>e.type==='invalidate').length,0);
 for(let i=0;i<600;i++)f.step();assert.equal(f.p.stats.played,24000,'the unfinished sound continues exactly once');
});
test('noise, 20ms click and muted microphone do not interrupt; English pauses keep one activity',()=>{const f=fixture();f.add(1,24000);for(let i=0;i<250;i++)f.step(Float32Array.from({length:128},(_,k)=>.002*Math.sin(k*.8)));assert.equal(f.p.blocked,false);for(let i=0;i<7;i++)f.step(Float32Array.from({length:128},(_,k)=>.1*Math.sin(k*.2)));for(let i=0;i<50;i++)f.step();assert.equal(f.p.blocked,false);f.message({type:'mute',muted:true});for(let i=0;i<100;i++)f.step(Float32Array.from({length:128},(_,k)=>.1*Math.sin(k*.2)));assert.equal(f.p.blocked,false);
 const g=fixture();for(let i=0;i<60;i++)g.step(Float32Array.from({length:128},(_,k)=>.06*Math.sin((i*128+k)*.12)));for(let i=0;i<180;i++)g.step();assert.equal(g.p.voice,true);for(let i=0;i<60;i++)g.step(Float32Array.from({length:128},(_,k)=>.06*Math.sin((i*128+k)*.12)));for(let i=0;i<400;i++)g.step();assert.deepEqual(g.events.filter(e=>e.type==='speech').map(e=>e.active),[true,false]);});
test('correlated speaker echo does not trigger an interruption',()=>{const f=fixture();let last=new Float32Array(128);for(let i=0;i<700;i++){if(i%38===0)f.add(i);last=f.step(Float32Array.from(last,x=>x*.4));}assert.equal(f.p.blocked,false);assert.equal(f.events.filter(e=>e.type==='speech'&&e.active).length,0,'correlated residual output is not caller activity');});
test('backlogged output invalidates once instead of silently skipping words or replaying seconds of old audio',()=>{const f=fixture();for(let i=0;i<50;i++)f.add(i);assert.equal(f.p.blocked,true);assert.equal(f.events.filter(e=>e.type==='invalidate').length,1);assert.equal(f.p.available,0);for(let i=0;i<1000;i++)assert.ok(f.step().every(x=>x===0));});
test('idle Live silence does not fill the response buffer or create speech fences',()=>{const f=fixture();for(let i=0;i<600;i++){if(i%38===0)f.message({type:'audio',seq:i,callId:'old',recoveryId:0,samples:new Int16Array(2400)});f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));}assert.equal(f.p.blocked,false);assert.equal(f.p.available,0);assert.equal(f.events.filter(e=>e.type==='invalidate').length,0);});
test('same-call resume needs a current marker and renders the fresh answer through the VAD tail',()=>{
 const f=fixture();f.add(1);f.message({type:'invalidate',reason:'stop_audio'});
 f.message({type:'resume',callId:'old',recoveryId:1});assert.equal(f.p.blocked,true);
 f.message({type:'resume',callId:'old',recoveryId:0,mediaFence:'stale'});assert.equal(f.p.blocked,true);
 f.p.voice=true;f.message({type:'resume',callId:'old',recoveryId:1,mediaFence:'observed'});
 f.add(2,2400,'old',1);for(let i=0;i<250;i++)f.step();
 assert.equal(f.p.stats.played,2400);assert.equal(f.p.recoveryId,1);
 for(let i=0;i<500;i++)f.step();assert.equal(f.p.stats.played,2400,'entire short new answer is heard without an extra fence');
 f.message({type:'invalidate',reason:'stop_audio'});f.message({type:'resume',callId:'old',recoveryId:1,mediaFence:'late'});assert.equal(f.p.blocked,true);
});
test('a true transport fault during local silence advances recovery once and cannot be unlocked by an old marker',()=>{const f=fixture();f.message({type:'invalidate',reason:'interruption'});f.message({type:'invalidate',reason:'upstream_disconnected'});f.message({type:'invalidate',reason:'upstream_disconnected'});f.message({type:'invalidate',reason:'stop_audio'});assert.equal(f.p.recoveryId,2);f.message({type:'resume',callId:'old',recoveryId:1,mediaFence:'late'});assert.equal(f.p.blocked,true);f.message({type:'bind',callId:'new',recoveryId:2});assert.equal(f.p.blocked,false);});
test('new short answers and listening cues play during continuous input without discarding either stream',()=>{
 const f=fixture();for(let i=0;i<150;i++)f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
 f.add(1);for(let i=0;i<350;i++)f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
 assert.equal(f.events.filter(e=>e.type==='invalidate').length,0);assert.equal(f.p.stats.played,2400);
 assert.equal(f.p.stats.cleared,0);assert.ok(f.events.some(e=>e.type==='playback_activity'&&e.active));
});
test('first audio starts within 220ms and natural phrase pauses never grow the buffer to 1.2 seconds',()=>{
 const f=fixture();let seq=0;
 for(let turn=0;turn<8;turn++){
  f.add(++seq);let at=-1;
  for(let i=0;i<170;i++){const out=f.step();if(at<0&&out.some(x=>Math.abs(x)>.01))at=i*128/48000;}
  assert.ok(at>=0&&at<.22);for(let i=0;i<150;i++)f.step();assert.ok(f.p.target<=.22);
 }
 assert.equal(f.p.stats.played,8*2400);assert.equal(f.p.stats.cleared,0);
});
test('quiet speech below the activity-meter threshold is never discarded as idle silence',()=>{
 const f=fixture();f.message({type:'audio',seq:1,callId:'old',recoveryId:0,samples:Int16Array.from({length:9600},(_,i)=>Math.sin(i*.07)*120)});
 for(let i=0;i<500;i++)f.step();assert.equal(f.p.stats.played,9600);assert.equal(f.p.stats.cleared,0);
 assert.deepEqual(f.events.filter(e=>e.type==='played').map(e=>e.seq),[1]);
});
test('render-thread barge-in pauses immediately but discards old audio only after current text confirmation',()=>{
 const f=fixture();f.add(1,24000);for(let i=0;i<100;i++)f.step();let paused=false;
 for(let i=0;i<150;i++){
  const out=f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
  if(f.p.bargeHolding){paused=true;assert.ok(out.every(x=>x===0));}
 }
 assert.ok(paused);assert.equal(f.p.recoveryId,0);assert.equal(f.p.stats.cleared,0);
 f.message({type:'confirm_barge',callId:'old',recoveryId:99});assert.equal(f.p.blocked,false);
 f.message({type:'confirm_barge',callId:'old',recoveryId:0});assert.equal(f.p.blocked,true);assert.equal(f.p.recoveryId,1);
 assert.equal(f.events.filter(e=>e.type==='invalidate').length,1);
});
test('an acknowledged candidate resumes old audio and ignores late confirmation after expiry',()=>{
 const f=fixture();f.add(1,24000);for(let i=0;i<100;i++)f.step();
 for(let i=0;i<140;i++)f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
 f.message({type:'release_barge',callId:'old',recoveryId:0});
 for(let i=0;i<1100;i++)f.step();
 assert.equal(f.p.stats.played,24000);assert.equal(f.p.stats.cleared,0);assert.equal(f.p.recoveryId,0);
 f.message({type:'confirm_barge',callId:'old',recoveryId:0});assert.equal(f.p.blocked,false);
});
test('speech audible from quiet burst packets still lets a caller interrupt the unfinished answer',()=>{
 for(const rate of [44100,48000]){
  const f=fixture(rate),packet=Int16Array.from({length:4800},(_,i)=>i>=4320?Math.sin(i*.07)*660:0);
  const add=seq=>f.message({type:'audio',seq,callId:'old',recoveryId:0,samples:packet});
  add(1);let warm=0;
  while(!f.p.audible&&warm++<300)f.step();assert.equal(f.p.audible,true);
  assert.equal(f.p.lastAudio,-100,'whole-packet RMS is below the packet activity threshold');
  let stoppedAt=-1;
  for(let i=0;i<Math.ceil(rate*.8/128);i++){
   if(i%Math.round(rate*.2/128)===0)add(i+2);
   f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
   if(f.p.bargeHolding&&stoppedAt<0){stoppedAt=i*128/rate;break;}
  }
  assert.ok(f.p.voiceHadOutput,'actual rendered speech must survive the onset snapshot');
  assert.ok(stoppedAt>=0&&stoppedAt<.8,'reversible output hold must cover the new request promptly');
  assert.equal(f.p.stats.cleared,0,'a listening candidate remains reversible until confirmation');
 }
});

test('a short spoken interruption followed by a thinking pause holds old speech before the next words',()=>{
 const f=fixture();f.add(1,24000);for(let i=0;i<100;i++)f.step();
 const frames=Math.ceil(48000*1.6/128);let staleAfterDeadline=0;
 for(let i=0;i<frames;i++){
  if(i%38===0)f.add(i+2);
  const t=i*128/48000,voiced=t<.2||t>=.9;
  const out=f.step(voiced?Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)):new Float32Array(128));
  if(t>=.8&&out.some(x=>Math.abs(x)>.003))staleAfterDeadline++;
 }
 assert.equal(staleAfterDeadline,0,'a pause inside a new request cannot reopen the old answer');
 assert.equal(f.events.filter(e=>e.type==='invalidate').length,1);
});

test('an unconfirmed brief cough resumes its preserved buffer without a destructive timeout',()=>{
 const f=fixture();f.add(1,24000);for(let i=0;i<100;i++)f.step();
 for(let i=0;i<94;i++)f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
 for(let i=0;i<900;i++)f.step();
 assert.equal(f.events.filter(e=>e.type==='invalidate').length,0);
 assert.equal(f.p.stats.cleared,0);assert.equal(f.p.stats.played,24000);
});
test('rendered-only speaker activity still enables echo rejection without taking a continuous caller floor',()=>{
 const f=fixture(),n=960,ref=Float32Array.from({length:n},(_,i)=>.08*Math.sin(i*.13));
 f.p.audible=true;f.p.reference=Array.from(ref);f.p.lastAudio=-100;
 for(let i=0;i<6;i++){f.p.clock+=.02;f.p.detect(Float32Array.from(ref,x=>x*.7));}
 assert.equal(f.p.voice,false,'correlated rendered sound is not microphone speech even if the packet meter is quiet');
 const g=fixture();for(let i=0;i<150;i++)g.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
 assert.equal(g.p.voice,true);g.p.audible=true;
 for(let i=0;i<150;i++)g.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
 assert.equal(g.events.filter(e=>e.type==='barge_candidate').length,0,'a listening cue does not retroactively turn the existing caller into an interrupter');
});

test('a new request in a phrase gap holds the next old packet before any of its samples play',()=>{
 const f=fixture();f.p.lastRenderedVoice=f.p.clock-.22;
 for(let i=0;i<330;i++)f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
 assert.equal(f.p.voice,true);assert.equal(f.p.voiceHadOutput,true);assert.equal(f.p.bargeCandidate,false,'a silent gap need not create a media fence');
 f.add(1);const out=f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((330*128+k)*.13)));
 assert.ok(f.p.blocked||f.p.bargeHolding);assert.ok(out.every(x=>x===0));
 for(let i=0;i<100;i++)assert.ok(f.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13))).every(x=>x===0),'receive-time classification cannot leak an old packet after the caller has already started');
 const g=fixture();g.p.lastRenderedVoice=g.p.clock-.22;
 for(let i=0;i<1000;i++)g.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
 g.add(1);for(let i=0;i<100;i++)g.step(Float32Array.from({length:128},(_,k)=>.08*Math.sin((i*128+k)*.13)));
 assert.equal(g.events.filter(e=>e.type==='barge_candidate').length,0,'a later listening cue cannot inherit a long-expired answer');
});
