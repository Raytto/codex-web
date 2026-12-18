import test from 'node:test';
import assert from 'node:assert/strict';
import {LivePacing,liveModel} from '../server/live-pacing.js';

test('Empty Live default and explicit overrides are independent of other realtime families',()=>{
 assert.equal(liveModel(undefined),'');
 assert.equal(liveModel('fixture-live'),'fixture-live');
 assert.equal(liveModel('other'),'other');
});

test('no ping flood or catch-up burst over a slow proxy; a fresh stream survives a lost pong',()=>{
 const p=new LivePacing();
 p.reset(500);
 assert.equal(p.heartbeat(500),'probe');
 assert.equal(p.heartbeat(1000),'wait');
 assert.ok(p.claim(1000,4800));
 assert.equal(p.claim(1001,4800),false);
 assert.equal(p.claim(4000,4800),false);
 p.received(4100);
 assert.ok(p.claim(4100,4800));
 assert.equal(p.claim(4110,4800),false);
 p.received(15400);assert.equal(p.heartbeat(15500),'probe');
 p.received(16200,true);assert.equal(p.heartbeat(16500),'wait');
 assert.equal(p.heartbeat(17500),'probe');
 assert.equal(p.heartbeat(32500),'recover');
});

test('one hour of realtime PCM does not drift or run faster than capture',()=>{
 const p=new LivePacing();p.reset(10);
 let probes=0;
 for(let i=0;i<36000;i++){
   const at=10+i*100;
   if(p.heartbeat(at)==='probe'){p.received(at+20,true);probes++;}
   assert.ok(p.claim(at,4800));assert.equal(p.claim(at+20,4800),false);
 }
 assert.equal(probes,1800);
});
