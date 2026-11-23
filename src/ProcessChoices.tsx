import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type JobEvent, type Message } from './api';
import { choicesForActivity, choiceMessageId } from '../remote-worker/src/conversation-choices';

export function ProcessChoices({ activity, jobId, messages, markdown }: { activity: JobEvent; jobId?: string; messages: Message[]; markdown: (text: string) => ReactNode }) {
  const questions = choicesForActivity(activity);
  const [token, setToken] = useState('');
  const [sent, setSent] = useState<Record<number, string>>({});
  const [receipts, setReceipts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const eligible = Boolean(jobId && activity.seq !== undefined && questions.length);
  useEffect(() => {
    if (!eligible || !jobId) return;
    let mounted = true;
    void api.choiceSession(jobId).then(r => { if (mounted) { setReceipts(Object.fromEntries((r.replies ?? []).map(m => [m.id,m.content]))); setToken(r.token); } }).catch(() => {});
    return () => { mounted = false; };
  }, [eligible, jobId]);
  const choose = async (index: number, option: string) => {
    if (locked.current || !token || !jobId || activity.seq === undefined) return;
    locked.current = true; setBusy(true);
    try {
      const result = await api.replyChoice(jobId, activity.seq, index, option, token);
      setSent(old => ({ ...old, [index]: result.message.content }));
      locked.current = false;
    } catch { setError('发送结果未确认，请核对当前任务。此处不会重复发送，可继续使用普通输入框。'); }
    finally { setBusy(false); }
  };
  if (!questions.length || !jobId || !token) return <>{markdown(activity.detail ?? '')}</>;
  const render = (index: number) => {
    const q = questions[index];
    const messageId = choiceMessageId(jobId, activity.seq!, index);
    const selected = sent[index] ?? messages.find(m => m.id === messageId && m.role === 'user')?.content ?? receipts[messageId];
    return <div className="process-choice" key={index}>
      {q.start === undefined && <p>{q.title}</p>}
      {selected ? <ul>{q.options.map(option => <li key={option}>{selected === option ? '（已选择）' : ''}{option}</li>)}</ul>
        : <div className="process-choice-buttons">{q.options.map(option => <button type="button" key={option} disabled={busy || Boolean(error)} onClick={() => void choose(index, option)}>{option}</button>)}</div>}
    </div>;
  };
  const positioned = questions.map((q, index) => ({q,index})).filter(({q}) => q.start !== undefined).sort((a,b) => a.q.start! - b.q.start!);
  const nodes: ReactNode[] = []; let cursor = 0;
  for (const {q,index} of positioned) {
    if (q.start! < cursor) continue;
    nodes.push(<div key={`text-${index}`}>{markdown((activity.detail ?? '').slice(cursor, q.start))}</div>, render(index)); cursor = q.end!;
  }
  nodes.push(<div key="tail">{markdown((activity.detail ?? '').slice(cursor))}</div>);
  for (let index=0;index<questions.length;index++) if (questions[index].start === undefined) nodes.push(render(index));
  return <>{nodes}{error && <p className="process-choice-error" role="alert">{error}</p>}</>;
}
