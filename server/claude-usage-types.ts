export type ClaudeUsageWindowId = 'five_hour' | 'seven_day' | 'seven_day_sonnet' | 'seven_day_opus';
export type ClaudeUsageWindow = { id: ClaudeUsageWindowId; usedPercent: number | null; resetsAt: string | null };
export type ClaudeUsage = {
  accountId: string | null; accountLabel: string | null;
  state: 'fresh' | 'stale' | 'unavailable';
  windows: ClaudeUsageWindow[]; updatedAt: string | null; checkedAt: string | null;
  retryAt: string | null; error?: string;
};
export type ClaudeUsageRead = { ok: true; windows: ClaudeUsageWindow[] }
  | { ok: false; reason: 'auth' | 'rate_limited' | 'unavailable'; retryAfterSeconds?: number };
