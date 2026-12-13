import { writeSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { getActiveResourcesInfo } from 'node:process';

const marker = '[workbench-worker-timeout] ';
const deadline = Number(process.env.WORKBENCH_TEST_DEADLINE);

if (Number.isFinite(deadline) && process.env.NODE_TEST_CONTEXT === 'child-v8'
    && !process.env.WORKBENCH_TEST_WORKER_WATCHED) {
    process.env.WORKBENCH_TEST_WORKER_WATCHED = '1';
    setTimeout(() => {
        const resources = [...new Set(getActiveResourcesInfo())].sort();
        writeSync(2, `${marker}${JSON.stringify(resources)}\n`);
        process.exit(1);
    }, Math.max(1, deadline - Date.now())).unref();
}

export default async function* diagnostics(source) {
    const lastTest = new Map();
    for await (const { type, data } of source) {
        if (type === 'test:dequeue' && data.file && !isAbsolute(data.name)) {
            lastTest.set(data.file, data.name);
        }
        if (type !== 'test:stderr' || !data.message.startsWith(marker)) continue;
        const file = relative(process.cwd(), data.file).replaceAll('\\', '/');
        const resources = JSON.parse(data.message.slice(marker.length));
        yield `Node test worker timed out: ${file}\n`
            + `Last test: ${lastTest.get(data.file) ?? '(no test started)'}\n`
            + `Open resource types: ${resources.join(', ') || '(none reported)'}\n`
            + `Replay: npm test -- ${JSON.stringify(file)}\n`;
    }
}
