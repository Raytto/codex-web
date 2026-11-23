import { useEffect, useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { api } from "./api";
import type { RecurringRun, RecurringTask } from "./recurring-types";

const statuses: Record<string, string> = { feedback: "等待反馈", skipped: "已跳过", queued: "排队中", running: "执行中", completed: "已完成", succeeded: "已完成", failed: "失败", cancelled: "已停止", interrupted: "已中断", deleted: "会话已删除" };

export function RecurringHistory({ task, onConversation }: { task: RecurringTask; onConversation: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return <details className="recurring-history" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span><strong>运行记录</strong><small>展开查看，每页 5 条</small></span><ChevronDown size={18} /></summary>
    {open && <HistoryPage task={task} onConversation={onConversation} />}
  </details>;
}

function HistoryPage({ task, onConversation }: { task: RecurringTask; onConversation: (id: string) => void }) {
  const [cursors, setCursors] = useState<Array<string | null>>([null]);
  const [runs, setRuns] = useState<RecurringRun[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const cursor = cursors[cursors.length - 1];
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(""); setRuns([]); setNextCursor(null);
    void api.recurringRuns(task.id, cursor, controller.signal).then(result => {
      if (!controller.signal.aborted) { setRuns(result.runs); setNextCursor(result.nextCursor); }
    }).catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "记录读取失败"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [task.id, cursor, attempt]);
  const date = new Intl.DateTimeFormat("zh-CN", { timeZone: task.schedule.timeZone, dateStyle: "medium", timeStyle: "short", hourCycle: "h23" });
  return <div className="recurring-history-body" aria-busy={loading}>
    <div className="recurring-history-tools"><p>每轮的执行状态和会话</p><button type="button" disabled={loading} onClick={() => { setCursors([null]); setAttempt(n => n + 1); }} aria-label="刷新运行记录"><RefreshCw size={16} />刷新</button></div>
    {loading ? <p role="status">正在加载运行记录…</p> : error ? <div role="alert" className="recurring-error"><span>{error}</span><button type="button" onClick={() => setAttempt(n => n + 1)}>重试记录</button></div> : !runs.length ? <p className="recurring-history-empty">{cursor ? "这一页没有更多记录，可返回上一页。" : "还没有执行记录。到达日程时间后，记录会显示在这里。"}</p> : runs.map(run => <div className="recurring-history-row" key={run.id}>
      <time dateTime={run.scheduled_at}>{date.format(new Date(run.scheduled_at))}</time><span>{statuses[run.status] ?? run.status}</span>
      {run.conversation_id && run.status !== "deleted" ? <button type="button" onClick={() => onConversation(run.conversation_id!)}>查看会话</button> : run.reason && <small>{run.reason}</small>}
    </div>)}
    <nav className="recurring-history-pagination" aria-label="运行记录翻页">
      <button type="button" disabled={loading || cursors.length === 1} onClick={() => setCursors(previous => previous.slice(0, -1))}>上一页</button>
      <span aria-live="polite">第 {cursors.length} 页</span>
      <button type="button" disabled={loading || !!error || !nextCursor} onClick={() => { if (nextCursor) setCursors(previous => [...previous, nextCursor]); }}>下一页</button>
    </nav>
  </div>;
}
