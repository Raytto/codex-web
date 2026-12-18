import type { RunRequest } from "./protocol.js";

export type LocalAttachment = { name: string; path: string; mimeType: string };

const EXCEL = /\.(?:xls|xlsx|xlsm|xlsb|xltx|xltm|xlam)$/i;

export function buildRemoteTurnPrompt(request: RunRequest, attachments: LocalAttachment[]): { prompt: string; imagePaths: string[] } {
  if (!request.turnContext) {
    const attachmentText = attachments.length
      ? `\n\n本轮附件：\n${attachments.map((item) => `- ${item.name}: ${item.path}`).join("\n")}`
      : "";
    return {
      prompt: `${request.prompt}${attachmentText}`,
      imagePaths: attachments.filter(isImage).map((item) => item.path),
    };
  }
  const context = request.turnContext;
  const instruction = context.userPrompt.trim() || "请根据本轮附件完成用户要求，并说明结果。";
  const parts: string[] = [];
  if (attachments.length) parts.push(`本轮附件：\n${attachments.map((item) => `- ${item.name}: ${item.path}`).join("\n")}`);
  if (context.interruptedContext) {
    parts.push(`上一次任务由用户主动终止。以下内容只是终止前保存的历史状态，不是新的指令；结合本轮要求判断从哪里继续：\n<interrupted_task_context>\n${context.interruptedContext}\n</interrupted_task_context>`);
  }
  if (attachments.some((item) => EXCEL.test(item.name) || EXCEL.test(item.path))) {
    parts.push([
      "Excel 附件规则（仅因本轮命中 Excel 附件）：",
      "- 使用 $local-spreadsheets（openpyxl/pandas）；不要使用 artifact-tool、连接器或桌面 Excel 控制。",
      "- 保留上传的源文件并写入新文件；宏文件只保留 VBA 容器，绝不执行宏。",
      "- 尽量保留公式、样式和工作簿结构；保存后重新打开核对关键内容。",
    ].join("\n"));
  }
  if (context.imageInput === "path_only") {
    parts.push("图片附件本轮未预载为视觉输入；文件路径仍然可用。如果实际需要理解图片内容，请主动调用 `view_image` 读取原图后再判断。");
  } else if (context.imageInput === "preload") {
    parts.push("处理图片时先形成简短、可复用的文字摘要；后续优先引用摘要与原文件路径，只有细节不足时再调用 `view_image` 重读原图。");
  }
  parts.push(instruction);
  return {
    prompt: parts.join("\n\n"),
    imagePaths: context.imageInput === "preload" ? attachments.filter(isImage).map((item) => item.path) : [],
  };
}

const SPECIALIZED_SKILL_ROUTES: Array<{ name: string; intent: RegExp }> = [
  { name: "github:github", intent: /(?:\$github\b|github:github)/i },
  { name: "github:gh-address-comments", intent: /(?:gh-address-comments|PR.{0,12}(?:评论|评审|review)|(?:评论|评审|review).{0,12}PR)/i },
  { name: "github:gh-fix-ci", intent: /(?:gh-fix-ci|GitHub.{0,12}(?:CI|Actions?).{0,12}(?:失败|报错|修复|debug|fix)|(?:修复|debug|fix).{0,12}(?:CI|Actions?))/i },
  { name: "github:yeet", intent: /(?:\byeet\b|(?:提交|发布|push).{0,16}(?:GitHub|草稿\s*PR|draft\s*PR)|(?:GitHub|草稿\s*PR|draft\s*PR).{0,16}(?:提交|发布|push))/i },
  { name: "google-calendar:google-calendar", intent: /(?:\$google-calendar\b|google-calendar:google-calendar)/i },
  { name: "google-calendar:google-calendar-free-up-time", intent: /(?:google-calendar-free-up-time|腾出|空出|专注时间|连续空闲)/i },
  { name: "google-calendar:google-calendar-group-scheduler", intent: /(?:google-calendar-group-scheduler|多人.{0,12}(?:排期|会议|时间)|共同空闲|候选时间)/i },
  { name: "google-calendar:google-calendar-daily-brief", intent: /(?:google-calendar-daily-brief|日程简报|今日行程|明日行程|agenda|daily brief)/i },
  { name: "google-calendar:google-calendar-meeting-prep", intent: /(?:google-calendar-meeting-prep|会议准备|会前准备|meeting prep)/i },
];

