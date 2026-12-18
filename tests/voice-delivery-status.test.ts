import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeJobEvents, voiceDeliveryLabel, voiceDeliveryProgress } from '../src/recovery.js';
test('queue replay keeps only current wait, then clears it at dispatch',()=>{
  const queued=mergeJobEvents([], [1,2,3].map(seq=>({seq,status:'queued',label:'waiting'})));
  assert.equal(queued.length,1);
  const running=mergeJobEvents(queued,[{seq:4,status:'running'}]);
  assert.deepEqual(running.map(e=>e.seq),[4]);
});
test('voice states distinguish reservation, input receipt and terminal state',()=>{
  assert.deepEqual(['queued','dispatching','running','completed','interrupted','unknown'].map(voiceDeliveryLabel),
    ['已排队','已派发，等待线程确认','正在执行','已完成','执行中断，待核对',undefined]);
});

test("a queued continuation retains the original task label across live updates", () => {
  let state = "continuation:queued";
  assert.equal(voiceDeliveryLabel(state), "已保留，等待本任务继续");
  state = voiceDeliveryProgress(state, "running", false);
  assert.equal(voiceDeliveryLabel(state), "正在接续本任务，等待确认");
  state = voiceDeliveryProgress(state, "running", true);
  assert.equal(voiceDeliveryLabel(state), "已接续本任务");
  assert.equal(voiceDeliveryProgress(state, "running", false), state);
  assert.equal(voiceDeliveryProgress("queued", "running", false), "dispatching");
});
