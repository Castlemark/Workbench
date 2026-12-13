import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('Node verification reports the last test and open resources when teardown hangs', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'workbench-watchdog-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const fixture = join(directory, 'teardown.test.mjs');
    await writeFile(fixture, `
        import { once } from 'node:events';
        import { createServer } from 'node:net';
        import test from 'node:test';
        test('passes before teardown', async () => {
            const server = createServer().listen(0, '127.0.0.1');
            await once(server, 'listening');
        });
    `);
    const result = spawnSync(process.execPath, ['scripts/node-test.mjs', fixture], {
        encoding: 'utf8',
        env: { ...process.env, WORKBENCH_TEST_WORKER_TIMEOUT_MS: '2000' },
        timeout: 12000
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Node test worker timed out/);
    assert.match(result.stderr, /Last test: passes before teardown/);
    assert.match(result.stderr, /Open resource types:.*TCPServerWrap/);
    assert.match(result.stderr, /npm test -- .*teardown\.test\.mjs/);
});
