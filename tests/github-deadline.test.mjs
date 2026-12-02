import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { syncGitHubSnapshot } from '../scripts/sync-github.mjs';

for (const phase of ['headers', 'body']) {
  test(`GitHub sync aborts stalled ${phase} and preserves the snapshot`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const snapshotPath = 'src/data/github-snapshot.json';
    const before = await readFile(snapshotPath, 'utf8');
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    let signal;
    const stalled = requestSignal => {
      signal = requestSignal;
      started();
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    };
    const pending = syncGitHubSnapshot({
      snapshotPath,
      skipSync: false,
      fetchImpl: async (_url, options) => phase === 'headers'
        ? stalled(options.signal)
        : { ok: true, json: () => stalled(options.signal) }
    });
    await ready;
    t.mock.timers.tick(7999);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(signal.aborted, true, 'deadline must remain active during body consumption');
    const result = await pending;
    assert.equal(result.fallback, true);
    assert.equal(result.updated, false);
    assert.equal(await readFile(snapshotPath, 'utf8'), before);
  });
}
