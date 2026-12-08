import { useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { api, isApiErrorStatus, type FinalChoiceSource } from './api';

export function FinalChoices({ source, conversationId, refresh }: {
  source: FinalChoiceSource; conversationId: string; refresh: () => Promise<void>;
}) {
  const locked = useRef(false);
  const [selection, setSelection] = useState<{ question: number; option: string } | null>(null);
  const [feedback, setFeedback] = useState('');
  async function choose(question: number, option: string) {
    if (locked.current) return;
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
  return <section className="final-choices" aria-label="当前回复选项">
    {source.questions.map((q, index) => <div key={index}>
      <div className="final-choice-title"><ReactMarkdown allowedElements={['strong', 'em']} unwrapDisallowed>{q.title}</ReactMarkdown></div>
      <div className="process-choice-buttons">{q.options.map(option =>
        <button type="button" key={option} disabled={selection !== null}
          aria-pressed={selection?.question === index && selection.option === option}
          onClick={() => void choose(index, option)}>{option}</button>)}</div>
    </div>)}
    {feedback && <small role="status">{feedback}</small>}
  </section>;
}
