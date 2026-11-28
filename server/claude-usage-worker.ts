/** Runs only inside the existing fail-closed Claude Japan network sandbox. */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import proxyAgent from 'https-proxy-agent';
import { parseClaudeUsage } from './claude-usage.js';
import type { ClaudeUsageRead } from './claude-usage-types.js';

async function read(): Promise<ClaudeUsageRead> {
  if (process.env.HTTPS_PROXY !== 'http://127.0.0.1:18080') return { ok: false, reason: 'unavailable' };
  let token: string;
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(process.env.HOME!, '.claude', '.credentials.json'), 'utf8')).claudeAiOauth;
    if (typeof auth?.accessToken !== 'string' || !auth.accessToken || /[\r\n]/.test(auth.accessToken)) return { ok: false, reason: 'auth' };
    token = auth.accessToken;
  } catch { return { ok: false, reason: 'auth' }; }
  return new Promise(resolve => {
    let done = false;
    const finish = (value: ClaudeUsageRead) => { if (!done) { done = true; clearTimeout(timer); resolve(value); } };
    // Same read-only endpoint and beta header as the installed official CLI.
    // Fixed origin, no redirects, bounded body; credentials never leave this process.
    const request = https.get('https://api.anthropic.com/api/oauth/usage', {
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' }, agent: new proxyAgent.HttpsProxyAgent(process.env.HTTPS_PROXY!) as unknown as https.Agent,
    }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        const retry = response.headers['retry-after'];
        const seconds = typeof retry === 'string' ? (/^\d+$/.test(retry) ? Number(retry) : (Date.parse(retry) - Date.now()) / 1000) : undefined;
        finish({ ok: false, reason: response.statusCode === 401 || response.statusCode === 403 ? 'auth' : response.statusCode === 429 ? 'rate_limited' : 'unavailable', ...(Number.isFinite(seconds) ? { retryAfterSeconds: seconds } : {}) });
        return;
      }
      const chunks: Buffer[] = []; let size = 0;
      response.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 65_536) { request.destroy(); finish({ ok: false, reason: 'unavailable' }); } else chunks.push(chunk); });
      response.on('error', () => finish({ ok: false, reason: 'unavailable' }));
      response.on('end', () => { try { finish(parseClaudeUsage(JSON.parse(Buffer.concat(chunks).toString('utf8')))); } catch { finish({ ok: false, reason: 'unavailable' }); } });
    });
    const timer = setTimeout(() => { request.destroy(); finish({ ok: false, reason: 'unavailable' }); }, 20_000);
    request.on('error', () => finish({ ok: false, reason: 'unavailable' }));
  });
}
void read().catch((): ClaudeUsageRead => ({ ok: false, reason: 'unavailable' })).then(result => process.stdout.write(JSON.stringify(result)));
