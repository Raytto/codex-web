import type { AgentOptions } from './model-options.js';
import type { ClaudeUsage } from './claude-usage-types.js';
export type ClaudeAccount = { id: string; label: string; email: string | null; createdAt: string; lastUsedAt: string | null; active: boolean; authenticated: boolean };
export type ClaudeAccountsState = { accounts: ClaudeAccount[]; activeAccountId: string | null; runtimeAvailable: boolean; loginAvailable: boolean; error?: string };
export type ClaudeLogin = { id: string; label: string; status: 'starting'|'waiting'|'completed'|'failed'|'cancelled'; verificationUrl: string|null; requiresCode: boolean; message: string|null; accountId: string|null; createdAt: string; expiresAt: string };
export type ClaudeAccountRequest = { action: 'list'|'catalog'|'usage'|'login_start'|'login_status'|'login_cancel'|'login_code'|'activate'|'delete'; label?: string; loginId?: string; accountId?: string; code?: string; refresh?: boolean };
export type ClaudeAccountResult = { state?: ClaudeAccountsState; login?: ClaudeLogin; catalog?: AgentOptions|null; usage?: ClaudeUsage };
