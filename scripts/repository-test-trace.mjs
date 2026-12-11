import { basename } from 'node:path';

export default async function* trace(source) {
    for await (const { type, data } of source) {
        if (type === 'test:stderr' && data.message.startsWith('[DEBUG-repository-resources] ')) {
            yield data.message;
            continue;
        }
        if (type !== 'test:dequeue' && type !== 'test:complete') continue;
        if (!data.file || basename(data.file) !== 'repository-control.test.mjs') continue;
        const event = type === 'test:dequeue' ? 'start' : 'finish';
        const { name, line, details } = data;
        yield `[DEBUG-repository-tests] ${JSON.stringify({ event, name, line, passed: details?.passed, ms: details?.duration_ms })}\n`;
    }
}
