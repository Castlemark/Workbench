import { renderMarkdown } from './markdown.mjs';
import { positionOverlay } from './overlay-position.mjs';
import { loadDocument } from './renderer-request.mjs';
import { loadSource } from './ticket.mjs';

const openDelayMs = 350;
const closeDelayMs = 250;
const cacheMs = 15000;
const gap = 8;
const cache = new Map();

function previewTarget(link) {
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || url.pathname !== '/ticket.html') {
        return null;
    }
    const params = new URLSearchParams(url.hash.slice(1));
    const file = params.get('file');
    if (file) return { file, line: params.get('line') };
    const source = params.get('source');
    return source ? { source } : null;
}

function kind(source) {
    return source.endsWith('/spec.md') ? 'SPEC' : source.endsWith('/map.md') ? 'MAP' : 'TICKET';
}

function load(source, request) {
    const cached = cache.get(source);
    if (cached && Date.now() - cached.loadedAt < cacheMs) {
        return cached.promise;
    }
    const promise = loadDocument(request, source);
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
    return { panel, header, eyebrow, title, titleRow, meta, body };
}

function placePreview(panel, anchor, options) {
    return positionOverlay(panel, anchor, { sides: ['below', 'above'], gap, offset: gap + 6, fitHeight: true, align: 'near-start', ...options });
}

function previewTimers(hide) {
    let opening;
    let closing;
    const cancelClose = () => clearTimeout(closing);
    const cancel = () => {
        clearTimeout(opening);
        cancelClose();
    };
    return {
        cancel, cancelClose,
        open(show) {
            cancel();
            opening = setTimeout(show, openDelayMs);
        },
        close() {
            cancel();
            closing = setTimeout(hide, closeDelayMs);
        }
    };
}

export function installDocumentPreviews(requestDocument) {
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
    const timers = previewTimers(hide);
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
        timers.cancel();
        request += 1;
        if (anchor) {
            anchor.removeAttribute('aria-describedby');
        }
        anchor = null;
        panel.hidden = true;
    }

    async function show(link, { source, file, line }) {
        timers.cancelClose();
        if (anchor === link && !panel.hidden) {
            return;
        }
        anchor?.removeAttribute('aria-describedby');
        anchor = link;
        link.setAttribute('aria-describedby', panel.id);
        const host = link.closest(':modal, :popover-open') ?? document.body;
        if (panel.parentElement !== host) {
            host.append(panel);
        }
        const current = ++request;
        eyebrow.textContent = `PREVIEW / ${file ? 'SOURCE' : kind(source)}`;
        title.textContent = file || link.textContent.trim() || source;
        meta.textContent = file ? (line ? `Line ${line}` : '') : source;
        open.href = link.href;
        body.textContent = 'Loading preview...';
        panel.hidden = false;
        body.scrollTop = 0;
        place();
        try {
            if (file) {
                const { code } = await loadSource(requestDocument, file, line, { contextLines: 2 });
                if (current !== request) return;
                body.replaceChildren(code);
            } else {
                const document = await load(source, requestDocument);
                if (current !== request) return;
                title.textContent = document.title;
                meta.textContent = `${document.source} / ${document.status}`;
                body.innerHTML = renderMarkdown(document.contents, document.source);
            }
        } catch (error) {
            if (current !== request) {
                return;
            }
            body.textContent = error.message;
        }
        place();
    }

    function linkFrom(element) {
        const link = element instanceof Element ? element.closest('a[href]') : null;
        if (!link || link.hasAttribute('data-no-document-preview') || panel.contains(link)) {
            return null;
        }
        const target = previewTarget(link);
        return target ? { link, target } : null;
    }

    document.addEventListener('pointerover', event => {
        const found = linkFrom(event.target);
        if (found) {
            timers.open(() => show(found.link, found.target));
        }
    });
    document.addEventListener('pointerout', event => {
        if (linkFrom(event.target) && !panel.contains(event.relatedTarget)) {
            timers.close();
        }
    });
    document.addEventListener('focusin', event => {
        const found = linkFrom(event.target);
        if (found && found.link === suppressedFocus) {
            suppressedFocus = null;
        } else if (found) {
            void show(found.link, found.target);
        } else if (!panel.contains(event.target)) {
            hide();
        }
    });
    document.addEventListener('focusout', event => {
        if (linkFrom(event.target) && !panel.contains(event.relatedTarget)) {
            timers.close();
        }
    });
    panel.addEventListener('pointerenter', timers.cancelClose);
    panel.addEventListener('pointerleave', event => {
        if (!anchor?.contains(event.relatedTarget)) {
            timers.close();
        }
    });
    panel.addEventListener('focusout', event => {
        if (!panel.contains(event.relatedTarget) && event.relatedTarget !== anchor) {
            timers.close();
        }
    });
    document.addEventListener('pointerdown', event => {
        if (!panel.contains(event.target) && !anchor?.contains(event.target)) hide();
    });
    document.addEventListener('keydown', event => {
        const surface = event.target instanceof Element && event.target.closest(':modal, :popover-open');
        if (event.key === 'Escape' && !event.defaultPrevented && !panel.hidden
            && (surface ? surface === panel.parentElement : !document.querySelector(':modal, :popover-open'))) {
            event.preventDefault();
            const link = anchor;
            const returnFocus = panel.contains(document.activeElement);
            hide();
            if (returnFocus && link) {
                suppressedFocus = link;
                link.focus();
            }
        }
    }, true);
    document.addEventListener('close', event => {
        if (event.target === panel.parentElement) hide();
    }, true);
    document.addEventListener('workbench:navigate', hide);
    addEventListener('scroll', event => !panel.hidden && !panel.contains(event.target) && place(), true);
    addEventListener('resize', () => !panel.hidden && place());
}

