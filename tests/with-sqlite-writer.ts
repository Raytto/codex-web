import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

// A second process holds the real WAL writer lock until the minimum duration
// AND the caller's in-lock assertions have completed. A slow CI host cannot
// race the probe by scheduling it after the writer's timer has expired.
export async function withSqliteWriter(file: string, minimumMs: number, probe: () => Promise<void>): Promise<void> {
  const writer = spawn(process.execPath, ['--input-type=module', '-e', `
    import {DatabaseSync} from 'node:sqlite';
    import {once} from 'node:events';
    import {setTimeout as delay} from 'node:timers/promises';
    const db = new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    const release = once(process.stdin, 'end');
    process.stdin.resume();
    process.stdout.write('locked');
    await Promise.all([delay(Number(process.argv[2])), release]);
    db.exec('COMMIT');
    db.close();
  `, file, String(minimumMs)], { stdio: ['pipe', 'pipe', 'pipe'] });
  let diagnostic = '';
  writer.stderr.on('data', chunk => diagnostic += chunk);
  const exited = once(writer, 'exit');
  try {
    const locked = await Promise.race([
      once(writer.stdout, 'data').then(([value]) => String(value)),
      exited.then(() => 'exited'),
    ]);
    assert.equal(locked, 'locked', diagnostic);
    await probe();
  } finally {
    writer.stdin.end();
    assert.equal((await exited)[0], 0, diagnostic);
  }
}
