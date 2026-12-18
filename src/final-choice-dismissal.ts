// This is a display preference, never an answer. Store only opaque identifiers
// and original indices. The option endpoint validates the original index.
type Dismissals = {message: string; hidden: number[]};
const fallback = new Map<string, Dismissals>();
const prefix = 'codex-web:ignored-final-choice:';
export const dismissKey = (conversation: string) => prefix + conversation;

export function hiddenQuestions(conversation: string, message: string): number[] {
  const key = dismissKey(conversation);
  let record: Dismissals | undefined;
  try { record = JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { /* Storage may be disabled. */ }
  record = fallback.get(key) ?? record;
  return record?.message === message && Array.isArray(record.hidden)
    ? record.hidden.filter(n => Number.isSafeInteger(n) && n >= 0) : [];
}

export function dismissQuestion(conversation: string, message: string, index: number) {
  const key = dismissKey(conversation);
  const hidden = [...new Set([...hiddenQuestions(conversation, message), index])];
  const record = {message, hidden};
  try {
    localStorage.setItem(key, JSON.stringify(record));
    fallback.delete(key);
  } catch { fallback.set(key, record); }
  return hidden;
}
