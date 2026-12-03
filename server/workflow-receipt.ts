import type { WorkflowRow } from "./workflow-store.js";

const completionSchema = {
  revision: "先 status 获取当前 revision",
  evidence: {
    kind: "design | artifact | deployment",
    summary: "目标与实际结果",
    functionalVerified: true,
    cleanupVerified: true,
    backgroundWorkFinished: true,
    checks: [{ name: "实际验证项目", passed: true }],
    releases: "deployment 必填 [{instance: 注册实例名, requestId: 发布编号, sha: 完整SHA}]；必须已有 accepted/cleaned 回执",
  },
};
const releaseRule = "complete 只申请完成；当前目标验收后可完成；普通排队项不影响本次成功，执行退出且成功后自动独立登记；本任务续跑、重试及已投递引导仍须完成";

/** Model-facing projection only. Durable rows, evidence and audit events stay intact. */
export function workflowReceipt(row: WorkflowRow, action: string, capacity: number) {
  const { id, revision, epoch, state, phase, reason, closing_job } = row;
  return {
    workflow: {
      id, revision, epoch, state, phase,
      ...(reason ? { reason } : {}),
      ...(closing_job ? { closing_job } : {}),
    },
    capacity,
    // Stateless recovery: status ALWAYS returns the contract, including after
    // compaction, reconnect or restart. Never depend on a "seen once" cache.
    ...(action === "status" ? { completionSchema, releaseRule } : {}),
    ...(action !== "status" && state === "closing" ? { releaseRule } : {}),
  };
}
