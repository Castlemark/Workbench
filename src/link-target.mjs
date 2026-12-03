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
    const fragment = url.hash.slice(1);
    // URLSearchParams silently replaces invalid UTF-8. Validate the raw fragment first.
    if (decodeLinkValue(fragment) === undefined) return unsupported('path');
    const params = new URLSearchParams(fragment);
    const keys = [...params.keys()];
    const file = params.has('file');
    const rawPath = params.get(file ? 'file' : 'source');
    if (!rawPath || (file && params.has('source'))) return unsupported('path');
    if (keys.some(key => !['file', 'source', 'line', 'endLine', 'heading'].includes(key) || params.getAll(key).length !== 1)) {
        return unsupported('fragment');
    }
    return documentTarget(pathInput(rawPath), {
        kind: file ? 'file' : 'document', preserveAbsolute: file,
        line: params.get('line'), endLine: params.get('endLine'), heading: params.get('heading')
    });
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
const trackerPath = /^(?:\.?\/)?\.scratch\//;
const slashPath = path => path.replaceAll('\\', '/');
const pathRoot = value => /^(?:[a-z]:)?\//i.exec(value)?.[0] ?? '';
const colonCitation = /:(\d+)(?:-(\d+)|:\d+)?$/;
const workbenchOrigin = 'https://workbench.invalid';
const validLine = line => /^[1-9]\d*$/.test(line) && Number.isSafeInteger(Number(line));

function hasEncodedTrackerPrefix(path) {
    // The tracker prefix is ASCII even if the rest of the path is invalid UTF-8.
    const ascii = path.replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
    return trackerPath.test(slashPath(ascii));
}

function decodeLinkValue(value) {
    try {
        return decodeURIComponent(value);
    } catch (error) {
        if (!(error instanceof URIError)) throw error;
        return undefined;
    }
}

function pathInput(value) {
    const path = slashPath(value);
    return { path, tracker: trackerPath.test(path) };
}

function normalizePath({ path, tracker }, { source, preserveAbsolute }) {
    if (path.startsWith('//')) return blocked('remote-file');
    const explicitTracker = tracker && !(preserveAbsolute && path.startsWith('/'));
    if (explicitTracker) path = path.replace(/^(?:\.?\/)/, '');
    const absolute = pathRoot(path);
    const relativeToSource = !absolute && !explicitTracker && source;
    const sourceRoot = relativeToSource ? pathRoot(source) : '';
    const base = relativeToSource ? source.slice(sourceRoot.length).split('/').slice(0, -1) : [];
    const parts = path.slice(absolute.length).split('/');
    if ([...base, ...parts].some(part => part.toLowerCase() === '.git')) return blocked('git-metadata');
    if (parts.some(part => !part || /[:\x00-\x1f]/.test(part))) return unsupported(absolute ? 'absolute' : 'path');
    for (const part of parts) {
        if (part === '..') {
            if (!base.length || absolute || explicitTracker) return blocked('outside-project');
            base.pop();
        } else if (part !== '.') base.push(part);
    }
    return base.length ? (absolute || sourceRoot) + base.join('/') : unsupported('path');
}

function documentTarget(input, { kind, source, sourceKind, preserveAbsolute, line = null, endLine = null, heading }) {
    const path = input.path ? normalizePath(input, { source, preserveAbsolute }) : source;
    if (typeof path !== 'string') return path;
    if (heading === undefined) return unsupported('path');
    kind ??= !line && (isTracker(path) || (!input.path && sourceKind === 'document')) ? 'document' : 'file';
    if ((line !== null && (kind === 'document' || !validLine(line)))
        || (endLine !== null && (line === null || !validLine(endLine) || Number(endLine) < Number(line)))
        || (heading !== null && (!heading || line !== null || !/\.md$/i.test(path)))) return unsupported('fragment');
    return { kind, path, line, endLine, heading };
}

export function resolveLink(href, { source, sourceLinks, sourceKind, reportUnsupportedSchemes } = {}) {
    if (!href) return null;
    if (webUrl(href) || /^\/\/[^/]/.test(href)) return { kind: 'web', url: href };
    if (href === '/' || /^\/ticket\.html#/.test(href)) return readTarget(new URL(href, workbenchOrigin));
    const fileUrl = /^file:/i.test(href);
    const canResolveCitation = source || sourceLinks;
    if (!fileUrl && (canResolveCitation || reportUnsupportedSchemes)) {
        const scheme = /^[a-z][a-z\d+.-]*:/i.exec(href)?.[0];
        if (scheme && (/^(?:mailto|tel|sms|ftp):$/i.test(scheme)
            || (!/^[a-z]:(?:[/\\]|%5c|%2f)/i.test(href)
                && !(canResolveCitation && colonCitation.exec(href)?.index === scheme.length - 1)))) {
            return unsupported('scheme');
        }
    }
    const [target, fragment, extraFragment] = href.split('#', 3);
    const numbers = fragment === undefined
        ? colonCitation.exec(target)
        : /^L?(\d+)(?:-L?(\d+))?$/.exec(fragment);
    const [, line, endLine] = numbers ?? [];
    const rawPath = fragment === undefined && numbers ? target.slice(0, numbers.index) : target;
    let input;
    if (!fileUrl) {
        const path = decodeLinkValue(rawPath);
        if (path === undefined) return canResolveCitation || hasEncodedTrackerPrefix(rawPath) ? unsupported('path') : null;
        input = pathInput(path);
        if (!canResolveCitation && !input.tracker) return null;
    }
    if (extraFragment !== undefined || (!target && !source)) return unsupported('fragment');
    if (rawPath.includes('?')) return unsupported('path');
    if (fileUrl) {
        if (/^file:\/\/(?!(?:localhost)?\/)[^/]+/i.test(rawPath)) return blocked('remote-file');
        const uri = /^file:\/\/(?:localhost)?(\/(?!\/).*)$/i.exec(rawPath);
        if (!uri) return unsupported('file-url');
        const path = decodeLinkValue(uri[1].replace(/^\/(?=[a-z]:\/)/i, ''));
        if (path === undefined) return unsupported('path');
        input = pathInput(path);
    }
    const heading = fragment === undefined || line ? null : decodeLinkValue(fragment);
    return documentTarget(input, { source, sourceKind, preserveAbsolute: fileUrl, line, endLine, heading });
}
