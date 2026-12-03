import { renderMarkdown } from './markdown.mjs';
import { loadDocument, loadProjectFile } from './renderer-request.mjs';

function markdownBody(text, target) {
    const template = document.createElement('template');
    template.innerHTML = renderMarkdown(text, target.path, { sourceKind: target.kind });
    if (!target.heading) return { body: template.content };
    const body = document.createElement('div');
    body.append(template.content);
    const ids = new Set();
    for (const element of body.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
        const base = element.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-');
        let slug = base;
        for (let suffix = 1; ids.has(slug); suffix += 1) slug = `${base}-${suffix}`;
        ids.add(slug);
        if (slug === target.heading) return { body, scrollTarget: element, label: element.textContent };
    }
    return { body, label: 'The linked heading was not found in this file.' };
}

function sourceBody(text, { line, endLine }, preview) {
    const lines = text.split(/\r\n|\n|\r/);
    const body = document.createElement('pre');
    if (line == null) {
        body.textContent = preview ? lines.slice(0, 5).join('\n') : text;
        return { body, label: 'Source file' };
    }
    const first = Number(line);
    const last = Number(endLine ?? line);
    if (last > lines.length) {
        body.textContent = preview ? '' : text;
        return { body, label: `Line ${last} no longer exists.` };
    }
    const start = preview ? Math.max(0, first - 3) : 0;
    const end = preview ? Math.min(lines.length, last + 2) : lines.length;
    const mark = document.createElement('mark');
    mark.textContent = lines.slice(first - 1, last).join('\n') || ' ';
    if (first - 1 > start) body.append(`${lines.slice(start, first - 1).join('\n')}\n`);
    body.append(mark);
    if (last < end) body.append(`\n${lines.slice(last, end).join('\n')}`);
    return { body, scrollTarget: mark, label: first === last ? `Line ${line}` : `Lines ${line}-${endLine}` };
}

function decodeText(bytes) {
    let text;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        throw new Error('This file cannot be shown as UTF-8 text.', { cause: error });
    }
    if (text.includes('\0')) throw new Error('This file cannot be shown as text.');
    return text;
}

const validLine = line => /^[1-9]\d*$/.test(line) && Number.isSafeInteger(Number(line));

export function documentKind(target) {
    if (target.kind === 'file') return 'SOURCE';
    return target.path.endsWith('/spec.md') ? 'SPEC' : target.path.endsWith('/map.md') ? 'MAP' : 'TICKET';
}

export function createDocumentLoader(request) {
    const cache = new Map();
    const cacheMs = 15000;

    function tracker(path, preview) {
        const cached = cache.get(path);
        if (preview && cached && Date.now() - cached.at < cacheMs) return cached.promise;
        const promise = loadDocument(request, path);
        if (preview) {
            if (cache.size >= 24) cache.delete(cache.keys().next().value);
            cache.set(path, { promise, at: Date.now() });
            promise.catch(() => { if (cache.get(path)?.promise === promise) cache.delete(path); });
        }
        return promise;
    }

    return async function load(target, { preview = false } = {}) {
        try {
            const { path, line, endLine, heading } = target;
            if (target.kind === 'document') {
                const doc = await tracker(path, preview);
                const rendered = markdownBody(doc.contents, { ...target, path: doc.source });
                return { ...rendered, status: 'ready', title: doc.title,
                    label: rendered.label ?? `${doc.source} / ${doc.status}` };
            }
            if ((line != null && !validLine(line)) || (endLine != null && (!validLine(endLine) || !line || Number(endLine) < Number(line)))
                || (heading != null && (line != null || !/\.md$/i.test(path)))) {
                return { status: 'unsupported', reason: 'fragment', message: 'Provide a valid source citation.' };
            }
            const bytes = await (await loadProjectFile(request, path, { source: true })).arrayBuffer();
            const text = decodeText(bytes);
            const rendered = heading ? markdownBody(text, target) : sourceBody(text, target, preview);
            return { ...rendered, title: path, status: 'ready' };
        } catch (error) {
            const status = error.code === 'BLOCKED_LINK' ? 'blocked' : error.code === 'NOT_FOUND' ? 'missing' : 'failed';
            return { status, message: error.message };
        }
    };
}
