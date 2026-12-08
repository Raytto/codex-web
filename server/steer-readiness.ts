// These replies are emitted before the executor submits any input. Timeouts,
// disconnects and missing delivery receipts must never trigger automatic replay.
export const steerNotReady = "执行端尚未就绪，等待引导";
export const beforeSteerSubmission = new Set([steerNotReady, "当前任务尚未开始或已经结束",
  "当前任务尚未开始，请稍后引导", "当前任务正在选择网络出口，请稍后再引导",
  "当前任务尚未进入可引导状态，请稍后重试", "Claude Code 尚未进入会话，请稍后引导",
  "Gemini 当前任务尚未就绪或已经结束，补充内容已保留。"]);
