import type { TranscriptionProvider } from "../api";
import { moveVoiceCaret } from "../voice-edit-caret";
import type { VoiceClip, VoiceDraftRecord } from "./voice-draft-store";

export const VOICE_CLIP_LIMIT = 12;

export function asClip(draft: VoiceDraftRecord): VoiceClip {
  const {id, blob, fileName, durationMs, recognized, providerOverride} = draft;
  return {id, blob, fileName, durationMs, recognized, providerOverride,
    insertAt: draft.insertAt ?? draft.edit?.insertAt ?? draft.draftText.length};
}

export function clipsOf(draft: VoiceDraftRecord): VoiceClip[] {
  return [asClip(draft), ...draft.following ?? []];
}

export function clipProgress(draft: VoiceDraftRecord) {
  const clips = clipsOf(draft);
  return {completed: clips.filter(clip => clip.recognized).length, total: clips.length};
}

export function recordResult(draft: VoiceDraftRecord, index: number, result: NonNullable<VoiceClip["recognized"]>) {
  if (index === 0) draft.recognized = result;
  else draft.following![index - 1].recognized = result;
}

export function retryClip(draft: VoiceDraftRecord, provider?: TranscriptionProvider) {
  if (provider && draft.failedClip && draft.following?.[draft.failedClip - 1]) {
    const following = draft.following.map((clip, index) => index + 1 === draft.failedClip ? {...clip, providerOverride: provider} : clip);
    return {...draft, following};
  }
  return {...draft, providerOverride: provider ?? draft.providerOverride};
}

// Move all anchors on each change, not just once after the request returns.
// Nothing is inserted into the user's text until the whole batch is ready.
export function rebaseDictation(draft: VoiceDraftRecord, text: string) {
  if (draft.draftText === text) return;
  const relocate = (at: number) => moveVoiceCaret(draft.draftText, text, at);
  draft.insertAt = relocate(asClip(draft).insertAt);
  if (draft.edit) draft.edit = {...draft.edit, insertAt: draft.insertAt};
  if (draft.following) for (const clip of draft.following) clip.insertAt = relocate(clip.insertAt);
  draft.draftText = text;
}

export function orderedParts(draft: VoiceDraftRecord) {
  return clipsOf(draft).map(({recognized, insertAt}) => {
    if (!recognized) throw new Error("仍有语音片段待识别。");
    return {...recognized, insertAt};
  });
}
