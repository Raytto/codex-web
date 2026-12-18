import type { AgentOptions } from "../api";

const commonEfforts: Readonly<Record<string, string>> = {
  none: "无", minimal: "最低", low: "较低", medium: "中等", high: "高", xhigh: "极高",
  max: "最大", persistent: "持续思考", default: "默认",
};

type Execution = { agent_model?: string | null; reasoning_effort?: string | null };

// The catalog is a display dictionary only. A user's next selection must
// never fill gaps in an old reply or relabel a turn currently in progress.
export function ExecutionLabel({execution, options}: {execution?: Execution | null; options?: AgentOptions | null}) {
  const model = execution?.agent_model?.trim();
  if (!model) return null;
  const effort = execution?.reasoning_effort?.trim();
  const entry = options?.models.find(row => row.id === model);
  const modelName = entry?.label.trim() || model;
  const level = effort && (entry?.reasoningEffortOptions?.find(row => row.id === effort)?.label
    || options?.reasoningEfforts.find(row => row.id === effort)?.label);
  const depth = effort && (level && level !== effort ? level
    : Object.hasOwn(commonEfforts,effort) ? commonEfforts[effort] : effort);
  const description = "模型 " + model + (effort ? "，思考深度 " + effort : "");
  return <span className="execution-label" title={description} aria-label={description}>
    （{modelName}{depth && " · " + depth}）
  </span>;
}
