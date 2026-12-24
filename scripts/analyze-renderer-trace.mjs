import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';
import { createGunzip } from 'node:zlib';

const frameCallback = 'AnimationFrame::Script::Execute';
const timedEvents = new Set(['RunTask', 'Layout', 'UpdateLayoutTree', 'FunctionCall', frameCallback]);

const [, , path, ...extra] = process.argv;
if (!path || extra.length) {
    console.error('Usage: node scripts/analyze-renderer-trace.mjs <devtools-trace.json[.gz]>');
    process.exitCode = 1;
} else {
    try {
        console.log(JSON.stringify(await analyze(path), null, 2));
    } catch (error) {
        console.error(`Could not analyze renderer trace: ${error.code ?? error.message}`);
        process.exitCode = 1;
    }
}

async function* lines(path) {
    const file = createReadStream(path);
    // The iterator below surfaces stream errors; pipeline keeps a late Gunzip error from going unhandled.
    const input = path.endsWith('.gz') ? pipeline(file, createGunzip(), () => {}) : file;
    let pending = '';
    for await (const chunk of input.setEncoding('utf8')) {
        const text = pending + chunk;
        let start = 0;
        for (let end; (end = text.indexOf('\n', start)) !== -1; start = end + 1) {
            yield text.slice(start, end).trim();
        }
        pending = text.slice(start);
    }
    if (pending) yield pending.trim();
}

async function* traceEvents(path) {
    let state = 'metadata';
    let lineNumber = 0;
    let trailingComma;
    for await (const line of lines(path)) {
        lineNumber++;
        if (state === 'metadata') {
            if (/^(?:\{\s*)?"traceEvents"\s*:\s*\[$/.test(line)) state = 'events';
        } else if (state === 'events' && line) {
            if (/^\]\s*[,}]?$/.test(line)) {
                if (trailingComma === true) throw new Error(`Unexpected comma before line ${lineNumber}.`);
                state = 'finished';
                continue;
            }
            if (trailingComma === false) throw new Error(`Missing comma before line ${lineNumber}.`);
            trailingComma = line.endsWith(',');
            let event;
            try {
                event = JSON.parse(trailingComma ? line.slice(0, -1) : line);
            } catch {
                throw new Error(`Invalid trace event at line ${lineNumber}.`);
            }
            if (!event || typeof event.name !== 'string' || typeof event.ph !== 'string') {
                throw new Error(`Invalid trace event at line ${lineNumber}.`);
            }
            yield event;
        }
    }
    if (state !== 'finished') throw new Error('Expected a complete DevTools traceEvents array with one event per line.');
}

function distribution(samples) {
    samples.sort((a, b) => a - b);
    return {
        count: samples.length,
        p95Ms: samples[Math.ceil(samples.length * 0.95) - 1] ?? null,
        maxMs: samples.at(-1) ?? null
    };
}

function coveredMs(intervals) {
    intervals.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let end = -Infinity;
    for (const [start, stop] of intervals) {
        total += Math.max(0, stop - Math.max(start, end));
        end = Math.max(end, stop);
    }
    return total / 1000;
}

async function analyze(path) {
    const threads = new Map();
    for await (const { name, ph, pid, tid, ts, dur, args, id, id2, scope } of traceEvents(path)) {
        if (!Number.isInteger(pid) || !Number.isInteger(tid)) continue;
        const metadata = name === 'thread_name' && ph === 'M' && args?.name === 'CrRendererMain';
        const input = name === 'EventTiming' && ph === 'b' && args?.data?.interactionId > 0;
        const complete = ph === 'X' && Number.isFinite(ts) && Number.isFinite(dur) && dur >= 0 &&
            timedEvents.has(name);
        const callbackId = id2?.local ?? id2?.global ?? id;
        const callbackBoundary = name === frameCallback && (ph === 'b' || ph === 'e') &&
            callbackId !== undefined && Number.isFinite(ts);
        if (!metadata && !input && !complete && !callbackBoundary) continue;
        const key = `${pid}:${tid}`;
        if (!threads.has(key)) {
            threads.set(key, { pid, tid, tasks: [], callbacks: [], animationCallbacks: [],
                callbackBoundaries: new Map(), layout: [], restyle: [], fullLayouts: 0,
                maxRestyledElements: 0, interactions: new Map() });
        }
        const stats = threads.get(key);
        if (metadata) stats.renderer = true;
        else if (input) {
            const { frame, interactionId, duration, processingStart, processingEnd } = args.data;
            const key = `${frame ?? ''}:${interactionId}`;
            const sample = stats.interactions.get(key) ?? {};
            if (Number.isFinite(duration) && duration >= 0) sample.presentation = Math.max(sample.presentation ?? 0, duration);
            if (Number.isFinite(processingStart) && Number.isFinite(processingEnd) && processingEnd >= processingStart) {
                sample.processing = Math.max(sample.processing ?? 0, processingEnd - processingStart);
            }
            stats.interactions.set(key, sample);
        } else if (callbackBoundary) {
            const key = JSON.stringify([scope, id2?.global !== undefined, callbackId]);
            const pair = stats.callbackBoundaries.get(key) ?? {};
            pair[ph] = ts;
            if (pair.b !== undefined && pair.e !== undefined) {
                if (pair.e >= pair.b) stats.animationCallbacks.push((pair.e - pair.b) / 1000);
                stats.callbackBoundaries.delete(key);
            } else {
                stats.callbackBoundaries.set(key, pair);
            }
        } else if (name === 'Layout') {
            stats.layout.push([ts, ts + dur]);
            if (args?.beginData?.partialLayout === false) stats.fullLayouts++;
        } else if (name === 'UpdateLayoutTree') {
            stats.restyle.push([ts, ts + dur]);
            if (Number.isFinite(args?.elementCount)) stats.maxRestyledElements = Math.max(stats.maxRestyledElements, args.elementCount);
        } else if (name === 'RunTask') stats.tasks.push(dur / 1000);
        else if (name === 'FunctionCall') stats.callbacks.push(dur / 1000);
        else stats.animationCallbacks.push(dur / 1000);
    }
    const renderers = [...threads.values()].filter(thread => thread.renderer);
    if (!renderers.length) throw new Error('No CrRendererMain thread metadata found.');
    return { renderers: renderers.map(summarizeRenderer) };
}

function summarizeRenderer({ pid, tid, tasks, callbacks, animationCallbacks, layout, restyle,
    fullLayouts, maxRestyledElements, interactions }) {
    const samples = [...interactions.values()];
    const inputSamples = field => samples.map(sample => sample[field]).filter(Number.isFinite);
    return {
        pid, tid,
        mainThreadTasks: { ...distribution(tasks), atLeast50Ms: tasks.filter(ms => ms >= 50).length },
        functionCallbacks: distribution(callbacks),
        animationFrameCallbacks: distribution(animationCallbacks),
        rendering: {
            totalMs: coveredMs([...layout, ...restyle]),
            layout: { count: layout.length, fullCount: fullLayouts, totalMs: coveredMs(layout) },
            restyle: { count: restyle.length, maxElements: maxRestyledElements, totalMs: coveredMs(restyle) }
        },
        input: {
            interactionCount: interactions.size,
            inputToPresentation: distribution(inputSamples('presentation')),
            eventProcessing: distribution(inputSamples('processing'))
        }
    };
}
