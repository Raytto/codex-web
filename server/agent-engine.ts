import { engineForModel as workerEngineForModel, type AgentEngineId as WorkerEngineId } from "../remote-worker/src/agent-engine.js";

/** The host adds Claude without changing the released Remote Worker protocol. */
export type AgentEngineId = WorkerEngineId | "claude";
export function engineForModel(model: string | null | undefined): AgentEngineId {
  return model?.startsWith("claude:") ? "claude" : workerEngineForModel(model);
}
