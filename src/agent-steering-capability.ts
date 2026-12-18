
/** Explicit guidance is delivered to the existing turn without starting a new selection.
 * Match the model, inherit that turn’s reasoning effort and leave the queue unchanged. */
export function liveSteeringUnavailableReason(running: { agent_model?: string | null; reasoning_effort?: string | null }, pending?: { agent_model: string; reasoning_effort?: string | null }): string | null {
  if (!running.agent_model) return "正在确认当前任务的模型，补充消息会保留在队列中。";
  if (pending && pending.agent_model !== running.agent_model) return "模型与当前任务不同，补充消息会保留在队列中，按所选配置执行。";
  return null;
}