export function installSubagentPreview(dialog, chatIntent, scrollToBottom) {
    const { panel, header, eyebrow, title, meta, body } = previewPanel('subagent-preview');
    panel.popover = 'manual';
    eyebrow.textContent = 'SUBAGENT CHAT';
    body.className = 'subagent-preview-body';
    const intent = chatIntent.cloneNode(true);
    intent.removeAttribute('id');
    const intentLabel = intent.querySelector('span');
    const defaultIntent = intentLabel.textContent;
    const content = document.createElement('div');
    content.className = 'subagent-preview-content';
    content.append(header, body, intent);
    panel.append(content);
    dialog.append(panel);
    let active;
    const timers = previewTimers(hide);

    function hide() {
        timers.cancel();
        if (!active) return false;
        const returnFocus = panel.contains(document.activeElement);
        const { trigger } = active;
        if (trigger.hasAttribute('aria-expanded')) trigger.setAttribute('aria-expanded', 'false');
        active = undefined;
        panel.hidePopover();
        body.replaceChildren();
        if (returnFocus && trigger.checkVisibility()) trigger.focus();
        return true;
    }

    function place() {
        if (!active) return;
        if (!active.trigger.checkVisibility()) {
            hide();
            return;
        }
        active.side = placePreview(panel, active.trigger, {
            ...(active.side ? { sides: [active.side] } : {}),
            fitHeight: 'available'
        });
    }

    function refresh(agent) {
        if (active?.agent !== agent) return;
        title.textContent = agent.assignment;
        meta.textContent = [agent.state[0].toUpperCase() + agent.state.slice(1),
            agent.error].filter(Boolean).join(' \u00b7 ');
        intent.hidden = agent.state !== 'running';
        intentLabel.textContent = agent.intent || defaultIntent;
        place();
    }

    function show(agent, trigger) {
        timers.cancel();
        if (trigger === active?.trigger || !trigger.checkVisibility()) return;
        const follow = active?.agent !== agent;
        if (active?.trigger.hasAttribute('aria-expanded')) active.trigger.setAttribute('aria-expanded', 'false');
        active = { agent, trigger };
        if (follow) body.replaceChildren(agent.transcript.log);
        if (trigger.hasAttribute('aria-expanded')) trigger.setAttribute('aria-expanded', 'true');
        if (!panel.matches(':popover-open')) panel.showPopover({ source: trigger });
        refresh(agent);
        if (follow) scrollToBottom(agent.transcript.log);
    }

    function insidePreview(target) {
        return panel.contains(target) || dialog.querySelector('#diff-preview:popover-open')?.contains(target);
    }

    function attach(agent, trigger, { activate = false, focusPreview = false } = {}) {
        const reveal = () => {
            const target = typeof agent === 'function' ? agent() : agent;
            if (target) show(target, trigger);
        };
        if (activate) {
            agent.transcript.log.tabIndex = 0;
            agent.transcript.log.setAttribute('role', 'log');
            agent.transcript.log.setAttribute('aria-label', 'Subagent transcript');
            trigger.setAttribute('aria-controls', panel.id);
            trigger.setAttribute('aria-haspopup', 'dialog');
            trigger.setAttribute('aria-expanded', 'false');
            trigger.addEventListener('click', () => {
                show(agent, trigger);
                agent.transcript.log.focus();
            });
        }
        trigger.addEventListener('pointerenter', event => {
            if (event.pointerType === 'touch') return;
            timers.open(reveal);
        });
        if (focusPreview) trigger.addEventListener('focusin', () => timers.open(reveal));
        trigger.addEventListener('pointerleave', event => {
            if (!insidePreview(event.relatedTarget) && !insidePreview(document.activeElement)) timers.close();
        });
        trigger.addEventListener('focusout', event => {
            if (!insidePreview(event.relatedTarget)) timers.close();
        });
    }

    panel.addEventListener('pointerenter', timers.cancelClose);
    panel.addEventListener('pointerleave', event => {
        if (!active?.trigger.contains(event.relatedTarget) && !insidePreview(event.relatedTarget) && !insidePreview(document.activeElement)) timers.close();
    });
    panel.addEventListener('focusout', event => {
        if (!insidePreview(event.relatedTarget) && !active?.trigger.contains(event.relatedTarget)) timers.close();
    });
    dialog.addEventListener('pointerdown', event => {
        if (!insidePreview(event.target) && !active?.trigger.contains(event.target)) hide();
    });
    dialog.addEventListener('toggle', event => {
        const trigger = active?.trigger;
        if (trigger && event.target instanceof HTMLDetailsElement && !event.target.open
            && event.target.contains(trigger) && trigger !== event.target.firstElementChild) hide();
    }, true);
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !event.defaultPrevented && active && !dialog.querySelector('[popover]:popover-open:not(#subagent-preview)')) {
            event.preventDefault();
            hide();
        }
    });
    dialog.addEventListener('scroll', event => { if (!panel.contains(event.target)) place(); }, true);
    addEventListener('resize', place);
    return { attach, hide, place, refresh };
}

