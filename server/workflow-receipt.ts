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
const releaseRule = "同会话的追问、待发、转写和引导归同一任务，须与续跑和重试一起处理完。若补充须等本轮退出才能投递，请以“处理中”结束本轮，队列将接续原任务。complete 只申请完成，执行退出且成功后才释放名额。新补充会撤销收尾。";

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
