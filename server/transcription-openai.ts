import fs from "node:fs";
import https from "node:https";
import type { Agent } from "node:http";
import { VoiceRetrySchedule, contentRejection, isContentRejection, type VoiceRetryOptions } from "./transcription-retry.js";
import { selectVoiceEgress, voiceProxyAgent, VoiceProxyError, voiceProxyUrl } from "./voice-egress.js";
import type { TranscriptionBudget } from "./transcription-budget.js";
import type { AppConfig } from "./config.js";
import { astraAudioBody, parseAstraTranscript, type AstraUsage } from "./transcription-astra.js";
import { TranscriptionError } from "./transcription-error.js";
export { TranscriptionError } from "./transcription-error.js";

export type TranscriptionOptions = VoiceRetryOptions & {
  onUsage?: (seconds: number) => void;
  onAstraUsage?: (usage: AstraUsage) => void;
};
type Timing = (stage: string, details?: Record<string, number | string | boolean>) => void;
export const OPENAI_TRANSCRIPTION_MAX_BYTES = 25_000_000;

/** Explicit transport: Node fetch does not inherit HTTP_PROXY on supported runtimes.
 * Use the same CONNECT agent as Live, never redirect credentials or fall back direct. */
export async function openaiTranscriptionFetch(url: string, init: RequestInit, proxy: string, timing: Timing = () => {}): Promise<Response> {
  const signal = init.signal ?? AbortSignal.timeout(120_000);
  let agent: ReturnType<typeof voiceProxyAgent>;
  try {
    if (proxy === "codex" || proxy === "codex-backup") {
      const route = await selectVoiceEgress(AbortSignal.any([signal, AbortSignal.timeout(30_000)]), proxy === "codex-backup");
      agent = voiceProxyAgent(route.proxyUrl);
      timing("proxy_selected", { route: route.kind });
    } else {
      agent = voiceProxyAgent(proxy);
      timing("proxy_selected", { route: "custom" });
    }
  } catch (error) {
    if (error instanceof VoiceProxyError) throw new TranscriptionError(error.message, 503);
    throw error;
  }
  try {
    // Multipart bodies need Request's generated boundary. JSON is already
    // serialized, so avoid making extra copies of the audio payload.
    const wire = new Request(url, typeof init.body === "string" ? { ...init, body: undefined } : init);
    const body = typeof init.body === "string" ? Buffer.from(init.body) : Buffer.from(await wire.arrayBuffer());
    return await new Promise<Response>((resolve, reject) => {
      let connectTimer: ReturnType<typeof setTimeout> | undefined;
      const clearTimers = () => { clearTimeout(connectTimer); req.setTimeout(0); };
      const req = https.request(url, {
        method: "POST", agent: agent as unknown as Agent, signal,
        headers: { ...Object.fromEntries(wire.headers), "content-length": String(body.length) },
      }, res => {
        clearTimers();
        timing("response_headers", { server: String(res.headers["server"] ?? "").replace(/[^a-zA-Z0-9._-]/g, "").slice(0,80), edge: String(res.headers["cf-ray"] ?? "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0,80), status: res.statusCode ?? 502, requestId: String(res.headers["x-request-id"] ?? "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0,128) });
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 2 * 1024 * 1024) { res.destroy(new Error("Transcription response too large")); return; }
          chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            timing("response_complete", { bytes });
            resolve(new Response([204,205,304].includes(res.statusCode ?? 0) ? null : Buffer.concat(chunks), {
              status: res.statusCode ?? 502,
              headers: Object.fromEntries(Object.entries(res.headers).filter(([,v]) => v !== undefined).map(([k,v]) => [k, String(v)])),
            }));
          } catch (error) { reject(error); }
        });
      });
      req.on("error", error => { clearTimers(); reject(error); });
      connectTimer = setTimeout(() => req.destroy(new Error("Transcription connection timeout")), 30_000);
      req.on("socket", socket => {
        const connected = () => { clearTimeout(connectTimer); timing("tls_connected"); req.setTimeout(60_000, () => req.destroy(new Error("Transcription upload stalled"))); };
        if ((socket as typeof socket & { encrypted?: boolean; secureConnecting?: boolean }).encrypted && (socket as typeof socket & { secureConnecting?: boolean }).secureConnecting === false) connected();
        else socket.once("secureConnect", connected);
      });
      req.once("finish", () => { clearTimers(); timing("upload_flushed", { bytes: body.length }); });
      req.end(body);
    });
  } finally { agent.destroy(); }
}