export function renderFileChanges({ patches, files, truncated }) {
    const changes = document.createDocumentFragment();
    for (const { name, text } of patches ?? files.map(name => ({ name }))) {
        const section = document.createElement('section');
        section.className = 'file-change';
        const title = document.createElement('h4');
        title.textContent = name;
        section.append(title);
        if (text) {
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

export function installDiffPreview(dialog, log) {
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

    dialog.addEventListener('scroll', event => {
        if (event.target === log || event.target.contains(anchor)) place();
    }, true);
    addEventListener('resize', place);
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape' && panel.matches(':popover-open')) {
            event.preventDefault();
            panel.hidePopover();
            anchor?.focus();
        }
    });

    return (trigger, edits, { refresh = false } = {}) => {
        const openedHere = anchor === trigger && panel.matches(':popover-open');
        if (refresh && !openedHere) return;
        if (openedHere && (!refresh || !edits.length)) {
            panel.hidePopover();
            return;
        }
        anchor = trigger;
        const shown = edits.slice(0, 5);
        meta.textContent = [
            trigger.getAttribute('aria-label'),
            shown.length < edits.length ? `Showing ${shown.length} of ${edits.length} diffs` : ''
        ].filter(Boolean).join(' / ');
        body.replaceChildren(...shown.map(edit => renderFileChanges(edit)));
        if (!refresh) {
            panel.showPopover({ source: trigger });
            body.scrollTop = 0;
        }
        place();
    };
}
