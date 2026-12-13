import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/analyze-renderer-trace.mjs', import.meta.url));

async function runTrace(t, data, compressed = true) {
    const directory = await mkdtemp(join(tmpdir(), 'workbench-trace-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const path = join(directory, compressed ? 'devtools.json.gz' : 'devtools.json');
    await writeFile(path, compressed && typeof data === 'string' ? gzipSync(data) : data);
    return spawnSync(process.execPath, [script, path], { encoding: 'utf8' });
}

test('trace reports renderer-only timings with overlapping work and input events counted once', async t => {
    const renderer = { pid: 17, tid: 21 };
    const event = (name, ts, dur, args = {}) => ({ ...renderer, name, ph: 'X', ts, dur, args });
    const input = (duration, processingEnd) => ({ ...renderer, name: 'EventTiming', ph: 'b',
        args: { data: { interactionId: 3, frame: 'private frame name', duration, processingStart: 20, processingEnd } } });
    const events = [
        event('RunTask', 1000, 80000),
        event('FunctionCall', 1000, 70000, { url: 'private script location' }),
        event('Layout', 21000, 18000, { beginData: { partialLayout: false } }),
        event('Layout', 24000, 4000),
        event('UpdateLayoutTree', 10000, 16000, { elementCount: 42 }),
        { ...renderer, ph: 'e', name: 'AnimationFrame::Script::Execute', ts: 71000, id2: { local: 'one' } },
        { ...renderer, ph: 'b', name: 'AnimationFrame::Script::Execute', ts: 1000, id2: { local: 'one' } },
        input(90, 22), input(75, 25),
        { ...event('Layout', 0, 300000), tid: 22 },
        { ...renderer, name: 'thread_name', ph: 'M', args: { name: 'CrRendererMain' } }
    ];
    const trace = `{ "traceEvents": [\n${events.map(event => JSON.stringify(event)).join(',\n')}\n]}\n`;
    const result = await runTrace(t, trace);
    assert.equal(result.status, 0, result.stderr);
    const plain = await runTrace(t, trace, false);
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(plain.stdout, result.stdout);
    assert.doesNotMatch(result.stdout, /private/);
    const { renderers: [stats] } = JSON.parse(result.stdout);
    assert.equal(stats.mainThreadTasks.atLeast50Ms, 1);
    assert.equal(stats.functionCallbacks.maxMs, 70);
    assert.equal(stats.animationFrameCallbacks.maxMs, 70);
    assert.deepEqual(stats.rendering, { totalMs: 29, layout: { count: 2, fullCount: 1, totalMs: 18 },
        restyle: { count: 1, maxElements: 42, totalMs: 16 } });
    assert.deepEqual(stats.input, { interactionCount: 1, inputToPresentation: { count: 1, p95Ms: 90, maxMs: 90 },
        eventProcessing: { count: 1, p95Ms: 5, maxMs: 5 } });
});

test('trace rejects invalid input without including event payloads in its errors', async t => {
    const malformed = await runTrace(t, '{ "traceEvents": [\n{"name":private data}\n]}\n');
    assert.equal(malformed.status, 1);
    assert.match(malformed.stderr, /Invalid trace event at line 2/);
    assert.doesNotMatch(malformed.stderr, /private data/);

    const incomplete = await runTrace(t, '{ "traceEvents": [\n', false);
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stderr, /Expected a complete DevTools traceEvents array/);

    const truncated = await runTrace(t, gzipSync('{ "traceEvents": [\n]}\n').subarray(0, -3));
    assert.equal(truncated.status, 1);
    assert.match(truncated.stderr, /Could not analyze renderer trace:/);
});
