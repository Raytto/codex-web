import { useCallback, useEffect, useRef, useState } from 'react';
import { Gauge, LoaderCircle, RefreshCw } from 'lucide-react';
import { api } from './api';
import type { ClaudeUsage, ClaudeUsageWindowId } from '../server/claude-usage-types';
import './claude-usage.css';

const names: Record<ClaudeUsageWindowId, string> = { five_hour: '5 小时额度', seven_day: '7 天额度', seven_day_sonnet: 'Sonnet · 7 天', seven_day_opus: 'Opus · 7 天' };
const time = (value: string) => new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const percent = (value: number) => value > 0 && value < .1 ? '<0.1%' : value > 99.9 && value < 100 ? '>99.9%' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(value) + '%';

/** Mounted only in the open Claude conversation menu. No cross-engine polling. */
export function ClaudeUsagePanel({ executorId }: { executorId: string }) {
  const [snapshot, setSnapshot] = useState<{ executorId: string; value: ClaudeUsage } | null>(null);
  const [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const generation = useRef(0), pending = useRef(false);
  const refresh = useCallback(async (force = false) => {
    if (pending.current) return;
    const current = generation.current;
    pending.current = true; setLoading(true);
    try {
      const value = await api.claudeUsage(executorId, force);
      if (current === generation.current) { setSnapshot({ executorId, value }); setError(''); }
    } catch (reason) {
      if (current === generation.current) setError(reason instanceof Error ? reason.message : 'Claude Code 用量暂不可用。');
    } finally {
      if (current === generation.current) { pending.current = false; setLoading(false); }
    }
  }, [executorId]);
  useEffect(() => {
    generation.current++; pending.current = false; setSnapshot(null); setError(''); void refresh();
    const visible = () => { if (document.visibilityState === 'visible') void refresh(); };
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ executorId?: string }>).detail?.executorId !== executorId) return;
      generation.current++; pending.current = false; setSnapshot(null); setError(''); void refresh();
    };
    const timer = window.setInterval(visible, 60_000);
    document.addEventListener('visibilitychange', visible); window.addEventListener('codex-web-models-changed', changed);
    return () => { generation.current++; pending.current = false; clearInterval(timer); document.removeEventListener('visibilitychange', visible); window.removeEventListener('codex-web-models-changed', changed); };
  }, [executorId, refresh]);
  const value = snapshot?.executorId === executorId ? snapshot.value : null;
  return <section className="claude-usage" aria-label="Claude Code 用量">
    <div className="claude-usage-heading"><span><Gauge size={15} />Claude Code 额度</span><button type="button" aria-label="刷新 Claude Code 用量" title="刷新用量（最多每分钟一次）" disabled={loading} onClick={() => void refresh(true)}>{loading ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}</button></div>
    {value?.accountLabel && <p>当前账号：{value.accountLabel}</p>}
    {!value && !error && <p role="status">正在读取用量…</p>}
    {(error || value?.error) && <p className="claude-usage-error" role="status">{error || value?.error}{error && value?.updatedAt ? ' 以下为上次成功读取的数据。' : ''}</p>}
    {value?.windows.map(window => {
      const expired = window.resetsAt !== null && Date.parse(window.resetsAt) <= Date.now();
      return <div className="claude-usage-window" key={window.id}>
        <div><span>{names[window.id]}</span><strong>{expired ? '等待更新' : window.usedPercent === null ? '暂未提供' : `剩余 ${percent(Math.max(0, 100 - window.usedPercent))}`}</strong></div>
        {!expired && window.usedPercent !== null && <small>已用 {percent(window.usedPercent)}</small>}
        <small>{window.resetsAt ? expired ? '已到重置时间，请刷新用量' : `重置：${time(window.resetsAt)}` : '重置时间：暂未提供'}</small>
      </div>;
    })}
    {value && <p className="claude-usage-timestamp">数据更新：{value.updatedAt ? time(value.updatedAt) : '暂无成功记录'}{value.retryAt && Date.parse(value.retryAt) > Date.now() && <><br />下次可刷新：{time(value.retryAt)}</>}<br />额度按账号共享；时间按本地时区显示</p>}
  </section>;
}
