import { renderMarkdown } from './markdown.mjs';

const openDelayMs = 350;
const closeDelayMs = 250;
const cacheMs = 15000;
const gap = 8;
const cache = new Map();

export function previewSource(link) {
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || url.pathname !== '/ticket.html') {
        return null;
    }
    return new URLSearchParams(url.hash.slice(1)).get('source');
}

function kind(source) {
    return source.endsWith('/spec.md') ? 'SPEC' : source.endsWith('/map.md') ? 'MAP' : 'TICKET';
}

function load(source, token) {
    const cached = cache.get(source);
    if (cached && Date.now() - cached.loadedAt < cacheMs) {
        return cached.promise;
    }
    const promise = fetch(`/api/document?${new URLSearchParams({ source })}`, {
        headers: { 'X-Workbench-Token': token }
    }).then(async response => {
        const document = await response.json();
        if (!response.ok) {
            throw new Error(document.error || `Cannot open document (${response.status}).`);
        }
        return document;
    });
    cache.set(source, { promise, loadedAt: Date.now() });
    promise.catch(() => cache.delete(source));
    return promise;
}

function previewPanel(id) {
    const panel = document.createElement('div');
    panel.className = 'document-preview speech-bubble';
    panel.id = id;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', `${id}-title`);
    const header = document.createElement('div');
    header.className = 'document-preview-header';
    const eyebrow = document.createElement('p');
    eyebrow.className = 'eyebrow';
    const title = document.createElement('h3');
    title.id = `${id}-title`;
    const meta = document.createElement('p');
    meta.className = 'hint';
    const titleRow = document.createElement('div');
    titleRow.className = 'document-preview-title';
    titleRow.append(title);
    header.append(eyebrow, titleRow, meta);
    const body = document.createElement('article');
    body.className = 'markdown-body';
    panel.append(header, body);
    return { panel, eyebrow, title, titleRow, meta, body };
}

function placePreview(panel, anchor) {
    const target = anchor.getBoundingClientRect();
    const width = panel.offsetWidth;
    const offset = gap + 6;
    const spaceBelow = innerHeight - target.bottom - offset - gap;
    const spaceAbove = target.top - offset - gap;
    panel.style.maxHeight = '';
    const natural = panel.offsetHeight;
    const below = natural <= spaceBelow || spaceBelow >= spaceAbove;
    const height = Math.min(natural, Math.max(below ? spaceBelow : spaceAbove, 120));
    const left = Math.min(Math.max(gap, target.left), innerWidth - width - gap);
    panel.style.maxHeight = `${height}px`;
    panel.style.top = `${Math.max(gap, below ? target.bottom + offset : target.top - offset - height)}px`;
    panel.style.left = `${left}px`;
    panel.dataset.wedge = below ? 'top' : 'bottom';
    panel.style.setProperty('--wedge-at', `${Math.max(24, Math.min(target.left + Math.min(target.width / 2, 24) - left, width - 24))}px`);
}

export function installDocumentPreviews(token) {
    const { panel, eyebrow, title, titleRow, meta, body } = previewPanel('document-preview');
    panel.hidden = true;
    const open = document.createElement('a');
    open.className = 'preview-fullscreen quiet';
    open.textContent = '\u26f6';
    open.title = 'Open fullscreen';
    open.setAttribute('aria-label', 'Open previewed document fullscreen');
    open.rel = 'noopener noreferrer';
    titleRow.append(open);
    body.setAttribute('aria-live', 'polite');
    document.body.append(panel);

    let anchor = null;
    let openTimer;
    let closeTimer;
    let request = 0;
    let suppressedFocus = null;

    function place() {
        if (!anchor?.isConnected) {
            hide();
            return;
        }
        placePreview(panel, anchor);
    }

    function hide() {
        clearTimeout(openTimer);
        clearTimeout(closeTimer);
        request += 1;
        if (anchor) {
            anchor.removeAttribute('aria-describedby');
        }
        anchor = null;
        panel.hidden = true;
    }

    async function show(link, source) {
        clearTimeout(closeTimer);
        if (anchor === link && !panel.hidden) {
            return;
        }
        anchor?.removeAttribute('aria-describedby');
        anchor = link;
        link.setAttribute('aria-describedby', panel.id);
        const current = ++request;
        eyebrow.textContent = `PREVIEW / ${kind(source)}`;
        title.textContent = link.textContent.trim() || source;
        meta.textContent = source;
        open.href = link.href;
        body.textContent = 'Loading preview...';
        panel.hidden = false;
        body.scrollTop = 0;
        place();
        try {
            const document = await load(source, token);
            if (current !== request) {
                return;
            }
            title.textContent = document.title;
            meta.textContent = `${document.source} / ${document.status}`;
            body.innerHTML = renderMarkdown(document.contents, document.source);
        } catch (error) {
            if (current !== request) {
                return;
            }
            body.textContent = error.message;
        }
        place();
    }

    function linkFrom(target) {
        const link = target instanceof Element ? target.closest('a[href]') : null;
        if (!link || panel.contains(link)) {
            return null;
        }
        const source = previewSource(link);
        return source ? { link, source } : null;
    }

    function scheduleHide() {
        clearTimeout(openTimer);
        clearTimeout(closeTimer);
        closeTimer = setTimeout(hide, closeDelayMs);
    }

    document.addEventListener('pointerover', event => {
        const found = linkFrom(event.target);
        if (found) {
            clearTimeout(closeTimer);
            clearTimeout(openTimer);
            openTimer = setTimeout(() => show(found.link, found.source), openDelayMs);
        }
    });
    document.addEventListener('pointerout', event => {
        if (linkFrom(event.target) && !panel.contains(event.relatedTarget)) {
            scheduleHide();
        }
    });
    document.addEventListener('focusin', event => {
        const found = linkFrom(event.target);
        if (found && found.link === suppressedFocus) {
            suppressedFocus = null;
        } else if (found) {
            void show(found.link, found.source);
        } else if (!panel.contains(event.target)) {
            hide();
        }
    });
    document.addEventListener('focusout', event => {
        if (linkFrom(event.target) && !panel.contains(event.relatedTarget)) {
            scheduleHide();
        }
    });
    panel.addEventListener('pointerenter', () => clearTimeout(closeTimer));
    panel.addEventListener('pointerleave', event => {
        if (!anchor?.contains(event.relatedTarget)) {
            scheduleHide();
        }
    });
    panel.addEventListener('focusout', event => {
        if (!panel.contains(event.relatedTarget) && event.relatedTarget !== anchor) {
            scheduleHide();
        }
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !panel.hidden) {
            const link = anchor;
            const returnFocus = panel.contains(document.activeElement);
            hide();
            if (returnFocus && link) {
                suppressedFocus = link;
                link.focus();
            }
        }
    });
    document.addEventListener('workbench:navigate', hide);
    addEventListener('scroll', event => !panel.hidden && !panel.contains(event.target) && place(), true);
    addEventListener('resize', () => !panel.hidden && place());
}

