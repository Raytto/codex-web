import fs from "node:fs";
import path from "node:path";
import { engineForModel } from "./agent-engine.js";
export type ModelReasoningEffort = string;
import type { AppConfig } from "./config.js";

export type AgentModelOption = {
  id: string;
  label: string;
  description: string;
  engineId?: "codex" | "antigravity" | "claude";
  providerLabel?: string;
  reasoningEffortOptions?: Array<{ id: string; label: string }>;
  defaultReasoningEffort?: string;
  rawModelByEffort?: Record<string, string>;
  reasoningEfforts: ModelReasoningEffort[];
};

export type AgentOptions = {
  models: AgentModelOption[];
  reasoningEfforts: Array<{ id: ModelReasoningEffort; label: string }>;
  defaults: { model: string; reasoningEffort: ModelReasoningEffort };
};

export type ExecutorRuntimeStatus = {
  installedVersion: string;
  latestVersion: string | null;
  versionCheckedAt: string | null;
  catalogUpdatedAt: string | null;
  updateState: "idle" | "checking" | "updating" | "failed";
  updateError: string | null;
  agentOptions: AgentOptions | null;
};

export type AgentSelection = {
  model: string;
  reasoningEffort: ModelReasoningEffort;
};

type CatalogModel = {
  slug?: unknown;
  display_name?: unknown;
  description?: unknown;
  priority?: unknown;
  visibility?: unknown;
  input_modalities?: unknown;
  supported_reasoning_levels?: unknown;
};

const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const EFFORT_LABELS: Record<string, string> = {
  none: "无",
  minimal: "最低",
  low: "较低",
  medium: "中等",
  high: "高",
  xhigh: "极高",
  max: "最大",
};
const DEFAULT_MODEL = "gpt-6-astra";
const DEFAULT_REASONING_EFFORT = "high" as ModelReasoningEffort;

const FALLBACK_MODELS: AgentModelOption[] = [
  {
    id: DEFAULT_MODEL,
    label: "GPT-6-Astra",
    description: "旗舰 Agent 模型",
    reasoningEfforts: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gpt-5.6-sol",
    label: "GPT-5.6-Sol",
    description: "最新旗舰 Agent 模型",
    reasoningEfforts: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gpt-5.6-terra",
    label: "GPT-5.6-Terra",
    description: "速度与能力均衡",
    reasoningEfforts: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gpt-5.6-luna",
    label: "GPT-5.6-Luna",
    description: "更快、更节省",
    reasoningEfforts: ["low", "medium", "high", "xhigh"],
  },
];

function reasoningEfforts(value: unknown): ModelReasoningEffort[] {
  if (!Array.isArray(value)) return [];
  const efforts = value.flatMap((item): ModelReasoningEffort[] => {
    const effort = typeof item === "string"
      ? item
      : item && typeof item === "object" && "effort" in item ? String(item.effort) : "";
    return /^[a-z][a-z0-9_-]{0,31}$/i.test(effort) ? [effort as ModelReasoningEffort] : [];
  });
  return orderedEfforts(efforts);
}

function orderedEfforts(efforts: ModelReasoningEffort[]): ModelReasoningEffort[] {
  const unique = [...new Set(efforts)];
  const known = EFFORT_ORDER.filter((effort) => unique.includes(effort as ModelReasoningEffort)) as ModelReasoningEffort[];
  return [...known, ...unique.filter((effort) => !(EFFORT_ORDER as readonly string[]).includes(effort))];
}

