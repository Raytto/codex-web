import test from 'node:test';import assert from 'node:assert/strict';
import {VoiceBargeIn} from '../server/voice-barge-in.js';
test('clicks and fragmented acknowledgments never create a destructive interruption',()=>{
 for(const parts of [['嗯','嗯'],[' mm','h',' mm'],['y','eah'],['对','啊']]){const b=new VoiceBargeIn();b.begin(10);for(const p of parts)assert.equal(b.observe(p,500),false);}
});
test('a correction following an acknowledgment confirms once, only within a current candidate',()=>{
 const b=new VoiceBargeIn();assert.equal(b.observe('wait',100),false);b.begin(200);assert.equal(b.observe('嗯',300),false);assert.equal(b.observe('先等一下',500),true);assert.equal(b.observe('改成绿色',600),false);
});
test('a late caption cannot clear a fresh answer after the reversible candidate expires',()=>{
 const b=new VoiceBargeIn();b.begin(100);assert.equal(b.observe('new request',2600),false);
 b.begin(3000);assert.equal(b.observe('Stop that story',3400),true);
});
test('buffered acknowledgment may reopen once, but explicit stop cancels the candidate',()=>{
 const b=new VoiceBargeIn();b.begin(100);b.observe(' mmh',500);b.observe(' mm',700);assert.equal(b.takeAcknowledgment(),true);assert.equal(b.takeAcknowledgment(),false);
 b.clear();assert.equal(b.observe('new request',800),false);
});