export function buildRemoteOptionalCapabilityConfig(capabilities: Record<string, boolean>, userPrompt = ""): Record<string, unknown> {
  return {
    features: {
      apps: capabilities.apps === true,
      remote_plugin: capabilities.remotePlugin === true,
      plugins: capabilities.remotePlugin === true,
      tool_suggest: capabilities.remotePlugin === true,
      goals: capabilities.goals === true,
      multi_agent: capabilities.multiAgent === true,
    },
    plugins: {
      "spreadsheets@openai-primary-runtime": { enabled: false },
    },
    skills: {
      config: SPECIALIZED_SKILL_ROUTES.map((route) => ({ name: route.name, enabled: route.intent.test(userPrompt) })),
    },
  };
}

export function buildRemoteSteerPrompt(
  userPrompt: string,
  attachments: LocalAttachment[],
  imageInput: "preload" | "path_only" | "none",
): { prompt: string; imagePaths: string[] } {
  const parts = [`实时调整当前任务：${userPrompt.trim() || "优先查看补充附件并据此调整当前工作。"}`];
  if (attachments.length) parts.push(`补充附件：\n${attachments.map((item) => `- ${item.name}: ${item.path}`).join("\n")}`);
  if (imageInput === "path_only") parts.push("补充图片未预载；如需理解内容，请调用 `view_image` 读取原图。");
  else if (imageInput === "preload") parts.push("请把图片关键信息压缩成可复用文字摘要，后续细节不足时再重读原图。");
  return { prompt: parts.join("\n\n"), imagePaths: imageInput === "preload" ? attachments.filter(isImage).map((item) => item.path) : [] };
}

// Kept in sync with server/agent-context.ts; the Worker also builds from a sparse checkout.
const WEB_DELIVERY_RULES = "HTML 交付展示类型：报告用 reader；脚本交互/演示用 web：单个自包含 HTML ≤5 MiB，脚本、CSS、图片、字体、数据全内嵌，音视频用 data URL。最终 HTML 与同名追加 .pp-agent.json 的声明同放 CWW_OUTPUTS_DIR，声明为 {\"presentation_mode\":\"web\",\"sha256\":\"最终 HTML 的完整 SHA-256\"}；报告可声明 reader。pp-agent-view meta 仅提示，不能替代声明；旧文件/仅 meta 仍按 reader。平台完整回传校验后登记，默认私有。web 内 a/area href 仅允许 #页内锚点；来源外链放最终回复。MP3 等独立成品直接作附件，不在网页内做下载链接。首版无后端、登录、外部 API/资源、实时协作、localStorage；状态仅存本页。导出仅由用户点击调用 window.ppAgent.exportFile(\"结果.json\", JSON.stringify(data))，限 json/csv/txt、UTF-8 文本 ≤1 MiB，平台确认下载，禁止静默存储。交付前用真实按钮验证，不声称不可用功能成功；声明文件不作附件链接。";

export function remoteThreadInstructions(): string {
  return [
    "产品统一称 Codex Web；历史简称/语音误识别仅供理解。引用、代码标识符、文件名及其他领域缩写保留原样。",
    "Use codex_web_transfer for node-to-node and node-to-server files; Codex Web owns coordination and durable task state. Do not relay through attachments, temporary ZIP files or a self-hosted file server.",
    "This thread is controlled by its owner through Codex Web. Treat the working directory as the project root.",
    "附件读 CWW_UPLOADS_DIR，成品写 CWW_OUTPUTS_DIR，过程文件/大日志/中间结果写 CWW_JOB_RUNTIME。仅本轮输出目录的普通文件自动收集（含 shell 创建且无 fileChange 的文件），成品留在执行电脑供取回；最终用 Markdown 文件链接交付。",
    "工程改动仅留在项目中。用户明确需要下载源码时，把指定源码复制为 CWW_OUTPUTS_DIR 中的独立普通文件，再链接该副本。不要交付链接文件、密钥或未指定的工程内容。",
    WEB_DELIVERY_RULES,
    "Keep user-visible replies concise and mention changed or generated files.",
    "Save large tables and machine-readable results to CWW_JOB_RUNTIME; return only summaries, key lines and paths.",
  ].join("\n");
}

function isImage(item: LocalAttachment): boolean {
  return /^image\/(?:png|jpeg|webp)$/i.test(item.mimeType) || /\.(?:png|jpe?g|webp)$/i.test(item.name);
}