export async function transcribeOpenAI(input: {
  config: AppConfig; filePath: string; prompt: string; keywords: string[];
  astra?: boolean;
  timing: Timing; retryDelays: readonly number[]; options: TranscriptionOptions;
  fetch?: typeof fetch; budget?: TranscriptionBudget; transport?: typeof openaiTranscriptionFetch;
}): Promise<string> {
  const { config, options, timing } = input;
  // Only node:test injects mock transports. Real requests must use CONNECT.
  if ((input.fetch || input.transport) && !process.env.NODE_TEST_CONTEXT)
    throw new TranscriptionError("语音识别必须使用代理连接。", 503);
  if (config.openaiTranscriptionProxy !== "codex") {
    try { voiceProxyUrl(config.openaiTranscriptionProxy); }
    catch { throw new TranscriptionError("语音识别代理未配置或配置无效，已停止连接。", 503); }
  }
  if (!input.astra && fs.statSync(input.filePath).size > OPENAI_TRANSCRIPTION_MAX_BYTES)
    throw new TranscriptionError("转换后的录音超过语音服务 25 MB 文件限制，请缩短录音后重试。", 413);
  if (!config.openaiTranscriptionModel.trim()) throw new TranscriptionError("OpenAI 语音识别模型尚未配置。", 503);
  let key = config.openaiTranscriptionApiKey;
  if (!key && config.openaiTranscriptionApiKeyFile) {
    try { key = fs.readFileSync(config.openaiTranscriptionApiKeyFile, "utf8").trim(); }
    catch { throw new TranscriptionError("OpenAI 语音识别密钥文件不可读取，请联系管理员。", 503); }
  }
  if (!key) throw new TranscriptionError("OpenAI 语音识别服务尚未配置密钥。", 503);
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  let body: FormData | string;
  if (input.astra) {
    headers["Content-Type"] = "application/json";
    body = astraAudioBody(input.filePath, input.prompt, input.keywords);
  } else {
    const mp3 = input.filePath.endsWith(".mp3");
    const form = new FormData();
    form.append("model", config.openaiTranscriptionModel);
    form.append("response_format", "json");
    if (input.prompt) form.append("prompt", input.prompt);
    for (const keyword of input.keywords) form.append("keywords[]", keyword);
    for (const language of config.openaiTranscriptionLanguages) form.append("languages[]", language);
    form.append("file", new Blob([fs.readFileSync(input.filePath)], { type: mp3 ? "audio/mpeg" : "audio/wav" }), mp3 ? "recording.mp3" : "recording.wav");
    body = form;
  }
  const attemptMs = input.budget?.attemptMs ?? config.transcriptionTimeoutMs;
  const totalMs = input.budget?.totalMs ?? attemptMs * (input.retryDelays.length + 1) + input.retryDelays.reduce((a,b)=>a+b,0);
  const deadline = Date.now() + totalMs;
  const url = config.openaiTranscriptionBaseUrl + (input.astra ? "/responses" : "/audio/transcriptions");
  const retries = new VoiceRetrySchedule(input.retryDelays, deadline, options);
  let useBackup = false;
  for (let attempt = await retries.start(); ; attempt++) {
    options.signal?.throwIfAborted();
    const signal = AbortSignal.any([AbortSignal.timeout(Math.max(1, Math.min(attemptMs, deadline - Date.now()))), ...(options.signal ? [options.signal] : [])]);
    let failure: TranscriptionError;
    let retryable = false;
    let retryHeaders: Headers | undefined;
    try {
      timing("upstream_start", { attempt: attempt + 1, provider: "openai" });
      const init = { method: "POST", headers, body, signal };
      const response = await (input.fetch ? input.fetch(url, init) : (input.transport ?? openaiTranscriptionFetch)(url, init, config.openaiTranscriptionProxy === "codex" && useBackup ? "codex-backup" : config.openaiTranscriptionProxy, (stage, details) => timing(stage, { attempt: attempt + 1, ...details })));
      options.signal?.throwIfAborted();
      timing("upstream_response", { attempt: attempt + 1, status: response.status });
      const payload = await response.json().catch(() => null) as { text?: unknown; usage?: { type?: string; seconds?: number }; error?: { code?: string; type?: string; param?: unknown } } | null;
      if (isContentRejection(payload?.error?.code, payload?.error?.type)) throw contentRejection();
      if (response.ok) {
        if (input.astra) {
          const result = parseAstraTranscript(payload);
          options.onAstraUsage?.(result.usage);
          if (input.budget) options.onUsage?.(input.budget.audioSeconds);
          timing("usage", { usageType: "tokens", ...Object.fromEntries(Object.entries(result.usage).filter(([,value]) => value !== undefined)) });
          return result.text;
        }
        if (payload?.usage?.type === "duration" && typeof payload.usage.seconds === "number" && Number.isFinite(payload.usage.seconds) && payload.usage.seconds >= 0) {
          options.onUsage?.(payload.usage.seconds);
          timing("usage", { usageType: "duration", seconds: payload.usage.seconds });
        }
        if (typeof payload?.text !== "string" || !payload.text.trim()) throw new TranscriptionError("没有识别到清晰语音，请靠近麦克风后重试。", 422);
        return payload.text.trim();
      }
      const upstream = payload?.error;
      retryHeaders = response.headers;
      // An Astra generation can fail after upload with 400 invalid_response.
      // Never replay an invalid parameter, a refusal, or an explicit no-retry response.
      const invalidResponse = input.astra === true && response.status === 400
        && upstream?.code === "invalid_response" && upstream.param == null
        && [undefined, null, "server_error", "invalid_request_error", "invalid_response_error", "invalid_response"].includes(upstream.type)
        && response.headers.get("x-should-retry") !== "false";
      timing("upstream_error", { status: response.status, code: String(upstream?.code ?? "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0,80),
        hasParam: upstream?.param != null, invalidResponse });
      const exhausted = payload?.error?.code === "credit_balance_exhausted" || payload?.error?.code === "insufficient_quota" || payload?.error?.type === "insufficient_quota";
      if (exhausted) throw new TranscriptionError("OpenAI 语音识别额度不足，请联系管理员补充额度后重试。", 503);
      if ([401,403].includes(response.status)) throw new TranscriptionError("OpenAI 语音识别认证或访问权限失败，请联系管理员。", 503);
      if (["audio_too_large", "audio_too_long"].includes(payload?.error?.code ?? "")) throw new TranscriptionError("录音超过 OpenAI 音频时长或大小限制，请缩短录音后重试。", 413);
      if (input.astra && response.status === 400 && upstream?.code === "invalid_response") {
        failure = new TranscriptionError("OpenAI 未能返回有效的转写结果，请稍后重试识别。", 503);
        if (!invalidResponse) throw failure;
        retryable = true;
      } else {
        if ([400,404,422].includes(response.status)) throw new TranscriptionError(input.astra
          ? "OpenAI 未接受本次语音请求，请管理员检查音频、模型和请求参数。"
          : "OpenAI 拒绝了语音识别参数或音频，请管理员检查模型、关键词和语言配置。", 502);
        if (response.status === 413) throw new TranscriptionError("录音超过 OpenAI 文件大小限制，请缩短录音后重试。", 413);
        retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        useBackup = true;
        failure = new TranscriptionError(response.status === 429 ? "语音识别请求过于频繁，请稍后重试。" : "OpenAI 语音识别服务暂时不可用，请稍后重试。", response.status === 429 ? 429 : 503);
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof TranscriptionError) throw error;
      useBackup = true;
      retryable = true;
      failure = new TranscriptionError(signal.aborted ? "语音识别超时，请稍后重试。" : "暂时无法连接语音识别服务，请稍后重试。", 503);
    }
    if (!retryable) throw failure;
    if (!await retries.next(attempt, retryHeaders, delayMs => {
      timing("upstream_retry", { attempt: attempt + 1, status: failure.status, delayMs });
    })) throw retries.exhausted(attempt, failure);
  }
}
