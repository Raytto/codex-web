import { useRef, useState } from "react";
import { LoaderCircle, RotateCw } from "lucide-react";
import { request, type Message } from "./api";
import "./remote-result.css";

type Delivery = NonNullable<Message["resultDelivery"]>;

export function RemoteResult({ delivery }: { delivery: Delivery }) {
  const [pending, setPending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const { jobId, state, received, total, attempt, reason, expiresAt } = delivery;
  const active = ["sending", "verifying", "retrying"].includes(state);
  const retryable = delivery.retryAllowed ?? (state === "paused" || state === "offline");
  const canStop = !["waiting", "uncertain", "expired", "cancelled", "verifying"].includes(state);
  const heading: Record<Delivery["state"], string> = {
    waiting: "等待远端重连，执行状态尚未确认",
    uncertain: "无法核验本次执行，请检查远端电脑",
    sending: "执行已结束，结果回传中",
    verifying: "文件已收到，正在校验并登记",
    retrying: attempt <= 0 ? "执行已结束，正在等待上传限流解除" : "执行已结束，正在进行第 " + attempt + " 次重试（最多 5 次）",
    offline: "执行已结束，等待远端电脑重连",
    requested: "已请求补传，等待远端电脑响应",
    paused: "执行已结束，结果待补传",
    blocked: "执行已结束，回传需要处理",
    missing: "执行已结束，远端已无可补传的副本",
    expired: "回传保留期已过，正文已保留",
    cancelled: "已停止回传，正文已保留",
  };
  async function submit(action: "retry" | "stop") {
    if (lock.current) return;
    lock.current = true;
    setPending(true); setError("");
    try {
      await request("/jobs/" + encodeURIComponent(jobId) + "/result/" + action, { method: "POST", body: JSON.stringify({ generation: delivery.generation }) });
      setStopping(false);
    } catch {
      setError("未能确认回传状态，请检查连接后重试。");
    } finally { setPending(false); lock.current = false; }
  }
  return <aside className="remote-result" aria-label="远端结果交付">
    <div className="remote-result-title" role="status">
      {active && <LoaderCircle size={15} className="spin" aria-hidden="true" />}{heading[state]}
    </div>
    {total > 0 && !["expired", "cancelled"].includes(state) && <div>已收到 {received} / {total} 个文件{total > received ? "，还缺 " + (total - received) + " 个" : ""}</div>}
    {reason && !["sending", "verifying", "expired", "cancelled"].includes(state) && <div>{reason}</div>}
    {retryable && <div>只补传本次结果，不会再次执行任务。副本保留至 {new Date(expiresAt).toLocaleString("zh-CN")}。</div>}
    {canStop && <div className="remote-result-actions">
      {stopping ? <>
        <span>停止后将清理回传副本，无法再补传。</span>
        <button type="button" disabled={pending} onClick={() => void submit("stop")}>确认停止回传</button>
        <button type="button" disabled={pending} onClick={() => setStopping(false)}>保留副本</button>
      </> : <>
        {retryable && <button type="button" className="remote-result-retry" disabled={pending} onClick={() => void submit("retry")}>
          <RotateCw size={14} aria-hidden="true" />重试回传</button>}
        <button type="button" disabled={pending} onClick={() => setStopping(true)}>停止回传</button>
      </>}
    </div>}
    {error && <div role="alert">{error}</div>}
  </aside>;
}
