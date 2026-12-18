import { X } from 'lucide-react';
import { dismissKey, dismissQuestion, hiddenQuestions } from './final-choice-dismissal';
import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { api, isApiErrorStatus, type FinalChoiceSource } from './api';

export function FinalChoices({ source, conversationId, refresh }: {
  source: FinalChoiceSource; conversationId: string; refresh: () => Promise<void>;
}) {
  const locked = useRef(false);
  const [hidden, setHidden] = useState(() => hiddenQuestions(conversationId, source.messageId));
  useEffect(() => {
    const refreshHidden = (event: StorageEvent) => {
      if (event.key === dismissKey(conversationId)) setHidden(hiddenQuestions(conversationId, source.messageId));
    };
    window.addEventListener('storage', refreshHidden);
    return () => window.removeEventListener('storage', refreshHidden);
  }, [conversationId, source.messageId]);
  const [selection, setSelection] = useState<{ question: number; option: string } | null>(null);
  const [feedback, setFeedback] = useState('');
  async function choose(question: number, option: string) {
    if (locked.current || hidden.includes(question)) return;
    locked.current = true;
    setSelection({ question, option });
    setFeedback('发送中…');
    try {
      await api.replyFinalChoice(conversationId, source.jobId, source.messageId, question, option);
      setFeedback('已发送');
    } catch (error) {
      setFeedback(isApiErrorStatus(error, 409) ? '这道问题已失效。' : '送达情况待核对，请刷新会话。');
    }
    await refresh();
  }
  if (source.questions.every((_, index) => hidden.includes(index))) return null;
  return <section className="final-choices" aria-label="当前回复选项">
    {source.questions.map((q, index) => hidden.includes(index) ? null : <div className="final-question" key={index}>
      <div className="final-choice-title">
        <button className="final-choice-ignore" type="button" aria-label="忽略此问题" title="忽略此问题"
          disabled={selection !== null} onClick={() => {
            if (!locked.current) setHidden(dismissQuestion(conversationId, source.messageId, index));
          }}><X aria-hidden size={18}/></button>
        <span className="reply-status reply-status-pending">待你确认</span>{' '}
        <ReactMarkdown allowedElements={['strong', 'em']} unwrapDisallowed>{q.title}</ReactMarkdown>
      </div>
      <div className="process-choice-buttons">{q.options.map(option =>
        <button type="button" key={option} disabled={selection !== null}
          aria-pressed={selection?.question === index && selection.option === option}
          onClick={() => void choose(index, option)}>{option}</button>)}</div>
    </div>)}
    {feedback && <small role="status">{feedback}</small>}
  </section>;
}
