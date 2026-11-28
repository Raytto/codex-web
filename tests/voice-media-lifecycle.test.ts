import test from 'node:test';
import assert from 'node:assert/strict';
import {VoiceCaptureHealth,useCallAudioSession} from '../src/voice-media-lifecycle.js';
import {VoiceRecovery} from '../src/voice-recovery.js';

test('missing capture reports a bounded gap once and only fresh healthy frames restore it',()=>{
 const events:any[]=[],h=new VoiceCaptureHealth((at,reason)=>events.push({at,reason}),(from,to)=>events.push({from,to}));h.reset(1000);
 for(let i=1100;i<3000;i+=100)h.frame(i,true); // includes silent audio
 h.check(5001);h.check(6000);h.frame(6100,false);assert.equal(events.length,1);assert.equal(events[0].at,2900);
 h.frame(6200,true);assert.deepEqual(events[1],{from:2900,to:6200});h.frame(6300,true);assert.equal(events.length,2);
});
test('OS track interruption is not confused with user mute or a connected socket',()=>{
 const events:any[]=[],h=new VoiceCaptureHealth((at,reason)=>events.push(reason),()=>events.push('restored'));h.reset(0);
 h.interrupt(200,'track_ended');h.frame(300,false);h.check(1000);assert.deepEqual(events,['track_ended']);h.frame(1200,true);assert.deepEqual(events,['track_ended','restored']);
});
test('replacement microphone closes the original capture gap only on a fresh healthy frame',()=>{
 const restored:any[]=[],h=new VoiceCaptureHealth(()=>{},(from,to)=>restored.push({from,to}));
 h.reset(9000,1200);h.frame(9100,false);assert.equal(restored.length,0);
 h.frame(9200,true);assert.deepEqual(restored,[{from:1200,to:9200}]);
 h.frame(9300,true);assert.equal(restored.length,1);
 h.reset(10000);h.frame(10100,true);assert.equal(restored.length,1);
});
test('audio session ownership is restored on cleanup and later owners are protected',()=>{
 const session=Object.assign(new EventTarget(),{type:'auto',state:'active'});let calls=0;
 const close=useCallAudioSession({audioSession:session},()=>calls++);assert.equal(session.type,'play-and-record');
 session.state='interrupted';session.dispatchEvent(new Event('statechange'));assert.equal(calls,1);close();assert.equal(session.type,'auto');
 session.dispatchEvent(new Event('statechange'));assert.equal(calls,1);
 const close2=useCallAudioSession({audioSession:session},()=>calls++);session.type='playback';close2();assert.equal(session.type,'playback');
 assert.doesNotThrow(()=>useCallAudioSession({},()=>{})());
});
test('OS capture gap drops obsolete PCM and never replays it after a physical rebind',()=>{
 const sent:any[]=[],c=new VoiceRecovery(e=>sent.push(e),()=>{});c.bind('old',0);c.activity(true,0,0);c.capture({audio:'obsolete',at:0,seq:1},0);
 c.discardCapture();c.invalidate(1,'context_rotation',3,0);c.recoveryReady(1);c.bind('fresh',1);
 for(let i=0;i<5;i++){c.capture({audio:'fresh',at:4+i/10,seq:i+2},4+i/10);c.drain(4+i/10);}
 assert.ok(sent.filter(x=>x.type==='audio').length>0);assert.ok(sent.filter(x=>x.type==='audio').every(x=>x.audio==='fresh'&&x.callId==='fresh'));
});
