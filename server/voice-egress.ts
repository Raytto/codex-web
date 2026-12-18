import proxyAgent from "https-proxy-agent";
import { applyCodexProxyEnvironment, resolveCodexEgressChoice, selectCodexEgress } from "./codex-egress.js";

export class VoiceProxyError extends Error {
  constructor() { super("语音代理未配置或配置无效，已停止连接。"); }
}

/** Reject malformed URLs before either the CONNECT probe or the older
 * URL parser used by https-proxy-agent can silently reinterpret them. */
export function voiceProxyUrl(raw: unknown, managed = false): string {
  if (typeof raw !== "string" || !/^https?:\/\/[^/?#\\\s]+\/?$/i.test(raw) || /:\/?$/.test(raw)) throw new VoiceProxyError();
  try {
    const url = new URL(raw);
    if (!url.hostname || url.port === "0" || (managed && (url.protocol !== "http:" || !url.port))) throw new VoiceProxyError();
    // The CONNECT agent decodes proxy credentials when constructing the agent.
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    return url.href.replace(/\/$/, "");
  } catch { throw new VoiceProxyError(); }
}

/** The generic Codex selector allows an unconfigured host to keep its
 * environment. Voice requires a concrete proxy on every physical attempt. */
export async function selectVoiceEgress(signal: AbortSignal, backupOnly = false) {
  signal.throwIfAborted();
  const primary = voiceProxyUrl(process.env.CODEX_PRIMARY_HTTP_PROXY, true);
  const backup = voiceProxyUrl(process.env.CODEX_BACKUP_HTTP_PROXY, true);
  const route = backupOnly
    ? resolveCodexEgressChoice("backup", primary, backup)
    : await selectCodexEgress({ signal, primaryProxyUrl: primary, backupProxyUrl: backup });
  signal.throwIfAborted();
  if (route.kind === "unchanged") throw new VoiceProxyError();
  return { kind: route.kind, proxyUrl: voiceProxyUrl(route.proxyUrl, true) };
}

export function voiceProxyAgent(proxyUrl: string) {
  try { return proxyAgent(voiceProxyUrl(proxyUrl)); }
  catch { throw new VoiceProxyError(); }
}

export function voiceReviewEnvironment(proxyUrl: string, env = process.env) {
  const child = { ...env };
  // Keep only the built-in loopback exemptions for this worker. In
  // particular, never inherit a wildcard or a provider hostname.
  for (const key of Object.keys(child)) if (/^(?:https?|all|no)_proxy$/i.test(key)) delete child[key];
  return applyCodexProxyEnvironment(child, voiceProxyUrl(proxyUrl, true));
}