export function agentOptionsFromAppServer(value: unknown): AgentOptions | null {
  const data = value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data)
    ? (value as { data: unknown[] }).data
    : [];
  const candidates = data.flatMap((item, priority): Array<AgentModelOption & { priority: number; isDefault: boolean; defaultEffort: ModelReasoningEffort | null }> => {
    if (!item || typeof item !== "object") return [];
    const model = item as Record<string, unknown>;
    const id = typeof model.model === "string" ? model.model : typeof model.id === "string" ? model.id : "";
    if (model.hidden === true || !/^[a-z0-9][a-z0-9._-]{1,80}$/i.test(id)) return [];
    const efforts = reasoningEfforts(Array.isArray(model.supportedReasoningEfforts)
      ? model.supportedReasoningEfforts.map((option) => option && typeof option === "object" && "reasoningEffort" in option
        ? (option as { reasoningEffort: unknown }).reasoningEffort
        : option)
      : []);
    if (efforts.length === 0) return [];
    const defaultEffort = typeof model.defaultReasoningEffort === "string" && efforts.includes(model.defaultReasoningEffort as ModelReasoningEffort)
      ? model.defaultReasoningEffort as ModelReasoningEffort
      : null;
    return [{
      id,
      label: typeof model.displayName === "string" && model.displayName.trim() ? model.displayName : id,
      description: typeof model.description === "string" ? model.description : "",
      reasoningEfforts: efforts,
      priority,
      isDefault: model.isDefault === true,
      defaultEffort,
    }];
  });
  if (candidates.length === 0) return null;
  const explicitDefault = candidates.find((model) => model.isDefault) ?? candidates.find((model) => model.id === strongestModel(candidates)) ?? candidates[0];
  const defaultReasoning = explicitDefault.defaultEffort
    ?? (explicitDefault.reasoningEfforts.includes(DEFAULT_REASONING_EFFORT) ? DEFAULT_REASONING_EFFORT : explicitDefault.reasoningEfforts.at(-1)!);
  const models = candidates.sort((left, right) => left.priority - right.priority)
    .map(({ priority: _priority, isDefault: _isDefault, defaultEffort: _defaultEffort, ...model }) => model);
  const offeredEfforts = orderedEfforts(models.flatMap((model) => model.reasoningEfforts));
  return withPreferredAgentDefaults({
    models,
    reasoningEfforts: offeredEfforts.map((id) => ({ id, label: EFFORT_LABELS[id] ?? id })),
    defaults: { model: explicitDefault.id, reasoningEffort: defaultReasoning },
  });
}

// Apply the web app's defaults to live and persisted executor catalogs alike.
// Existing conversation and user selections are resolved separately.
export function withPreferredAgentDefaults(options: AgentOptions): AgentOptions {
  const model = options.models.find((candidate) => candidate.id === DEFAULT_MODEL)
    ?? options.models.find((candidate) => candidate.id === options.defaults.model);
  if (!model) return options;
  return {
    ...options,
    defaults: {
      model: model.id,
      reasoningEffort: model.reasoningEfforts.includes(DEFAULT_REASONING_EFFORT)
        ? DEFAULT_REASONING_EFFORT
        : model.reasoningEfforts.includes(options.defaults.reasoningEffort)
          ? options.defaults.reasoningEffort
          : model.reasoningEfforts.at(-1)!,
    },
  };
}

function catalogModels(config: AppConfig, codexHome = config.codexHome): AgentModelOption[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(codexHome, "models_cache.json"), "utf8")) as { models?: CatalogModel[] };
    if (!Array.isArray(parsed.models)) return [];
    return parsed.models
      .filter((model) => model.visibility === "list")
      .filter((model) => Array.isArray(model.input_modalities) && model.input_modalities.includes("image"))
      .map((model) => ({
        id: typeof model.slug === "string" ? model.slug : "",
        label: typeof model.display_name === "string" ? model.display_name : String(model.slug ?? ""),
        description: typeof model.description === "string" ? model.description : "",
        reasoningEfforts: reasoningEfforts(model.supported_reasoning_levels),
        priority: typeof model.priority === "number" ? model.priority : Number.MAX_SAFE_INTEGER,
      }))
      .filter((model) => /^[a-z0-9][a-z0-9._-]{1,80}$/i.test(model.id) && model.reasoningEfforts.length > 0)
      .sort((left, right) => left.priority - right.priority)
      .map(({ priority: _priority, ...model }) => model);
  } catch {
    return [];
  }
}

function strongestModel(models: AgentModelOption[]): string {
  if (models.some((model) => model.id === DEFAULT_MODEL)) return DEFAULT_MODEL;
  const versionOf = (id: string) => {
    const match = /^gpt-(\d+)\.(\d+)/i.exec(id);
    return match ? { major: Number(match[1]), minor: Number(match[2]) } : { major: 0, minor: 0 };
  };
  const future = models
    .map((model, index) => ({ model, index, ...versionOf(model.id) }))
    .filter((entry) => entry.major > 5 || (entry.major === 5 && entry.minor > 6))
    .sort((left, right) => right.major - left.major || right.minor - left.minor || left.index - right.index);
  if (future.length > 0) return future[0].model.id;
  const preferred = ["gpt-5.6-sol", "gpt-5.6", "gpt-5.5", "gpt-5.4"];
  return preferred.find((id) => models.some((model) => model.id === id)) ?? models[0].id;
}

