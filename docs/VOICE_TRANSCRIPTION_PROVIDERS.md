# Recorded speech: choose one provider

[中文搭建](SETUP_GUIDE.zh-CN.md) · [English setup](SETUP_GUIDE.en.md)

个人设置 → **语音识别**可为本账号选择 OpenAI 或阿里云，选择保存在服务端。新转写使用最新选择，重试保留原提供方，除非对单条录音明确切换；已在途请求保留原提供方、模型与计时。未保存选择的账号沿用实例 `TRANSCRIPTION_PROVIDER`。选择服务不会配置密钥、模型或端点；未配置的服务仍安全不可用。

In account settings, open **语音识别** to select OpenAI or DashScope for this account. New recordings use the saved choice. Retries keep their provider unless explicitly switched for that recording; in-flight requests retain their original provider, model and timing. Accounts without a preference inherit `TRANSCRIPTION_PROVIDER`. Selecting a provider does not provision credentials, models or endpoints; an unconfigured provider stays unavailable.

录音转写把一次录完的语音变成文字；持续通话是另外的 Live 服务，Codex CLI 登录也不会自动提供任何语音 API 密钥。两种录音提供方均可选、通常按供应商规则收费；不配 key/模型时安全不可用，基础文字任务不受影响。

## OpenAI 文件转写 / file transcription

