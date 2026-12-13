import { choiceQuestions, type ChoiceQuestion } from '../remote-worker/src/conversation-choices.js';
import type { AppDatabase } from './db.js';

type Question = Pick<ChoiceQuestion, 'title' | 'options'>;
export type FinalChoiceBinding = {
  state: 'pending' | 'answered' | 'withdrawn' | 'superseded';
  sourceSeq?: number;
  question?: Question;
};

export function finalChoiceInstructions(jobId: string) {
  return `\n<pp_agent_final_choice>仅当本轮涉及需要用户单选的问题时使用。若最终仍等待此前 request_user_input_async 的同一道题，在最终正文最后另起一行写 <!-- pp-choice ${jobId} {"state":"pending","title":"阶段题目的完整原文"} -->。正文可以自然改述，平台从本轮原题恢复按钮。若最终首次提出或换成新的单选题，使用 {"state":"new","title":"新问题","options":["选项原文1","选项原文2"]}。已经收到答复、撤回、完成或改为开放式问题时分别使用 {"state":"answered"} 或 {"state":"withdrawn"}。仅在确实待本人选择时保留，不新增确认步骤。此行不作为可见正文。</pp_agent_final_choice>\n`;
}

export function readFinalChoiceBinding(db: AppDatabase, jobId: string, conversationId: string, text: string):
  { content: string; binding?: FinalChoiceBinding } {
  const marker = /(?:^|\n)<!-- pp-choice ([\w-]+) ([^\n]{1,32000}) -->\s*$/u.exec(text);
  if (!marker || marker[1] !== jobId) return { content: text };
  const content = text.slice(0, marker.index).trimEnd();
  const closed = (state: FinalChoiceBinding['state'] = 'withdrawn') => ({ content, binding: { state } });
  let data;
  try { data = JSON.parse(marker[2]); } catch { return closed(); }
  if (!data || typeof data !== 'object' || !content) return closed();
  if (data.state === 'answered') return closed('answered');
  if (!['pending','new'].includes(data.state) || typeof data.title !== 'string') return closed();
  const badge = /^\[([^\]]+)\]\(#pp-status-\w+\)/.exec(content.trimStart());
  if (badge && !['待你反馈','待你确认'].includes(badge[1])) return closed();
  if (/多选|同时选择|select all|check all/i.test(data.title)) return closed();
  // A newer native question supersedes the previous set. Ordinary progress
  // cannot replace it. The explicit final reference must identify one title.
  const row = db.sqlite.prepare(`SELECT seq,created_at,json_extract(payload,'$.questions') AS questions
    FROM job_events WHERE job_id=? AND event_type='progress' AND json_extract(payload,'$.label')='阶段反馈'
    AND json_type(payload,'$.questions')='array' ORDER BY seq DESC LIMIT 1`).get(jobId);
  const matches = row && choiceQuestions(JSON.parse(String(row.questions))).filter(q => q.title === data.title);
  if (data.state === 'new') {
    const [question] = choiceQuestions([data]);
    if (!question) return closed();
    if (!matches?.length) return {content, binding:{state:'pending', question}};
    if (matches.length !== 1 || JSON.stringify(matches[0].options) !== JSON.stringify(question.options)) return closed('superseded');
  }
  if (!row || matches?.length !== 1) return closed('superseded');
  // A repeated title cannot identify which occurrence the final meant.
  // Fail closed even when both questions happen to offer the same labels.
  const duplicate = db.sqlite.prepare(`SELECT 1 FROM job_events e, json_each(e.payload,'$.questions') q
    WHERE e.job_id=? AND e.seq<? AND e.event_type='progress'
      AND json_extract(e.payload,'$.label')='阶段反馈'
      AND q.type='object' AND json_extract(q.value,'$.title')=? LIMIT 1`).get(jobId,row.seq,data.title);
  if (duplicate) return closed('superseded');
  if (db.sqlite.prepare("SELECT 1 FROM messages WHERE conversation_id=? AND role='user' AND is_internal=0 AND created_at>=? LIMIT 1")
    .get(conversationId, row.created_at)) return closed('answered');
  return {content, binding: {state:'pending', sourceSeq:Number(row.seq), question:matches[0]}};
}
