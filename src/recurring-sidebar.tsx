import { useState } from "react";
import { CalendarClock, ChevronDown, Pause, Repeat2 } from "lucide-react";
import type { RecurringTask } from "./recurring-types";
import "./recurring-tasks.css";

export const recurringState = (s: RecurringTask["state"]) => ({ active: "已启用", paused: "已暂停", completed: "已完成" })[s];

export function RecurringSidebar({ tasks, selected, onOpen }: { tasks: RecurringTask[]; selected: string | null; onOpen: (id: string | null) => void }) {
  const [expanded, setExpanded] = useState(false);
  if (!tasks.length) return null;
  return <div className="recurring-sidebar"><button className="recurring-group" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><Repeat2 size={15} /><span>{tasks.some(t=>t.schedule.kind==='once')?'定时任务':'周期任务'}（{tasks.length}）</span><ChevronDown size={14} style={{ transform: expanded ? undefined : "rotate(-90deg)" }} /></button>{expanded && <div className="recurring-children">{tasks.map(t => <button key={t.id} className={selected === t.id ? "selected" : ""} onClick={() => onOpen(t.id)} title={`${t.name} · ${recurringState(t.state)}`}><CalendarClock size={14} /><span>{t.name}</span>{t.state !== "active" && <Pause size={12} aria-label={recurringState(t.state)} />}</button>)}<button className="recurring-manage" onClick={() => onOpen(null)}>管理定时任务</button></div>}</div>;
}
