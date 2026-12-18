import { useRef, useState, type ButtonHTMLAttributes } from "react";
import type { Job, PendingAction, PendingPrompt } from "../api";
import { pendingPromptActionMode } from "../agent-model-options";

export type PendingDestination = {
  conversationId: string;
  selection: Pick<Job, "status" | "agent_model" | "reasoning_effort">;
  intent: PendingAction;
  position?: number;
  gemini: boolean;
};
export type SubmitPendingAction = (prompt: PendingPrompt, intent: PendingAction) => void;

// The first recording can already have a place in the conversation before
// the server creates its execution. Otherwise use the first unbound draft
// in queue order. A guide, a delegation or a stale action is never an anchor.
export function pendingDestination(conversationId: string | null, job: Job | null, detailJob: Job | null | undefined,
  prompts: PendingPrompt[], gemini = false): PendingDestination | null {
  if (!conversationId) return null;
  for (const status of ["running", "queued"]) {
    const active = [job, detailJob].find(item => item?.conversation_id === conversationId && item.status === status);
    if (active) return { conversationId, selection: active, intent: { action: "steer", targetJobId: active.id }, gemini };
  }
  let first: PendingPrompt | undefined;
  for (const row of prompts) {
    const voice = row.voiceSubmission;
    if (row.conversation_id !== conversationId || row.voice_editor || row.voiceDelegation || row.steer_state ||
        row.steer_continuation || (row.status !== "queued" && !voice) ||
        voice?.steer_action || voice?.steer_state || voice?.state === "cancelled") continue;
    if (!first || precedes(row, first)) first = row;
  }
  if (!first) return null;
  return {
    conversationId, position: first.position, gemini,
    selection: { status: "queued", agent_model: first.agent_model, reasoning_effort: first.reasoning_effort },
    intent: { action: "steer", targetPendingId: first.id, targetSlotAt: first.voiceSubmission?.slot_at ?? first.created_at },
  };
}

function precedes(row: PendingPrompt, current: PendingPrompt): boolean {
  const slot = row.voiceSubmission?.slot_at, other = current.voiceSubmission?.slot_at;
  if (slot && other && slot !== other) return slot < other;
  if (!!slot !== !!other) return !!slot;
  return row.position < current.position || (row.position === current.position && row.id < current.id);
}

export function guideFor(prompt: PendingPrompt, destination: PendingDestination | null): PendingAction | null {
  const voice = prompt.voiceSubmission;
  const state = voice?.steer_state ?? prompt.steer_state;
  if (state === "requested" || state === "sending" || prompt.steer_continuation || prompt.voice_editor ||
      voice?.state === "failed" || voice?.state === "cancelled" || prompt.voiceDelegation ||
      (destination && destination.conversationId !== prompt.conversation_id)) return null;
  // A manual retry of an unconfirmed delivery stays bound to its original destination.
  if (!prompt.steer_expired && state === "failed") {
    if (prompt.target_pending_id && prompt.target_slot_at && prompt.target_pending_id !== prompt.id)
      return { action: "steer", targetPendingId: prompt.target_pending_id, targetSlotAt: prompt.target_slot_at };
    const id = prompt.target_job_id ?? voice?.target_job_id;
    return id ? { action: "steer", targetJobId: id } : null;
  }
  // Only a previously rejected and explicitly reselected guide may ask
  // the server to resolve a prior round when no target is visible.
  if (!destination) return state === "failed" && prompt.steer_expired ? { action: "steer" } : null;
  const { intent, selection, position } = destination;
  if ("targetPendingId" in intent && (intent.targetPendingId === prompt.id ||
      (!prompt.steer_expired && position !== undefined && position >= prompt.position))) return null;
  return pendingPromptActionMode(selection, prompt.agent_model, prompt.reasoning_effort, destination.gemini) === "steer"
    ? intent : null;
}

// The same DOM button may be redrawn between touch-down and click. Dispatch
// the exact action seen at press time, including its original destination.
export function usePendingAction(submit: SubmitPendingAction) {
  const held = useRef<{ button: HTMLButtonElement; prompt: PendingPrompt; intent: PendingAction } | null>(null);
  const [pressedId, setPressedId] = useState<string | null>(null);
  return (prompt: PendingPrompt, intent: PendingAction | null): ButtonHTMLAttributes<HTMLButtonElement> | null => {
    if (!intent && pressedId !== prompt.id) return null;
    const remember = (button: HTMLButtonElement) => {
      held.current = intent ? { button, prompt, intent } : null;
      setPressedId(intent ? prompt.id : null);
    };
    const clear = () => { held.current = null; setPressedId(null); };
    return {
      onPointerDown: event => { if (event.isPrimary && event.button === 0) remember(event.currentTarget); },
      onPointerCancel: clear,
      onBlur: event => { if (held.current?.button === event.currentTarget) clear(); },
      onKeyDown: event => { if (!event.repeat && (event.key === " " || event.key === "Enter")) remember(event.currentTarget); },
      onClick: event => {
        const press = held.current;
        clear();
        if (press) {
          if (press.button === event.currentTarget && press.prompt.id === prompt.id) submit(press.prompt, press.intent);
        } else if (intent) submit(prompt, intent);
      },
    };
  };
}
