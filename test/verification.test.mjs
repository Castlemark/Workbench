import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { rendererWaiter } from '../scripts/renderer-journey-helpers.mjs';

test('renderer waits collect numeric values only when the condition fails', async () => {
    let ready = true;
    let snapshots = 0;
    const until = rendererWaiter({ executeJavaScript: async () => ready }, { attempts: 1, interval: 0 });
    const snapshot = async () => {
        snapshots++;
        return { scrollTop: 400, scrollRange: 800 };
    };
    assert.equal(await until('drag moved the thumb', undefined, snapshot), true);
    assert.equal(snapshots, 0);
    ready = false;
    await assert.rejects(until('drag moved the thumb', undefined, snapshot), {
        message: 'Renderer condition failed: drag moved the thumb\nRenderer wait values: {"scrollTop":400,"scrollRange":800}'
    });
    assert.equal(snapshots, 1);
    await assert.rejects(until('drag moved the thumb', undefined, async () => ({ text: 'private fixture text' })), {
        message: 'Renderer condition failed: drag moved the thumb\nRenderer wait values must be a record of finite numbers.'
    });
});

test('multi-line truthiness asserts in scripts carry a message', async () => {
    // Without a message, Node rebuilds one from the call's first source line; a template literal
    // spanning lines then fails as "SyntaxError: Unterminated template" and hides the real failure.
    const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
    const missing = [];
    for (const name of (await readdir(scripts)).filter(name => name.endsWith('.mjs'))) {
        const source = ts.createSourceFile(name, await readFile(join(scripts, name), 'utf8'), ts.ScriptTarget.Latest, true);
        const visit = node => {
            if (ts.isCallExpression(node) && node.arguments.length < 2
                && ['assert', 'assert.ok'].includes(node.expression.getText(source))) {
                const start = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
                if (start !== source.getLineAndCharacterOfPosition(node.getEnd()).line) {
                    missing.push(`scripts/${name}:${start + 1}`);
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
    }
    assert.deepEqual(missing, [], 'Add a message describing the expected behavior to each assert');
});

test('default Node verification discovers only files in the test directory', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'workbench-test-discovery-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await mkdir(join(directory, 'test'));
    await mkdir(join(directory, 'scripts'));
    await writeFile(join(directory, 'scripts', 'node-test.mjs'), 'throw new Error("Discovered the launcher");');
    await writeFile(join(directory, 'test', 'example.test.mjs'), `
        import test from 'node:test';
        test('runs the intended test', () => {});
    `);
    const runner = fileURLToPath(new URL('../scripts/node-test.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [runner], {
        cwd: directory, encoding: 'utf8', timeout: 10000
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /runs the intended test/);
});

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

test('renderer verification names the journey that exceeded its deadline', () => {
    const result = spawnSync(process.execPath, ['scripts/renderer-suite.mjs', 'links'], {
        encoding: 'utf8',
        env: { ...process.env, WORKBENCH_RENDERER_JOURNEY_TIMEOUT_MS: '1' },
        timeout: 10000
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Renderer journey timed out after 1 ms: links/);
    assert.match(result.stderr, /npm run test:renderer -- links/);
});
