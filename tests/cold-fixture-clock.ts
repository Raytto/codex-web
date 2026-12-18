import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

// In these round trips an empty local drive fixture deliberately returns
// ENOENT twice before mkdir. Exercise every ls, mkdir and retry, without
// spending real time waiting for a network that isn't involved in the test.
export function coldFixtureClock(t: TestContext): (ms: number) => void {
  const waits: number[] = [];
  t.after(() => {
    assert.ok(waits.length > 0, 'a fresh drive exercises directory discovery');
    assert.equal(waits.length % 2, 0);
    for (let i = 0; i < waits.length; i += 2) {
      assert.deepEqual(waits.slice(i, i + 2), [1000, 2000]);
    }
  });
  return ms => waits.push(ms);
}
