import test from 'node:test';
import assert from 'node:assert/strict';
import { getEncoding } from 'js-tiktoken';
import { contextTokens, prepareContextTokens } from '../server/context-tokens.js';

test('shared context tokens preserve o200k IDs, truncation and special-token rejection', () => {
  const reference = getEncoding('o200k_base');
  prepareContextTokens();
  prepareContextTokens();
  for (const input of ['', '中英 2026  voice 🚀👩🏻‍💻\r\n', 'e\u0301 ケーキ \t\n', '收录开头 '+ ' 123 例子'.repeat(2500) + ' 尾句']) {
    const ids = reference.encode(input);
    assert.deepEqual(contextTokens.encode(input), ids);
    for (const cut of [0, 1, 350, 480, 800, 4800, 8000]) {
      assert.equal(contextTokens.decode(ids.slice(0, cut)), reference.decode(ids.slice(0, cut)));
      assert.equal(contextTokens.decode(ids.slice(-cut)), reference.decode(ids.slice(-cut)));
    }
  }
  assert.throws(() => contextTokens.encode('data <|endoftext|>'));
  assert.equal(contextTokens.decode(contextTokens.encode('正常')), '正常');
});
