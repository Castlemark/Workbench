export function webUrl(value) {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || !URL.canParse(value)) return null;
    return new URL(value);
}

export function targetHref(target) {
    const { kind, path, line, endLine, heading } = target;
    if (kind === 'web') return target.url;
    if (kind === 'home') return '/';
    if (kind === 'blocked' || kind === 'unsupported') return `#${kind}-link`;
    return `/ticket.html#${new URLSearchParams({
        [kind === 'document' ? 'source' : 'file']: path,
        ...(line ? { line } : {}), ...(endLine ? { endLine } : {}), ...(heading ? { heading } : {})
    })}`;
}

export function documentHref(path) {
    return targetHref({ kind: 'document', path });
}

export function readTarget(url) {
    if (url.pathname === '/') return url.hash || url.search ? null : { kind: 'home' };
    if (url.pathname !== '/ticket.html') return null;
    const params = new URLSearchParams(url.hash.slice(1));
    const keys = [...params.keys()];
    const file = params.has('file');
    const path = params.get(file ? 'file' : 'source');
    if (!path || (file && params.has('source'))) return unsupported('path');
    if (keys.some(key => !['file', 'source', 'line', 'endLine', 'heading'].includes(key) || params.getAll(key).length !== 1)) {
        return unsupported('fragment');
    }
    return citation(file ? 'file' : 'document', path, params.get('line'), params.get('endLine'), params.get('heading'));
}

export function linkTarget(link, location) {
    if (link.dataset.blockedLink) return { kind: 'blocked', reason: link.dataset.blockedLink };
    if (link.dataset.unsupportedLink) return { kind: 'unsupported', reason: link.dataset.unsupportedLink };
    if (!link.getAttribute('href') || !URL.canParse(link.href, location.href)) return null;
    const url = new URL(link.href, location.href);
    if (link.hasAttribute('data-workbench-web-link') || url.origin !== location.origin) {
        return webUrl(url.href) ? { kind: 'web', url: url.href } : null;
    }
    return readTarget(url);
}

const blocked = reason => ({ kind: 'blocked', reason });
const unsupported = reason => ({ kind: 'unsupported', reason });
const isTracker = path => /^\.scratch\/.*\.md$/i.test(path);
const workbenchOrigin = 'https://workbench.invalid';
const validLine = line => /^[1-9]\d*$/.test(line) && Number.isSafeInteger(Number(line));

function citation(kind, path, line = null, endLine = null, heading = null) {
    if ((line !== null && (kind === 'document' || !validLine(line)))
        || (endLine !== null && (line === null || !validLine(endLine) || Number(endLine) < Number(line)))
        || (heading !== null && (!heading || line !== null || !/\.md$/i.test(path)))) return unsupported('fragment');
    return { kind, path, line, endLine, heading };
}

export function resolveLink(href, { source, sourceLinks, sourceKind } = {}) {
    if (!href) return null;
    if (webUrl(href) || /^\/\/[^/]/.test(href)) return { kind: 'web', url: href };
    if (href === '/' || /^\/ticket\.html#/.test(href)) return readTarget(new URL(href, workbenchOrigin));
    const fileUrl = /^file:/i.test(href);
    const explicitTracker = /^(?:\.?\/)?\.scratch\//.test(href);
    if (!source && !sourceLinks && !fileUrl && !explicitTracker) return null;

    try {
        const [target, fragment, extraFragment] = href.split('#', 3);
        if (extraFragment !== undefined) return unsupported('fragment');
        if (!target && !source) return unsupported('fragment');
        const numbers = fragment === undefined
            ? /:(\d+)(?:-(\d+)|:\d+)?$/.exec(target)
            : /^L?(\d+)(?:-L?(\d+))?$/.exec(fragment);
        const [, line, endLine] = numbers ?? [];
        let path = fragment === undefined && numbers ? target.slice(0, numbers.index) : target;
        if (path.includes('?')) return unsupported('path');
        if (fileUrl) {
            if (/^file:\/\/(?!(?:localhost)?\/)[^/]+/i.test(path)) return blocked('remote-file');
            const uri = /^file:\/\/(?:localhost)?(\/(?!\/).*)$/i.exec(path);
            if (!uri) return unsupported('file-url');
            path = uri[1].replace(/^\/(?=[a-z]:\/)/i, '');
        } else if (/^(?:mailto|tel|sms|ftp):/i.test(target)) return unsupported('scheme');

        path = decodeURIComponent(path).replaceAll('\\', '/');
        if (path.startsWith('//')) return blocked('remote-file');
        if (!fileUrl && explicitTracker) path = path.replace(/^(?:\.?\/)/, '');
        if (!path) path = source;
        else {
            const rootOf = value => /^(?:[a-z]:)?\//i.exec(value)?.[0] ?? '';
            const absolute = rootOf(path);
            const sourceRoot = !absolute && !explicitTracker ? rootOf(source ?? '') : '';
            const base = !absolute && !explicitTracker && source ? source.slice(sourceRoot.length).split('/').slice(0, -1) : [];
            const parts = path.slice(absolute.length).split('/');
            if ([...base, ...parts].some(part => part.toLowerCase() === '.git')) return blocked('git-metadata');
            if (parts.some(part => !part || /[:\x00-\x1f]/.test(part))) {
                return unsupported(absolute ? 'absolute' : /^[a-z][a-z\d+.-]*:/i.test(target) ? 'scheme' : 'path');
            }
            for (const part of parts) {
                if (part === '..') {
                    if (!base.length || absolute || explicitTracker) return blocked('outside-project');
                    base.pop();
                } else if (part !== '.') base.push(part);
            }
            path = (absolute || sourceRoot) + base.join('/');
            if (!base.length) return unsupported('path');
        }
        const heading = fragment === undefined || line ? null : decodeURIComponent(fragment);
        const kind = !line && (isTracker(path) || (!target && sourceKind === 'document')) ? 'document' : 'file';
        return citation(kind, path, line, endLine, heading);
    } catch (error) {
        if (!(error instanceof URIError)) throw error;
        return unsupported('path');
    }
}