export function renderFileChanges({ patches, files, truncated }, openDiff) {
    const changes = document.createDocumentFragment();
    for (const { name, text, truncated: patchTruncated } of patches ?? files.map(name => ({ name }))) {
        const section = document.createElement('section');
        section.className = 'file-change';
        const title = document.createElement('h4');
        title.textContent = name;
        section.append(title);
        if (text) {
            if (openDiff && /^[+-]/m.test(text)) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'quiet';
                button.textContent = 'Open in VS Code';
                const status = document.createElement('span');
                status.setAttribute('role', 'status');
                const actions = document.createElement('div');
                actions.className = 'file-change-actions';
                actions.append(button, status);
                button.onclick = async () => {
                    button.disabled = true;
                    status.textContent = '';
                    try {
                        await openDiff({ name, text, truncated: patchTruncated === true });
                        status.textContent = 'Opened in VS Code.';
                    } catch (error) {
                        status.textContent = error.message;
                    } finally {
                        button.disabled = false;
                    }
                };
                section.append(actions);
            }
            const pre = document.createElement('pre');
            for (const line of text.split('\n')) {
                const row = document.createElement('span');
                if (line.startsWith('+')) {
                    row.className = 'diff-added';
                } else if (line.startsWith('-')) {
                    row.className = 'diff-removed';
                } else if (line.startsWith('@@ ')) {
                    row.className = 'diff-hunk';
                }
                row.textContent = line;
                pre.append(row);
            }
            section.append(pre);
        } else {
            const note = document.createElement('p');
            note.textContent = truncated ? 'No lines shown in this preview.' : 'No line changes were reported.';
            section.append(note);
        }
        changes.append(section);
    }
    if (truncated) {
        const note = document.createElement('p');
        note.className = 'file-change-note';
        note.textContent = 'Diff truncated.';
        changes.append(note);
    }
    return changes;
}

export function installDiffPreview(dialog, log, openDiff) {
    const { panel, eyebrow, title, meta, body } = previewPanel('diff-preview');
    panel.popover = 'auto';
    eyebrow.textContent = 'PREVIEW / DIFF';
    title.textContent = 'File changes';
    dialog.append(panel);
    let anchor;

    function place() {
        if (panel.matches(':popover-open')) {
            if (anchor?.getClientRects().length) {
                placePreview(panel, anchor);
            } else {
                panel.hidePopover();
            }
        }
    }

    log.addEventListener('scroll', place);
    addEventListener('resize', place);
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape' && panel.matches(':popover-open')) {
            event.preventDefault();
            panel.hidePopover();
            anchor?.focus();
        }
    });

    return (trigger, edits) => {
        if (anchor === trigger && panel.matches(':popover-open')) {
            panel.hidePopover();
            return;
        }
        anchor = trigger;
        const shown = edits.slice(0, 5);
        meta.textContent = [
            trigger.getAttribute('aria-label'),
            shown.length < edits.length ? `Showing ${shown.length} of ${edits.length} diffs` : ''
        ].filter(Boolean).join(' / ');
        body.replaceChildren(...shown.map(edit => renderFileChanges(edit, openDiff)));
        panel.showPopover({ source: trigger });
        body.scrollTop = 0;
        place();
    };
}
