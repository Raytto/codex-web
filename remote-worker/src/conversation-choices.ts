/** Ephemeral presentation of completed commentary. Never a pending question queue. */
export type ChoiceQuestion = { title: string; options: string[]; start?: number; end?: number };
export function choiceQuestions(value: unknown): ChoiceQuestion[] {
  if (!Array.isArray(value) || value.length > 32) return [];
  const result: ChoiceQuestion[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return [];
    const q = raw as Record<string, unknown>;
    if (typeof q.title !== 'string' || !q.title.trim() || !Array.isArray(q.options)
      || q.options.length < 2 || q.options.length > 64 || q.isBlocking === true
      || q.options.some(o => typeof o !== 'string' || !o.trim() || o.length > 8000)
      || new Set(q.options).size !== q.options.length) return [];
    result.push({ title: q.title, options: q.options as string[] });
  }
  return result;
}
export function choiceMetadata(item: Record<string, unknown>): Record<string, unknown> {
  const questions = choiceQuestions(item.questions);
  // Native request_user_input_async emits a completed agent message with
  // phase=final_answer and delivery=async while the same turn keeps running.
  // Only that explicit structured async shape overrides the final-answer guard.
  const finalSource = item.isBlocking === true || item.delivery === 'async' || item.phase === 'commentary'
    ? { finalChoiceEligible: false }
    : { finalChoiceEligible: true, ...(questions.length ? { finalQuestions: questions } : {}) };
  if (item.isBlocking === true || (item.phase === 'final_answer'
    && !(item.delivery === 'async' && questions.length))) return { choiceEligible: false, ...finalSource };
  return { ...(questions.length ? { questions } : {}), ...finalSource };
}
export function choicesForActivity(activity: { kind?: string; label?: string; detail?: string; questions?: unknown; choiceEligible?: boolean }): ChoiceQuestion[] {
  if (activity.kind !== 'update' || activity.label !== '阶段反馈' || activity.choiceEligible === false) return [];
  const structured = choiceQuestions(activity.questions);
  const text = activity.detail ?? '';
  // Only a complete, flat list following an explicit request to choose. Code,
  // quoted text, nested lists and multi-line items stay ordinary Markdown.
  const lines = text.split('\n'); let offset = 0;
  const spans = lines.map(line => { const start = offset; offset += line.length + 1; return { line, start, end: offset - 1 }; });
  const lists: ChoiceQuestion[] = [];
  for (let i = 0; i < spans.length; i++) {
    const match = /^(?:[-+*]|\d+[.)]) ([^\n]+)$/.exec(spans[i].line);
    if (!match) continue;
    const start = i; const options: string[] = [];
    while (i < spans.length) { const m = /^(?:[-+*]|\d+[.)]) ([^\n]+)$/.exec(spans[i].line); if (!m) break; options.push(m[1]); i++; }
    let prior = start - 1; while (prior >= 0 && !spans[prior].line.trim()) prior--;
    const title = spans[prior]?.line ?? '';
    const explicit = /(?:请选择|请选|请(?:确认|决定).*(?:哪|一项|一种|一个)|(?:用|采用)哪|选择(?:哪|一|以下)|选哪|选一个|二选一|三选一|你(?:更|想|要|希望).*(?:哪|选)|which .*?(?:prefer|choose)|choose (?:one|an? option)|select one)/i.test(title);
    const alternative = /(?:你|您)[^。！？?\n]+还是[^。！？?\n]+[？?]/.test(title);
    const bounded = i === spans.length || !spans[i].line.trim();
    if (options.length >= 2 && options.length <= 64 && bounded && !/[`~]{3}|^\s*>|^ {2,}\S/m.test(text)
      && options.every(o => !/^\[[ xX]\]/.test(o)) && new Set(options).size === options.length) {
      if (((explicit || alternative) && !/多选|可同时|步骤|清单|checklist|select all|multiple choices/i.test(title)) || structured.some(q => JSON.stringify(q.options) === JSON.stringify(options))) lists.push({ title, options, start: spans[start].start, end: spans[i - 1].end });
    }
  }
  if (structured.length) return structured.map(q => ({ ...q, ...lists.find(l => JSON.stringify(l.options) === JSON.stringify(q.options)), title: q.title }));
  return lists.length === 1 ? lists : [];
}
export function choiceMessageId(jobId: string, seq: number, question: number): string { return `choice-${jobId}-${seq}-${question}`; }
