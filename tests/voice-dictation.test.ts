import { test } from "node:test";
import assert from "node:assert/strict";
import { asClip, clipProgress, clipsOf, orderedParts, rebaseDictation, recordResult, retryClip } from "../src/conversation/voice-dictation.js";
import type { VoiceDraftRecord } from "../src/conversation/voice-draft-store.js";
import { mergeVoiceParts } from "../src/voice-edit-caret.js";

const draft = (id:string, text:string): VoiceDraftRecord => ({
  id, accountId:"owner", scope:"main-composer", conversationId:"conversation", projectId:null,
  draftText:text, quoteExcerpt:"", attachmentNames:[], fileName:"recording.webm", mimeType:"audio/webm",
  blob:new Blob([id]), durationMs: 10, sendAfterTranscription:false, status:"ready", retryCount:0,
  lastError:"", createdAt:new Date().toISOString(), updatedAt:new Date().toISOString(),
});

test("a stopped clip keeps its position when the following draft gains lines, emoji or a prefix", () => {
  const batch = draft("a","起点");
  // Legacy drafts have no explicit offset, so anchor the old end first.
  rebaseDictation(batch,"起点\n更多😀");
  batch.following = [asClip(draft("b",batch.draftText))];
  rebaseDictation(batch,"前言\n起点\n更多😀");
  rebaseDictation(batch,"前言\n起点\n更多😀\n结尾");
  assert.deepEqual(clipProgress(batch),{total:2,completed:0});
  recordResult(batch,1,{text:"二",transcriptionId:"two"});
  assert.throws(() => orderedParts(batch));
  assert.deepEqual(clipProgress(batch),{total:2,completed:1});
  recordResult(batch,0,{text:"一",transcriptionId:"one"});
  assert.equal(mergeVoiceParts(batch.draftText,orderedParts(batch)),"前言\n起点一\n更多😀二\n结尾");
  assert.deepEqual(orderedParts(batch).map(p=>p.transcriptionId),["one","two"]);
});

test("retry applies a manual provider to just the failed segment and keeps preceding audio and results", () => {
  const batch = draft("a","abc");
  batch.following = [{...asClip(draft("b","")),insertAt:0}];
  batch.failedClip = 1;
  recordResult(batch,0,{text:"one",transcriptionId:"1"});
  const next = retryClip(batch,"dashscope");
  assert.deepEqual(clipsOf(next).map(c=>c.providerOverride),[undefined,"dashscope"]);
  assert.deepEqual(clipsOf(batch).map(c=>c.providerOverride),[undefined,undefined]);
  recordResult(next,1,{text:"two",transcriptionId:"2"});
  assert.equal(mergeVoiceParts(next.draftText,orderedParts(next)),"abc\none\ntwo");
  assert.deepEqual(clipProgress(next),{total:2,completed:2});
});
