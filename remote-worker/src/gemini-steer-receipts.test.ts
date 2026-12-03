import test from 'node:test';
import assert from 'node:assert/strict';
import { GeminiSteerReceipts } from './gemini-steer-receipts.js';
test('repeated Host/Worker request IDs share one send and preserve uncertain failure without retry', async () => {
  const receipts = new GeminiSteerReceipts(); let calls = 0;
  const send = async () => { calls++; return 'native-ack'; };
  assert.deepEqual(await Promise.all([receipts.run('same', send), receipts.run('same', send)]), ['native-ack', 'native-ack']);
  assert.equal(calls, 1);
  const fail = async () => { calls++; throw new Error('connection lost'); };
  await assert.rejects(receipts.run('uncertain', fail), /connection lost/);
  await assert.rejects(receipts.run('uncertain', send), /connection lost/);
  assert.equal(calls, 2);
});
