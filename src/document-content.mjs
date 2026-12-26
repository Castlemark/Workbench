import { renderMarkdown } from './markdown.mjs';
import { loadDocument, loadProjectFile } from './renderer-request.mjs';
import { decodeImage, localImageType } from './local-image.mjs';

const isImageLink = target => target.kind === 'file' && target.line == null && !target.heading && localImageType(target.path);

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
    return { body, notice: 'The linked heading was not found in this file.' };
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
        return { body, notice: `Line ${last} no longer exists.` };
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

export function documentKind(target) {
    if (isImageLink(target)) return 'IMAGE';
    if (target.kind === 'file') return 'SOURCE';
    return target.path.endsWith('/spec.md') ? 'SPEC' : target.path.endsWith('/map.md') ? 'MAP' : 'TICKET';
}

export function scrollToCitation(scroller, target, { center = false } = {}) {
    if (!target) return;
    const { top, height } = target.getBoundingClientRect();
    const offset = center ? Math.max(0, (scroller.clientHeight - height) / 2) : 0;
    scroller.scrollTop += top - scroller.getBoundingClientRect().top - offset;
}

export function createDocumentLoader(request) {
    const reads = new Map();
    function read({ kind, path }, image) {
        const key = `${image ? 'image' : kind}:${path}`;
        if (reads.has(key)) return reads.get(key);
        const promise = (kind === 'document' ? loadDocument(request, path) : image
            ? loadProjectFile(request, path, { image: true })
            : loadProjectFile(request, path, { source: true }).then(blob => blob.arrayBuffer()).then(decodeText))
            .finally(() => reads.delete(key));
        reads.set(key, promise);
        return promise;
    }

    return async function load(target, { preview = false } = {}) {
        try {
            const { path, heading } = target;
            const image = isImageLink(target);
            const data = await read(target, image);
            if (target.kind === 'document') {
                const doc = data;
                const rendered = markdownBody(doc.contents, { ...target, path: doc.source });
                return { ...rendered, status: 'ready', title: doc.title,
                    label: rendered.label ?? `${doc.source} / ${doc.status}` };
            }
            if (image) {
                const body = await decodeImage(data, path.split(/[\\/]/).at(-1)).catch(error => {
                    throw new Error('This file cannot be shown as an image.', { cause: error });
                });
                body.className = 'linked-document-image';
                return { body, status: 'ready', title: path, label: `${body.naturalWidth} × ${body.naturalHeight}` };
            }
            const rendered = heading ? markdownBody(data, target) : sourceBody(data, target, preview);
            return { ...rendered, title: path, status: 'ready' };
        } catch (error) {
            const status = error.code === 'BLOCKED_LINK' ? 'blocked' : error.code === 'NOT_FOUND' ? 'missing' : 'failed';
            return { status, message: error.message };
        }
    };
}
