// Only used between clicking New and the first acknowledged conversation draft.
// sessionStorage keeps tabs and accounts isolated and survives a reload in flight.
export type OpeningDraft = { scope: string; content: string };
const key = (account: string, project: string) => `codex-web:${account}:opening:${project}`;

export function readOpeningDraft(account: string, project: string): OpeningDraft | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key(account, project)) ?? 'null');
    return saved && /^opening:[0-9a-f-]{36}$/.test(saved.scope) && typeof saved.content === 'string' ? saved : null;
  } catch { return null; }
}
export function writeOpeningDraft(account: string, project: string, draft: OpeningDraft) {
  try { sessionStorage.setItem(key(account, project), JSON.stringify(draft)); } catch { /* The in-memory editor remains usable. */ }
}
export function forgetOpeningDraft(account: string, project: string, scope: string) {
  if (readOpeningDraft(account, project)?.scope !== scope) return;
  try { sessionStorage.removeItem(key(account, project)); } catch { /* Storage may be disabled. */ }
}
