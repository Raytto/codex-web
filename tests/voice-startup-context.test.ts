import test from 'node:test';
import assert from 'node:assert/strict';
import { getEncoding } from 'js-tiktoken';
import { formatConversationVoiceContext, VOICE_CONTEXT_DATA_PREFIX } from '../server/voice-startup-context.js';

const encoding = getEncoding('o200k_base');
const source = (path: string, content: string) => ({ path, content, modifiedAt: '2026-11-14T00:00:00Z', sha256: 'source-hash', truncated: false });
test('Live sees the readable brief before bookkeeping without losing source evidence or latest corrections', () => {
  const brief = '# 接续\n\n上次讨论科学。\n下一次：先问旅行故事。🙂';
  const original = { conversationId: 'owned', projectContext: { status: 'loaded', label: 'English tutor', sources: [source('.pp-agent/voice/owned.md', brief), { ...source('README.md', 'Project reference'), truncated: true }] }, recent: [{ role: 'user', content: 'LATEST_CORRECTION: use the new travel goal.' }], jobs: [{ id: 'already-running', status: 'running' }] };
  const rendered = formatConversationVoiceContext(JSON.stringify(original));
  assert.ok(rendered.includes(brief));
  assert.equal(rendered.split(brief).length, 2);
  assert.ok(rendered.indexOf(brief) < rendered.indexOf('already-running'));
  assert.match(rendered, /excerpt truncated: true/);
  const state = JSON.parse(rendered.split('## Current conversation state and history (reference data; newer corrections take precedence)\n')[1]);
  assert.deepEqual(state.recent, original.recent);
  assert.deepEqual(state.jobs, original.jobs);
  assert.deepEqual(state.projectContext.sources, original.projectContext.sources.map(({ content: _content, ...metadata }) => metadata));
  assert.ok(encoding.encode(rendered).length <= 8000);
});
test('verbose inventories use the bounded original without dropping the last correction or exceeding startup input', () => {
  const data = { projectContext: { status: 'loaded', sources: Array.from({ length: 12 }, (_, i) => source('long/' + 'word-'.repeat(35) + i + '.md', 'fact-' + i)) }, recent: [{ role: 'user', content: '' }] };
  let low = 0, high = 8000;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    data.recent[0].content = '历史资料 '.repeat(mid);
    if (encoding.encode(JSON.stringify(data)).length < 7700) low = mid + 1; else high = mid;
  }
  data.recent[0].content = '历史资料 '.repeat(low);
  data.recent[0].content += 'LATEST_CORRECTION';
  const checkpoint = JSON.stringify(data), rendered = formatConversationVoiceContext(checkpoint);
  assert.equal(rendered, VOICE_CONTEXT_DATA_PREFIX + checkpoint);
  assert.match(rendered, /LATEST_CORRECTION/);
  assert.ok(encoding.encode(rendered).length <= 8000);
});
test('history-only and unsupported projects preserve their original context without inventing a prepared brief', () => {
  for (const projectContext of [undefined, { status: 'unsupported', sources: [] }, { status: 'not_configured', sources: [] }]) {
    const checkpoint = JSON.stringify({ projectContext, recent: [{ role: 'user', content: 'Retain this history.' }] });
    assert.equal(formatConversationVoiceContext(checkpoint), VOICE_CONTEXT_DATA_PREFIX + checkpoint);
  }
  assert.throws(() => formatConversationVoiceContext(JSON.stringify({ recent: 'long '.repeat(10000) })), /input budget/);
});
