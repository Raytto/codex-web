import { fileURLToPath } from 'node:url';
import { claudeCommand, type ClaudeRuntime } from './claude-runtime.js';
import type { ClaudeUsage, ClaudeUsageRead, ClaudeUsageWindowId } from './claude-usage-types.js';

const WINDOWS: ClaudeUsageWindowId[] = ['five_hour', 'seven_day', 'seven_day_sonnet', 'seven_day_opus'];
const object = (v: unknown): Record<string, unknown> | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
/** Accept only measured values. Absent or invalid percentages never become 0%. */
export function parseClaudeUsage(body: unknown): ClaudeUsageRead {
  const root = object(body);
  if (!root || !WINDOWS.some(id => id in root)) return { ok: false, reason: 'unavailable' };
  const windows = WINDOWS.flatMap(id => {
    const row = object(root[id]); if (!row) return [];
    const usedPercent = typeof row.utilization === 'number' && Number.isFinite(row.utilization) && row.utilization >= 0 && row.utilization <= 1000 ? row.utilization : null;
    const date = typeof row.resets_at === 'string' && Number.isFinite(Date.parse(row.resets_at)) ? new Date(row.resets_at).toISOString() : null;
    return [{ id, usedPercent, resetsAt: date }];
  });
  return { ok: true, windows };
}

export async function readClaudeUsage(runtime: ClaudeRuntime): Promise<ClaudeUsageRead> {
  // Account reads have no task tools or writable project. In particular, never
  // forward a maintenance job's CWW/PPAGENT identity into this account process.
  const env = Object.fromEntries(Object.keys(process.env).filter(k => k.startsWith('CWW_') || k.startsWith('PPAGENT_') || k.startsWith('CODEX_WEB_AUTOMATION_') || /^CODEX_WEB_.*_CLI$/.test(k)).map(k => [k, undefined]));
  try {
    const result = await claudeCommand([fileURLToPath(new URL('./claude-usage-worker.js', import.meta.url))], {
      runtime: { ...runtime, executable: process.execPath }, cwd: runtime.home, env,
    }, 40_000);
    if (result.code !== 0) return { ok: false, reason: 'unavailable' };
    const value = JSON.parse(result.stdout) as ClaudeUsageRead;
    if (value.ok === true && Array.isArray(value.windows)) {
      if (!value.windows.length) return { ok: true, windows: [] };
      return parseClaudeUsage(Object.fromEntries(value.windows.filter(w => WINDOWS.includes(w.id)).map(w => [w.id, { utilization: w.usedPercent, resets_at: w.resetsAt }])));
    }
    if (value.ok === false && ['auth', 'rate_limited', 'unavailable'].includes(value.reason)) return value;
  } catch { /* Native stderr and HTTP bodies can contain secrets; never forward. */ }
  return { ok: false, reason: 'unavailable' };
}

type Account = { id: string; label: string; runtime: ClaudeRuntime };
type Entry = { data: ClaudeUsage; nextAutomatic: number; nextManual: number };
export class ClaudeUsageService {
  private cache = new Map<string, Entry>();
  private pending = new Map<string, Promise<ClaudeUsage>>();
  constructor(private query = readClaudeUsage, private now = Date.now) {}
  busy(id: string) { return this.pending.has(id); }
  forget(id: string) { this.cache.delete(id); }
  private view(entry: Entry): ClaudeUsage {
    const expired = entry.data.windows.some(w => w.resetsAt && Date.parse(w.resetsAt) <= this.now());
    return { ...entry.data, windows: entry.data.windows.map(w => ({ ...w })),
      state: expired && entry.data.state === 'fresh' ? 'stale' : entry.data.state,
      ...(expired && !entry.data.error ? { error: '部分额度已到重置时间，等待新的用量数据。' } : {}),
    };
  }
  async get(account: Account | null, refresh = false): Promise<ClaudeUsage> {
    if (!account) return { accountId: null, accountLabel: null, state: 'unavailable', windows: [], updatedAt: null, checkedAt: null, retryAt: null, error: '此节点尚未登录 Claude Code。' };
    const waiting = this.pending.get(account.id); if (waiting) return waiting;
    const previous = this.cache.get(account.id);
    if (previous && this.now() < (refresh ? previous.nextManual : previous.nextAutomatic)) return this.view(previous);
    const work = this.load(account, previous).finally(() => this.pending.delete(account.id));
    this.pending.set(account.id, work); return work;
  }
  private async load(account: Account, previous?: Entry): Promise<ClaudeUsage> {
    let result: ClaudeUsageRead;
    try { result = await this.query(account.runtime); } catch { result = { ok: false, reason: 'unavailable' }; }
    const now = this.now(), checkedAt = new Date(now).toISOString();
    let entry: Entry;
    if (result.ok) {
      const provided = result.windows.some(w => w.usedPercent !== null || w.resetsAt !== null);
      entry = { data: { accountId: account.id, accountLabel: account.label, state: provided ? 'fresh' : 'unavailable', windows: result.windows, updatedAt: checkedAt, checkedAt, retryAt: null,
        ...(!provided ? { error: 'Claude 暂未提供此账号的套餐额度。' } : {}) }, nextAutomatic: now + 300_000, nextManual: now + 60_000 };
    } else {
      const retrySeconds = result.reason === 'rate_limited' && Number.isFinite(result.retryAfterSeconds) ? Math.min(3600, Math.max(300, result.retryAfterSeconds!)) : 300;
      const retryAt = new Date(now + retrySeconds * 1000).toISOString();
      const last = result.reason === 'auth' ? null : previous?.data;
      const error = result.reason === 'auth' ? 'Claude 用量授权未通过，请在账号设置核验登录状态。'
        : result.reason === 'rate_limited' ? 'Claude 用量查询暂时限流，请稍后刷新。' : 'Claude 用量暂时无法更新，请稍后刷新。';
      entry = { data: { accountId: account.id, accountLabel: account.label, state: last?.updatedAt ? 'stale' : 'unavailable', windows: last?.windows ?? [], updatedAt: last?.updatedAt ?? null, checkedAt, retryAt,
        error: error + (last?.updatedAt ? ' 以下为上次成功读取的数据。' : '') }, nextAutomatic: Date.parse(retryAt), nextManual: Date.parse(retryAt) };
    }
    this.cache.set(account.id, entry); return this.view(entry);
  }
}
