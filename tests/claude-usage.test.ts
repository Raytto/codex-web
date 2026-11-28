import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ClaudeUsageService, parseClaudeUsage } from '../server/claude-usage.js';
import { ClaudeAccountManager } from '../server/claude-accounts.js';
import type { ClaudeUsageRead } from '../server/claude-usage-types.js';

const account = (id: string) => ({ id, label: id, runtime: { home: '/fixture/' + id, accountId: id, executable: '/fixture/claude' } });
const good = (): ClaudeUsageRead => ({ ok: true, windows: [{ id: 'five_hour', usedPercent: 25, resetsAt: '2026-11-23T12:00:00.000Z' }] });
test('Claude usage keeps zero distinct from missing, normalizes reset zones and strips unrelated secrets', () => {
  const result = parseClaudeUsage({ five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: '2', resets_at: '2026-11-25T22:00:00+08:00' }, seven_day_sonnet: null, accessToken: 'secret', extra_usage: { used_credits: 123 } });
  assert.deepEqual(result, { ok: true, windows: [{ id: 'five_hour', usedPercent: 0, resetsAt: null }, { id: 'seven_day', usedPercent: null, resetsAt: '2026-11-25T14:00:00.000Z' }] });
  assert.deepEqual(parseClaudeUsage({ five_hour: { utilization: NaN, resets_at: 'not a date' } }), { ok: true, windows: [{ id: 'five_hour', usedPercent: null, resetsAt: null }] });
  assert.deepEqual(parseClaudeUsage({ error: 'secret' }), { ok: false, reason: 'unavailable' });
});
test('concurrent reads coalesce, manual refresh has a floor and accounts never share cache', async () => {
  let now = Date.parse('2026-11-23T10:00:00Z'), calls = 0;
  let release!: (v: ClaudeUsageRead) => void;
  const service = new ClaudeUsageService(async () => { calls++; return new Promise(resolve => { release = resolve; }); }, () => now);
  const a = service.get(account('one')), b = service.get(account('one'), true);
  assert.equal(calls, 1); assert.equal(service.busy('one'), true); release(good());
  assert.equal((await a).accountId, 'one'); await b; assert.equal(service.busy('one'), false);
  now += 59_000; await service.get(account('one'), true); assert.equal(calls, 1);
  now += 1000; const changed = service.get(account('one'), true); assert.equal(calls, 2); release(good()); await changed;
  const other = service.get(account('two')); assert.equal(calls, 3); release({ ok: true, windows: [{ id: 'seven_day', usedPercent: 91, resetsAt: null }] });
  assert.equal((await other).accountId, 'two'); assert.equal((await service.get(account('one'))).windows[0]!.usedPercent, 25);
  service.forget('one'); const forgotten = service.get(account('one')); assert.equal(calls, 4); release(good()); await forgotten;
});
test('failure preserves the old update time, rate limits back off and expired quota is never reset to 100%', async () => {
  let now = Date.parse('2026-11-23T10:00:00Z'), calls = 0, answer = good();
  const service = new ClaudeUsageService(async () => { calls++; return answer; }, () => now);
  const first = await service.get(account('one')); now += 301_000;
  answer = { ok: false, reason: 'rate_limited', retryAfterSeconds: 900 };
  const failed = await service.get(account('one'));
  assert.equal(failed.state, 'stale'); assert.equal(failed.updatedAt, first.updatedAt); assert.notEqual(failed.checkedAt, first.checkedAt);
  await service.get(account('one'), true); assert.equal(calls, 2);
  now = Date.parse('2026-11-23T12:00:01Z'); answer = good(); const expired = await service.get(account('one'));
  assert.equal(expired.state, 'stale'); assert.equal(expired.windows[0]!.usedPercent, 25);
  now += 301_000; answer = { ok: false, reason: 'auth' }; const revoked = await service.get(account('one'));
  assert.equal(revoked.state, 'unavailable'); assert.equal(revoked.updatedAt, null); assert.deepEqual(revoked.windows, []);
});
test('no account performs no network request and exceptions cannot expose credentials', async () => {
  let calls = 0;
  const service = new ClaudeUsageService(async () => { calls++; throw new Error('Bearer private-fixture'); });
  assert.equal((await service.get(null)).state, 'unavailable'); assert.equal(calls, 0);
  const value = await service.get(account('one')); assert.equal(value.state, 'unavailable'); assert.doesNotMatch(JSON.stringify(value), /private-fixture|Bearer/);
});
test('account switch during a usage read discards the previous account response', async t => {
  const previousVersion = process.env.CODEX_WEB_CLAUDE_VERSION;
  process.env.CODEX_WEB_CLAUDE_VERSION = '1.2.3'; // Synthetic explicit optional-runtime fixture.
  t.after(() => { if (previousVersion === undefined) delete process.env.CODEX_WEB_CLAUDE_VERSION; else process.env.CODEX_WEB_CLAUDE_VERSION = previousVersion; });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-usage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = randomUUID(), next = randomUUID(), registry = { version: 1, activeAccountId: id, accounts: [{ id, label: 'one' }, { id: next, label: 'two' }] };
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(registry));
  let release!: () => void;
  t.mock.method(ClaudeUsageService.prototype, 'get', () => new Promise(resolve => { release = () => resolve({ accountId: id, accountLabel: 'one', state: 'fresh', windows: [], updatedAt: '2026-11-23T10:00:00Z', checkedAt: '2026-11-23T10:00:00Z', retryAt: null }); }));
  const manager = new ClaudeAccountManager({ root, assertSwitchAllowed() {} }); t.after(() => manager.close());
  const read = manager.handle({ action: 'usage' }); registry.activeAccountId = next;
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(registry)); release();
  const result = await read; assert.equal(result.usage!.accountId, null); assert.deepEqual(result.usage!.windows, []); assert.equal(result.usage!.state, 'unavailable');
});
