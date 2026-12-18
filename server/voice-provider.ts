import type { AppConfig } from "./config.js";
import type { TranscriptionProvider } from "./transcription-config.js";
import type { VoiceTranscriptionReceiptRow } from "./db.js";
import { TranscriptionError } from "./transcription-error.js";
import { validVoiceProvider } from "./voice-submission-state.js";

export function availableVoiceProviders(config: AppConfig) {
  const available: TranscriptionProvider[] = [];
  if (config.openaiTranscriptionApiKey || config.openaiTranscriptionApiKeyFile) available.push("openai");
  if (config.dashscopeApiKey) available.push("dashscope");
  return available;
}

export function checkedVoiceProvider(config: AppConfig, input: unknown): TranscriptionProvider | undefined {
  if (input === undefined) return undefined;
  if (!validVoiceProvider(input)) throw new TranscriptionError("请选择有效的语音识别服务。", 400);
  if (!availableVoiceProviders(config).includes(input)) throw new TranscriptionError("所选转写服务暂不可用，原录音已保留。", 503);
  return input;
}

export function directVoiceProvider(config: AppConfig, preferred: TranscriptionProvider, input: unknown,
    receipt: VoiceTranscriptionReceiptRow | undefined, purpose: "composer" | "search") {
  const requested = checkedVoiceProvider(config, input);
  const previous = receipt?.provider ?? preferred;
  const switched = requested !== undefined && requested !== previous;
  if (requested && (purpose !== "composer" || !receipt || (switched && (!receipt.can_switch || receipt.state !== "failed"))
      || (!switched && !receipt.isolated_switch))) {
    throw new TranscriptionError("这段录音当前不能切换转写服务，请核对原转写状态。", 409, false);
  }
  return { provider: requested ?? previous, isolatedSwitch: switched || !!receipt?.isolated_switch };
}