export function loadAgentOptions(config: AppConfig, codexHome = config.codexHome): AgentOptions {
  const models = catalogModels(config, codexHome);
  const available = models.length > 0 ? models : FALLBACK_MODELS;
  const defaultModel = strongestModel(available);
  const defaultOption = available.find((model) => model.id === defaultModel)!;
  const defaultReasoning = defaultOption.reasoningEfforts.includes(DEFAULT_REASONING_EFFORT)
    ? DEFAULT_REASONING_EFFORT
    : defaultOption.reasoningEfforts.at(-1)!;
  const offeredEfforts = orderedEfforts(available.flatMap((model) => model.reasoningEfforts));
  return {
    models: available,
    reasoningEfforts: offeredEfforts.map((id) => ({ id, label: EFFORT_LABELS[id] ?? id })),
    defaults: { model: defaultModel, reasoningEffort: defaultReasoning },
  };
}

export function resolveAgentSelection(options: AgentOptions, rawModel: unknown, rawEffort: unknown): AgentSelection {
  const requestedModel = typeof rawModel === "string" ? rawModel.trim() : "";
  const modelId = requestedModel || options.defaults.model;
  const model = options.models.find((candidate) => candidate.id === modelId);
  if (!model) throw new Error("所选模型当前不可用，请刷新页面后重试。");

  const requestedEffort = typeof rawEffort === "string" ? rawEffort.trim() : "";
  const effort = (requestedEffort || model.defaultReasoningEffort || options.defaults.reasoningEffort) as ModelReasoningEffort;
  if (!model.reasoningEfforts.includes(effort)) {
    throw new Error("所选思考深度不受该模型支持，请重新选择。");
  }
  return { model: model.id, reasoningEffort: effort };
}

export function repairAgentSelection(options: AgentOptions, rawModel: unknown, rawEffort: unknown): AgentSelection {
  const modelId = typeof rawModel === "string" ? rawModel.trim() : "";
  const model = options.models.find((candidate) => candidate.id === modelId);
  // Never silently route a saved Gemini request to Codex after logout/offline.
  if (!model && engineForModel(modelId) !== "codex") {
    return { model: modelId, reasoningEffort: typeof rawEffort === "string" ? rawEffort : "" };
  }
  if (!model) return { ...options.defaults };
  const effort = typeof rawEffort === "string" ? rawEffort.trim() as ModelReasoningEffort : undefined;
  if (engineForModel(model.id) !== "codex" && effort) return { model: model.id, reasoningEffort: effort };
  return {
    model: model.id,
    reasoningEffort: effort && model.reasoningEfforts.includes(effort)
      ? effort
      : model.defaultReasoningEffort && model.reasoningEfforts.includes(model.defaultReasoningEffort)
        ? model.defaultReasoningEffort : model.reasoningEfforts.at(-1)!,
  };
}

/** Resolve a preference for a new request on this node, without changing the saved preference. */
export function availableAgentSelection(options: AgentOptions, rawModel: unknown, rawEffort: unknown): AgentSelection {
  const modelId = typeof rawModel === "string" ? rawModel.trim() : "";
  const model = options.models.find((candidate) => candidate.id === modelId);
  if (!model) return { ...options.defaults };
  const effort = typeof rawEffort === "string" ? rawEffort.trim() : "";
  return {
    model: model.id,
    reasoningEffort: model.reasoningEfforts.includes(effort)
      ? effort
      : model.defaultReasoningEffort && model.reasoningEfforts.includes(model.defaultReasoningEffort)
        ? model.defaultReasoningEffort : model.reasoningEfforts.at(-1)!,
  };
}

/** Gemini is supplied only by an authenticated execution node, never fallback data. */
export function mergeEngineOptions(codex: AgentOptions, gemini: AgentOptions | null | undefined, claude?: AgentOptions | null): AgentOptions {
  const codexModels = codex.models.filter(model => engineForModel(model.id) === "codex");
  const extra = (gemini?.models ?? []).filter(model => engineForModel(model.id) === "antigravity" && model.reasoningEfforts.length > 0);
  const claudeModels = (claude?.models ?? []).filter(model => engineForModel(model.id) === "claude");
  const models = [...codexModels, ...extra, ...claudeModels];
  const ids = new Set<string>();
  const reasoning = [...codex.reasoningEfforts, ...(gemini?.reasoningEfforts ?? []), ...(claude?.reasoningEfforts ?? [])].filter(option => {
    if (ids.has(option.id)) return false; ids.add(option.id); return true;
  });
  return { models, reasoningEfforts: reasoning, defaults: codex.defaults };
}
