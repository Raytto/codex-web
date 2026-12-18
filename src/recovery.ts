import type { Conversation, Job, JobEvent } from "./api";

export const TERMINAL_JOB_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);
export const PROCESS_EVENT_WINDOW = 50;
export const RETAINED_STAGE_FEEDBACK_LIMIT = 5;

export function isTerminalJob(job: Job | null | undefined): boolean {
  return Boolean(job && TERMINAL_JOB_STATUSES.has(job.status));
}

export function chooseSelectedConversation(savedId: string | null, conversations: Conversation[]): string | null {
  if (savedId && conversations.some((conversation) => conversation.id === savedId)) return savedId;
  return conversations[0]?.id ?? null;
}

export function mergeJobEvents(current: JobEvent[], incoming: JobEvent[]): JobEvent[] {
  const merged = new Map<number, JobEvent>();
  for (const event of [...current, ...incoming]) {
    // Answer deltas are consumed by the reader, not the running work journal.
    // Filter before trimming so invisible tokens cannot evict visible progress.
    if (event.kind === "assistant_stream") continue;
    merged.set(event.seq ?? -(merged.size + 1), event);
  }
  const sorted = [...merged.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const latest = sorted.findLast(event => event.status && TERMINAL_JOB_STATUSES.has(event.status)
    || ["queued","running","retrying"].includes(event.status ?? ""));
  const ordered = sorted.filter(event => event.status !== "queued" || event === latest);
  const rollingStart = Math.max(0, ordered.length - PROCESS_EVENT_WINDOW);
  const retainedStageFeedback = ordered
    .slice(0, rollingStart)
    .filter((event) => event.kind === "update")
    .slice(-RETAINED_STAGE_FEEDBACK_LIMIT);
  const rolling = ordered.slice(rollingStart);
  const rollingSet = new Set(rolling);
  const retainedAgentEvents = retainExpiredAgentEvents(ordered, rollingStart).filter((event) => !rollingSet.has(event));
  return [...new Set([...retainedStageFeedback, ...retainedAgentEvents, ...rolling])]
    .sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0));
}

function retainExpiredAgentEvents(events: JobEvent[], rollingStart: number): JobEvent[] {
  const latestByAgent = new Map<string, JobEvent>();
  const pathByAgent = new Map<string, JobEvent>();
  for (const event of events) {
    if (event.kind !== "agent" || !Array.isArray(event.agents)) continue;
    for (const agent of event.agents) {
      if (!agent?.id) continue;
      latestByAgent.set(agent.id, event);
      if (agent.path?.trim()) pathByAgent.set(agent.id, event);
    }
  }
  const expired = new Set(events.slice(0, rollingStart));
  return [...new Set([...latestByAgent.values(), ...pathByAgent.values()])].filter((event) => expired.has(event));
}

// Preserve the same-task marker from the server across incremental events.
export function voiceDeliveryProgress(previous: string, status: "running" | "queued", accepted: boolean): string {
  const prefix = previous.startsWith("continuation:") ? "continuation:" : "";
  const next = status === "queued" ? "queued" : accepted || previous === prefix + "running" ? "running" : "dispatching";
  return prefix + next;
}

export function voiceDeliveryLabel(state?: string): string | undefined {
  switch (state) {
    case "continuation:queued": return "已保留，等待本任务继续";
    case "continuation:dispatching": return "正在接续本任务，等待确认";
    case "continuation:running": return "已接续本任务";
    case "queued": return "已排队";
    case "dispatching": return "已派发，等待线程确认";
    case "running": return "正在执行";
    case "completed": return "已完成";
    case "cancelled": return "已取消";
    case "failed": return "执行失败";
    case "interrupted": return "执行中断，待核对";
  }
}
