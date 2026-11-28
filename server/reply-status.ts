// Shared, deterministic presentation protocol. Never infer an outcome from prose.
export type ReplyStatus = "success" | "failure" | "pending";
const labels: Record<ReplyStatus, readonly string[]> = {
  success: ["成功", "已完成", "已答复"],
  failure: ["失败"],
  pending: ["待你反馈", "待你确认", "部分完成", "待验证", "处理中", "已中断"],
};

export function replyStatusLink(href: string | undefined, label: unknown): ReplyStatus | null {
  const match = /^#pp-status-(success|failure|pending)$/.exec(href ?? "");
  if (!match || typeof label !== "string") return null;
  const status = match[1] as ReplyStatus;
  return labels[status].includes(label) ? status : null;
}

// Only the leading unindented, top-level label run is the overall result.
// Bounded parsing excludes quotes, fences, lists, HTML and later sub-results.
export function parseReplyStatus(content: string): ReplyStatus | null {
  let rest = content.replace(/^\uFEFF/, "").replace(/^(?:[\t ]*\r?\n)*/, "").slice(0, 1024);
  let result: ReplyStatus | null = null;
  const priority = { success: 1, pending: 2, failure: 3 };
  for (let i = 0; i < 8; i++) {
    const match = /^\[([^\]\r\n]{1,12})\]\((#pp-status-(?:success|failure|pending))\)/.exec(rest);
    if (!match) break;
    const status = replyStatusLink(match[2], match[1]);
    if (!status) break;
    if (!result || priority[status] > priority[result]) result = status;
    rest = rest.slice(match[0].length).replace(/^[\t ]+/, "");
  }
  return result;
}

export function replyStatusDescription(status: ReplyStatus | null | undefined): string {
  return status === "success" ? "最新反馈：成功" : status === "failure" ? "最新反馈：失败"
    : status === "pending" ? "最新反馈：待反馈、待确认或部分完成" : "有新反馈（未识别结果）";
}
