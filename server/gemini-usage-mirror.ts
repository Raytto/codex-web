import type { AppDatabase } from './db.js';
import type { AntigravityUsage } from '../remote-worker/src/antigravity-usage-types.js';
import { unavailableAntigravityUsage } from '../remote-worker/src/antigravity-usage.js';

/** A mirror of node-reported snapshots, never credentials or fallback to another node. */
export class GeminiUsageMirror {
  private epochs = new Map<string, number>();
  constructor(private db: AppDatabase) {}
  epoch(user: string, node: string) { return this.epochs.get(`${user}:${node}`) ?? 0; }
  private prefix(node: string) { return `gemini_usage:${node}:`; }
  read(user: string, node: string, account?: string): AntigravityUsage | null {
    const row = this.db.sqlite.prepare('SELECT value FROM user_settings WHERE user_id=? AND key=?').get(user, this.prefix(node) + (account ?? 'active')) as { value: string } | undefined;
    if (!row) return null;
    try { return JSON.parse(row.value) as AntigravityUsage; } catch { return null; }
  }
  remember(user: string, node: string, account: string | undefined, value: AntigravityUsage, epoch: number): AntigravityUsage {
    if (this.epoch(user, node) !== epoch) return unavailableAntigravityUsage(null, 'Google 账号已变更，请刷新用量。');
    const put = this.db.sqlite.prepare('INSERT INTO user_settings(user_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at');
    const keys = new Set([account ?? 'active', ...(value.accountId ? [value.accountId] : [])]);
    for (const key of keys) put.run(user, this.prefix(node) + key, JSON.stringify(value), new Date().toISOString());
    return value;
  }
  invalidate(user: string, node: string): void {
    this.epochs.set(`${user}:${node}`, this.epoch(user, node) + 1);
    // Node identity is bound by authentication before this method is used.
    this.db.sqlite.prepare('DELETE FROM user_settings WHERE user_id=? AND substr(key,1,?)=?').run(user, this.prefix(node).length, this.prefix(node));
  }
  unavailable(user: string, node: string, account?: string): AntigravityUsage {
    const prior = this.read(user, node, account);
    return prior ? { ...prior, state: 'error', error: '当前节点离线、连接失败或需要升级；以下保留该节点上次查询的账号数据及原更新时间。' }
      : unavailableAntigravityUsage(account ?? null, '当前节点不可用或需要升级，暂无成功用量记录。');
  }
}
