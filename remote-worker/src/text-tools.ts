// Only safe classifications leave the Worker; upstream errors, URLs and auth
// material are deliberately not copied into progress or developer instructions.
export type TextToolState = "ready" | "not_installed" | "not_loaded" | "login_required" | "permission_denied" | "business_validation" | "timeout" | "unknown";
export type TextToolDiagnostic = { state: TextToolState; toolCount: number };
export const TEXT_TOOL_LABELS: Record<TextToolState, string> = {
  ready: "文本平台工具目录已加载，业务访问以实际查询为准",
  not_installed: "当前节点未安装文本能力，请在本节点安装已授权的 lg-text",
  not_loaded: "文本能力未加载；请检查本节点的安装或启用状态，不要重复登录",
  login_required: "文本平台需要登录；请在当前节点完成一次正式 OAuth 后继续原会话",
  permission_denied: "文本平台拒绝访问权限；请检查账号和项目授权",
  business_validation: "文本平台业务校验未通过；保留原任务，按具体校验条件处理",
  timeout: "文本工具检查超时，登录状态未知；继续按实际工具调用核实",
  unknown: "文本工具状态暂时无法确认，不能据此判定登录失效",
};

export function diagnoseTextTools(response: unknown): TextToolDiagnostic {
  const data = (response as { data?: Array<{ name?: string; authStatus?: string; runtimeStatus?: string; tools?: Record<string, unknown> }> })?.data;
  const servers = Array.isArray(data) ? data.filter(s => typeof s.name === "string" && /(?:^|[_.-])lg[-_]text(?:$|[_.-])/i.test(s.name)) : [];
  if (!servers.length) return { state: "not_loaded", toolCount: 0 };
  const toolCount = servers.reduce((n, s) => n + Object.keys(s.tools ?? {}).length, 0);
  if (servers.some(s => s.authStatus === "notLoggedIn" || s.runtimeStatus === "authenticationRequired")) return { state: "login_required", toolCount };
  if (toolCount && servers.some(s => !s.runtimeStatus || s.runtimeStatus === "connected")) return { state: "ready", toolCount };
  return { state: "not_loaded", toolCount };
}

export function classifyTextToolFailure(value: unknown): TextToolState | null {
  // app-server's McpToolCallResult omits the MCP isError field. Preserve the
  // failed item status and recognize the platform's explicit error envelope;
  // never treat arbitrary successful documentation as a failure.
  const envelope = value as { status?: string; error?: unknown; result?: { isError?: boolean; content?: Array<{ text?: unknown }>; structuredContent?: unknown } } | null;
  const text = JSON.stringify(value ?? {}).slice(0, 64_000);
  const content = envelope?.result?.content;
  const webApiError = Array.isArray(content) && content.some(item =>
    typeof item?.text === "string" && /^web api error:\s*status=\d+\b/i.test(item.text.trim()));
  if (!envelope?.error && envelope?.status !== "failed" && envelope?.result?.isError !== true
    && !webApiError && !/can_commit["\\\s:]+false/.test(text)) return null;
  if (/MCP_WRITE_VALIDATION_FAILED|(?:key|键值).{0,20}(?:duplicate|重复)|VALIDATION_FAILED/i.test(text)) return "business_validation";
  // lg-text's upstream uses HTTP 401 for denied writes too. Specific permission
  // semantics take precedence over status, so a working OAuth is not discarded.
  if (/no[ _-]+permission|PERMISSION[ _-]+DENIED|FORBIDDEN|ACCESS_DENIED|(?:http|status|code)["'\s:=]+403\b/i.test(text)) return "permission_denied";
  if (/UNAUTHENTICATED|UNAUTHORIZED|notLoggedIn|reauthenticationRequired|authentication[ _-]+required|(?:invalid|expired)[ _-]+token/i.test(text)) return "login_required";
  return null;
}

export function textToolInstructions(diagnostic?: TextToolDiagnostic): string {
  return [
    "本项目已授权默认加载当前账号、当前节点安装的 lg-text；查询、修改文本或补英文无需用户提能力名称。不得安装未授权能力、复制凭据或扩大平台权限。",
    diagnostic ? `本轮有界工具检查：${TEXT_TOOL_LABELS[diagnostic.state]}（目录工具数 ${diagnostic.toolCount}）。这不是业务调用成功的证明。` : "",
    "先通过可用工具发现 lg-text 并实际 describe/query；已授权且可用就继续，不重复要求用户启用。",
    "故障必须分层：本机安装清单明确缺失才称未安装；已安装但工具不可见为未加载；只有明确未登录或认证失效才引导一次正式 OAuth；HTTP 401 本身不足以证明登录失效，401 / no permission 与 403/权限错误归平台权限；MCP_WRITE_VALIDATION_FAILED、删除 key 重复等为业务校验。超时/未知不等于失效登录。不要运行可能无界阻塞的 plugin list；诊断命令必须有超时且不输出 token。",
    "遵守用户明确禁用。保留历史任务和恢复待办；写操作先按用户授权 preview，校验通过后 commit，再回读。禁止绕过校验或因恢复/重试重放未知结果的写入；先查回执或当前记录。",
  ].filter(Boolean).join("\n");
}

export async function probeTextTools(request: (method: string, params: Record<string, unknown>) => Promise<unknown>, threadId: string, timeoutMs = 12_000): Promise<TextToolDiagnostic> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = Symbol("text-tool-timeout");
  try {
    const response = await Promise.race([
      request("mcpServerStatus/list", { threadId, serverName: "lg-text", detail: "toolsAndAuthOnly", limit: 100 }),
      new Promise<typeof timedOut>(resolve => { timer = setTimeout(() => resolve(timedOut), timeoutMs); }),
    ]);
    return response === timedOut ? { state: "timeout", toolCount: 0 } : diagnoseTextTools(response);
  } catch { return { state: "unknown", toolCount: 0 }; }
  finally { if (timer) clearTimeout(timer); }
}