1. 在 [OpenAI API 项目](https://platform.openai.com/api-keys)创建自己的 key，核实账户模型权限、预算及[价格](https://developers.openai.com/api/docs/models/gpt-transcribe)。该适配器使用 `/v1/audio/transcriptions`，不把音频伪装成普通文字消息。[官方文件转写](https://developers.openai.com/api/docs/guides/speech-to-text)
2. 在私有 `.env` 设置以下启用示例。源码模型默认留空；本例模型与端点已在 2026-11-09 官方文档核实，实际访问权仍取决于本人账号。

```dotenv
TRANSCRIPTION_PROVIDER=openai
OPENAI_TRANSCRIPTION_MODEL=gpt-transcribe
OPENAI_TRANSCRIPTION_BASE_URL=https://api.openai.com/v1
OPENAI_TRANSCRIPTION_API_KEY=
OPENAI_TRANSCRIPTION_API_KEY_FILE=/app/data/secrets/transcription-api-key
OPENAI_TRANSCRIPTION_PROXY=codex
OPENAI_TRANSCRIPTION_LANGUAGES=zh,en
```

3. 将自己的 key 保存为上面文件，挂载/保存在本实例状态卷，由 Web UID 10001 读取，模式 0600。也可只设 `OPENAI_TRANSCRIPTION_API_KEY`；仅选一种凭据方式，均不要提交 Git。它与 `CODEX_WEB_LIVE_API_KEY_FILE`、个人记忆 key 分别管理。
4. 升级前检查私有 `.env`。旧的 `OPENAI_TRANSCRIPTION_PROXY=direct` 已停用，请删除这一行或改为 `codex`，否则配置校验会拒绝启动。不用语音时，保持密钥和模型为空即可。使用 OpenAI 转写时，填写自己的 HTTP(S) 代理地址，或在 `codex` 模式下同时配置 `CODEX_PRIMARY_HTTP_PROXY` 和 `CODEX_BACKUP_HTTP_PROXY`（HTTP 地址带显式非默认端口）。Live 可另设 `CODEX_WEB_LIVE_PROXY_URL`，留空时也需要主备代理。后台词库复核需要执行环境的主备代理。这些路径均不自动改为直连。语言可留空自动识别；当前适配器接受逗号分隔的两字母 ISO-639-1 代码，这是本实现的输入范围，不声称支持官方的每一种语言代码格式。
5. 重新创建 app，点“录音输入”并授权麦克风。录制一小段包含自己词库术语的音频，检查上传进度、识别文字、发送/补充到原会话、失败重试和取消。服务记录 provider、实际模型、提示版本与可用的时长统计；时长不是 token 数，也不是最终账单。网络失败后的重试不应重复创建应用提交，但不能保证供应商未计费。
6. 关闭：清空所选提供方 key/模型并重新创建 app；或切回已配置的 `dashscope`。历史音频/转写保留，删除是单独操作。

The English installation procedure is the same: obtain your own API project key and model access; place it in the server-only file shown above (or the dedicated key environment variable); select `openai`, an authorized model and the HTTPS base URL; recreate app; then test a short recording, upload progress, transcript, cancellation and retry. This is separate from Codex authentication, Live calls and memory extraction. Clear the key/model or switch provider to disable new requests. No paid cloud service was exercised merely by running the repository's synthetic tests.

Check the private `.env` before upgrading. Remove the obsolete `OPENAI_TRANSCRIPTION_PROXY=direct` line or change it to `codex` to avoid startup rejection. Leave keys and models empty for text-only use. OpenAI transcription requires an HTTP(S) proxy origin or, in `codex` mode, both `CODEX_PRIMARY_HTTP_PROXY` and `CODEX_BACKUP_HTTP_PROXY` (HTTP origins with explicit non-default ports). Live accepts its own `CODEX_WEB_LIVE_PROXY_URL` and otherwise needs that pair. Vocabulary review requires the pair in its execution environment. These routes never fall back to a direct connection.

## DashScope compatibility

The default provider remains `dashscope`. Supply your own `DASHSCOPE_API_KEY`, regional/workspace `DASHSCOPE_BASE_URL` and audio-capable `DASHSCOPE_ASR_MODEL`; obtain them from [Model Studio's API-key guide](https://help.aliyun.com/en/model-studio/get-api-key) and [Qwen-Omni documentation](https://help.aliyun.com/en/model-studio/qwen-omni). This path uses Chat Completions with audio input. Changing its URL to an OpenAI file-transcription URL is not a provider migration. Switch the provider field instead. Disable new requests by clearing its key and recreating app.

## Context and privacy

The OpenAI adapter sends bounded prose context as `prompt`, validated literal terms as `keywords[]`, and optional language hints as `languages[]`; it does not embed a term list into the prose prompt. Only relevant account/project context is selected. Browser audio is converted to 16 kHz mono PCM WAV with ffmpeg and rejected if it exceeds the provider byte limit; it is not silently cut off. Existing recording duration/input limits continue to apply. Synthetic tests use generated audio and mocked HTTP/local transports, including real conversion; they are not proof of recognition quality on a user's device or a successful paid API call.

## Bounded context update (2026-11-14)

Dynamic prose defaults to 2000 approximate tokens with the latest ten user/assistant messages. Weighted allocation keeps both the beginning and latest conclusion of long sources; an empty conversation may include its project title. Literal keywords are selected independently, capped at 200 terms, with account/project suppression respected. These controls do not grant a provider key or change any account's endpoint/model. Inspect actual provider/model diagnostics and test your own short recording after changing explicit settings.

正文默认2000近似token、最近10条对话，长资料保留开头与结论；空会话可使用项目名。术语最多200项，去重、禁用词和关键词预算独立生效。已有环境覆盖继续优先；这不等于真实识别质量或付费接口验收。


## Duration-aware waiting and request-level egress recovery

The server measures decoded PCM duration, including the original duration before
long-silence trimming. For each duration bucket (<30 s, 30–120 s, >=120 s), it uses
recent seven-day completed submissions from the same provider/model (up to 200),
plus bounded in-process measurements. With at least eight samples, the rate is
the bucket's p95 elapsed/audio ratio, floored at 1.6; sparse buckets use 1.6.
Persisted elapsed time includes queueing, preparation and retries and is conservative,
not a claim about model inference speed. Failed requests are missing from successful
history, so the fallback floor must not be removed based on a fast successful tail.

Per-attempt budget is `max(TRANSCRIPTION_TIMEOUT_MS, (15 + duration_seconds * rate)
* 1000 * 1.75)`, capped at 30 minutes. The default configured 120 seconds is now a
minimum per attempt, not the total retry deadline. Total budget reserves the complete
budget for every allowed attempt plus backoff. For sparse history, 10/78/261.0255 s
recordings receive 120/244.650/757.122 s per attempt. This adds 75% redundancy to the
estimated duration and fixed overhead. Both adapters use this policy; the old 90-second
attempt cap is removed. Cancellation also interrupts backoff. Temporary signed audio
remains valid for the bounded retry window and is deleted after recognition finishes.

When `OPENAI_TRANSCRIPTION_PROXY=codex`, initial selection retains the shared primary
then backup policy. A retryable real request failure (including 5xx or transport timeout)
now pins subsequent attempts to the configured existing backup. A healthy unauthenticated
probe alone cannot prove that a long authenticated upload will work. Explicit proxy URLs retain their configured route. Missing backup fails closed;
no shared proxy configuration, other service routing or provider/model is changed.

Diagnostics distinguish proxy selection, TLS connection, local upload flush, actual
response headers, response completion and application completion. Upload flush is not
proof of provider receipt. Connection establishment has a 30-second bound and upload
inactivity a 60-second bound (progress resets it); model processing uses the duration budget. Only safe request IDs,
error codes, status, byte counts and elapsed times are logged, never keys or transcripts.

## Optional native audio and review / 可选原生音频与复核

`CWW_NATIVE_AUDIO_MODEL` is empty by default. For owner dictation with the OpenAI provider, set it only for a compatible HTTPS Responses service that accepts inline audio and reports the exact model and low reasoning effort. Keep the ordinary transcription model configured for search and other accounts. Unsupported responses fail without sending the recording to a second model. Live calls use the independent `CODEX_WEB_LIVE_MODEL`. Vocabulary review requires `CWW_VOICE_REVIEW_MODEL` on the executing host and Web service. Review failures are bounded.

默认沿用原转写接口。只有显式配置原生音频模型后，宿主管理账号的非搜索听写才使用 Responses。该服务需支持内联音频并回报匹配的模型和推理设置。普通账号及搜索保持原路径。录音上限 20 分钟，仍受上传体积、转码和服务商限制。移动录音重试保留原音频，重新处理时间戳。连续通话和后台词库复核分别配置。
