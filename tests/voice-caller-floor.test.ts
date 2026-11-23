import test from 'node:test';
import assert from 'node:assert/strict';
import {VoiceCallerFloor} from '../server/voice-caller-floor.js';
test('split Chinese hold and handover preserve floor until input really finishes',()=>{
 const f=new VoiceCallerFloor();assert.equal(f.observe('我还没'),undefined);assert.equal(f.observe('说完，只是在整理思路。'),'hold');
 assert.equal(f.observe('接下来还有一个更正。'),undefined);assert.equal(f.settle(true),false);
 f.observe('我现在说完了。请问我一个问题。');assert.equal(f.settle(false),false);assert.equal(f.settle(true),true);assert.equal(f.holding,false);assert.equal(f.settle(true),false);
});
test('English hold, correction and final request do not rely on a fixed silence timer',()=>{
 const f=new VoiceCallerFloor();assert.equal(f.observe('Please listen until I finish my explanation.'),'hold');
 f.observe('I was going to say red. Let me correct that.');assert.equal(f.settle(true),false);
 f.observe('My final request is to say green.');assert.equal(f.settle(true),true);
});
test('ordinary requests remain immediate and later explicit holds win over earlier handovers',()=>{
 const f=new VoiceCallerFloor();assert.equal(f.observe('Please say only seven.'),undefined);assert.equal(f.holding,false);
 assert.equal(f.observe('我还没说完。'),'hold');f.observe('我现在说完了。');f.observe('不，我还没说完。');assert.equal(f.settle(true),false);
 f.observe('你可以回答了。');assert.equal(f.settle(true),true);
});
