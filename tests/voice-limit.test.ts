import assert from "node:assert/strict";
import test from "node:test";
import { scheduleVoiceLimit, stopVoiceRecorder, VOICE_INPUT_LIMIT_MS } from "../src/conversation/voice-limit.js";

function recording(throwsOnFlush = false) {
  let callback: () => void;
  let due = 0;
  const events: string[] = [];
  const recorder = {
    state: "recording" as RecordingState,
    requestData() { events.push("flush"); if (throwsOnFlush) throw new Error("flush unsupported"); },
    stop() { this.state = "inactive"; events.push("stop"); },
  };
  scheduleVoiceLimit(recorder, VOICE_INPUT_LIMIT_MS, notice => events.push(notice), (fn, time) => {
    callback = fn;
    due = time;
    return 1;
  });
  return { recorder, events, advanceTo(ms: number) { if (ms >= due) callback(); } };
}

test("ordinary recording runs past ten minutes and auto-stops once at twenty including unsupported flush", () => {
  for (const throws of [false, true]) {
    const clock = recording(throws);
    clock.advanceTo(600_001);
    clock.advanceTo(1_199_999);
    assert.equal(clock.recorder.state, "recording");
    assert.deepEqual(clock.events, []);
    clock.advanceTo(1_200_000);
    clock.advanceTo(1_200_500);
    stopVoiceRecorder(clock.recorder);
    assert.deepEqual(clock.events, ["已达到 20 分钟录音上限，正在识别…", "flush", "stop"]);
  }
});

test("manual stop and cancellation disarm a late limit callback", () => {
  for (const elapsed of [1_000, 900_000, 1_199_999]) {
    const manual = recording();
    manual.advanceTo(elapsed);
    stopVoiceRecorder(manual.recorder);
    manual.advanceTo(1_200_001);
    assert.deepEqual(manual.events, ["flush", "stop"]);
    const cancelled = recording();
    cancelled.advanceTo(elapsed);
    cancelled.recorder.stop();
    cancelled.advanceTo(1_200_001);
    assert.deepEqual(cancelled.events, ["stop"]);
  }
});
