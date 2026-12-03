import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import type { DeploymentPhase, DeploymentStatus } from "./api";
import { DEPLOYMENT_STEP_LABELS } from "../server/deployment-progress";

export function deploymentStepLabel(status: DeploymentStatus): string | null {
  const step = status.stepHistory?.at(-1);
  return status.phase === "promoting" && step && !step.finishedAt ? DEPLOYMENT_STEP_LABELS[step.step] : null;
}

function elapsed(start: string | null | undefined, end: number): string {
  if (!start || !Number.isFinite(Date.parse(start))) return "运行时间待确认";
  const seconds = Math.max(0, Math.floor((end - Date.parse(start)) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function DeploymentDetails({ status }: { status: DeploymentStatus }) {
  const [now, setNow] = useState(Date.now);
  const active = deploymentPhaseIsActive(status.phase);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return <div className="deployment-details">
    {status.stepHistory?.length ? <div className="deployment-substeps" aria-label="生产切换明细">
      {status.stepHistory.map((step, index) => <div className={`deployment-step-row ${step.outcome === "failed" ? "step-failed" : ""}`} key={`${step.step}-${index}`}>
        <div><strong>{DEPLOYMENT_STEP_LABELS[step.step]}</strong><small>{step.outcome === "failed" ? "失败 · " : step.finishedAt ? "完成 · " : "进行中 · "}{elapsed(step.startedAt, step.finishedAt ? Date.parse(step.finishedAt) : now)}</small></div>
        {step.step === "database_backup" && step.totalUnits !== undefined && step.completedUnits !== undefined && <div className="deployment-copy-progress">
          <progress max={step.totalUnits} value={step.completedUnits} aria-label="数据库页复制进度" />
          <small>{Math.floor(step.completedUnits / step.totalUnits * 100)}% · {step.completedUnits.toLocaleString()} / {step.totalUnits.toLocaleString()} 页</small>
        </div>}
      </div>)}
    </div> : null}
    {status.runningJobCount !== undefined && <div className="deployment-blockers">
      <strong>{status.phase === "waiting_for_jobs" ? "等待完成" : "切换前需等待"}：{status.runningJobCount} 个任务</strong>
      {(status.blockers ?? []).map((job) => <div key={job.jobId} className="deployment-blocker"><span>{job.title}</span><small>{job.executor} · 已运行 {elapsed(job.startedAt, now)}{job.lastActivityAt && ` · 上次更新于 ${new Date(job.lastActivityAt).toLocaleTimeString()}`}</small></div>)}
      {status.runningJobCount > 0 && <p>当前任务继续运行。全部退出后，发布器将复核是否可以切换；等待时限由部署协调器配置，超时将延期发布。</p>}
    </div>}
  </div>;
}

const DEPLOYMENT_STAGES: Array<{ phase: DeploymentPhase; label: string }> = [
  { phase: "queued", label: "请求入队" },
  { phase: "building", label: "候选构建" },
  { phase: "candidate_ready", label: "候选就绪" },
  { phase: "waiting_for_jobs", label: "等待当前任务完成" },
  { phase: "promoting", label: "生产切换" },
  { phase: "health_check", label: "健康检查" },
];

function deploymentStageNumber(phase: DeploymentPhase): number {
  if (phase === "deployed") return DEPLOYMENT_STAGES.length;
  const index = DEPLOYMENT_STAGES.findIndex((stage) => stage.phase === phase);
  return index >= 0 ? index + 1 : 0;
}

function deploymentPhaseLabel(status: DeploymentStatus): string {
  if (status.phase === "deployed") return "最近发布已完成";
  if (status.phase === "failed") return "发布失败";
  if (status.phase === "conflict") return "发布冲突";
  if (status.phase === "deferred") return "发布已延期";
  return deploymentStepLabel(status) ?? DEPLOYMENT_STAGES.find((stage) => stage.phase === status.phase)?.label ?? "发布处理中";
}

function deploymentStatusTone(status: DeploymentStatus): "active" | "success" | "error" {
  if (status.phase === "deployed") return "success";
  if (["failed", "conflict", "deferred"].includes(status.phase)) return "error";
  return "active";
}

export function deploymentPhaseIsActive(phase: DeploymentPhase): boolean {
  return !["idle", "deployed", "superseded", "conflict", "deferred", "failed"].includes(phase);
}

export function DeploymentStatusPanel({ status }: { status: DeploymentStatus }) {
  const tone = deploymentStatusTone(status);
  const position = deploymentStageNumber(status.phase);
  const history = status.phaseHistory ?? [];
  return <details className={`deployment-status deployment-status-${tone}`} role="status">
    <summary title={status.message}>
      <span className="deployment-status-dot" aria-hidden="true" />
      <span className="deployment-status-copy"><strong>发布 {position}/{DEPLOYMENT_STAGES.length}</strong><small>{deploymentPhaseLabel(status)}</small></span>
      {tone === "active" && <LoaderCircle className="spin" size={13} />}
      {status.requestId !== null && <span className="deployment-request">#{status.requestId}</span>}
    </summary>
    <div className="deployment-status-panel">
      <div className="deployment-status-heading"><strong>{status.message}</strong>
        {status.targetSha && <code title={status.targetSha}>{status.targetSha.slice(0, 7)}</code>}
      </div>
      <ol>{DEPLOYMENT_STAGES.map((stage, index) => {
        const visited = history.some(entry => entry.phase === stage.phase);
        const done = status.phase === "deployed" || index + 1 < position || (visited && stage.phase !== status.phase);
        const current = !done && index + 1 === position;
        const state = done ? "done" : current && tone === "error" ? "failed" : current ? "current" : "";
        return <li key={stage.phase} className={state}><span aria-hidden="true" />{stage.label}</li>;
      })}</ol>
      <DeploymentDetails status={status} />
      {status.errorSummary && <p className="deployment-status-error">{status.errorSummary}</p>}
    </div>
  </details>;
}
