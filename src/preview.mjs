import { documentKind, scrollToCitation } from './document-content.mjs';
import { positionOverlay } from './overlay-position.mjs';
import { linkTarget } from './link-target.mjs';
import { describeLinkOutcome } from './link-outcome.mjs';

const openDelayMs = 350;
const closeDelayMs = 250;
const gap = 8;

function previewPanel(id) {
    const panel = document.createElement('div');
    panel.className = 'document-preview preview-panel speech-bubble';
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
    body.className = 'markdown-body surface-scroll-body';
    panel.append(header, body);
    return { panel, header, eyebrow, title, titleRow, meta, body };
}

function placePreview(panel, anchor, options) {
    return positionOverlay(panel, anchor, { sides: ['below', 'above'], gap, offset: gap + 6, fitHeight: true, align: 'near-start', ...options });
}

function previewTimers(hide, closeDelay = closeDelayMs) {
    let opening;
    let closing;
    const cancelOpen = () => clearTimeout(opening);
    const cancelClose = () => clearTimeout(closing);
    const cancel = () => {
        cancelOpen();
        cancelClose();
    };
    return {
        cancel, cancelClose, cancelOpen,
        open(show) {
            cancel();
            opening = setTimeout(show, openDelayMs);
        },
        close() {
            cancel();
            closing = setTimeout(hide, closeDelay);
        }
    };
}

const previewOrigins = new WeakMap();
const anchoredPreviews = new Map();
let suppressedFocus;

export function suppressPreviewFocus(anchor) {
    suppressedFocus = anchor;
    queueMicrotask(() => { if (suppressedFocus === anchor) suppressedFocus = null; });
}

function installPreviewDismissal() {
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        let surface = event.target instanceof Element && event.target.closest(':modal, :popover-open');
        if (anchoredPreviews.has(surface)) surface = surface.parentElement?.closest(':modal, :popover-open');
        if (!surface && [...document.querySelectorAll(':modal, :popover-open')]
            .some(candidate => !anchoredPreviews.has(candidate) && candidate.getAttribute('role') !== 'tooltip')) return;
        for (const [panel, dismiss] of [...anchoredPreviews].reverse()) {
            if (panel.hidden || panel.parentElement?.closest(':modal, :popover-open') !== (surface || null)) continue;
            event.preventDefault();
            dismiss();
            break;
        }
    }, true);
}

export function originatingPreview(node) {
    for (let parent = node; parent; parent = parent.parentElement) {
        const origin = previewOrigins.get(parent);
        if (origin) return origin;
    }
    return null;
}

export function createAnchoredPreview(panel, { onHide, closeDelay } = {}) {
    if (!anchoredPreviews.size) installPreviewDismissal();
    let anchor = null;
    const timers = previewTimers(hide, closeDelay);
    function owns(node) {
        if (panel.contains(node) || anchor?.contains(node)) return true;
        return panel.contains(originatingPreview(node)?.anchor ?? null);
    }
    function hide() {
        timers.cancel();
        const previous = anchor;
        anchor = null;
        previewOrigins.delete(panel);
        if (panel.matches(':popover-open')) panel.hidePopover();
        panel.hidden = true;
        onHide?.(previous);
    }
    const dismiss = () => {
        const trigger = panel.contains(document.activeElement) && anchor;
        hide();
        const focus = trigger && (trigger.matches('a,button') ? trigger : trigger.querySelector('button'));
        if (focus?.checkVisibility()) {
            suppressPreviewFocus(focus);
            focus.focus({ preventScroll: true });
        }
    };
    anchoredPreviews.set(panel, dismiss);
    const leave = event => { if (owns(event.target) && !owns(event.relatedTarget)) timers.close(); };
    document.addEventListener('pointerover', event => { if (owns(event.target)) timers.cancelClose(); });
    document.addEventListener('pointerout', leave);
    document.addEventListener('focusin', event => { if (owns(event.target)) timers.cancelClose(); });
    document.addEventListener('focusout', leave);
    document.addEventListener('pointerdown', event => { if (!owns(event.target)) hide(); });
    document.addEventListener('workbench:navigate', hide);
    document.addEventListener('close', event => {
        if (event.target.contains(panel)) hide();
    }, true);
    document.addEventListener('toggle', event => {
        if (event.newState === 'closed' && event.target !== panel && event.target.contains(panel)) hide();
    }, true);
    return {
        get anchor() { return anchor; },
        setAnchor(next) {
            anchor = next;
            const origin = { anchor: next, active: () => !panel.hidden && previewOrigins.get(panel) === origin };
            previewOrigins.set(panel, origin);
            anchoredPreviews.delete(panel);
            anchoredPreviews.set(panel, dismiss);
            return origin;
        },
        timers, hide
    };
}

export function installDocumentPreviews(loadDocument) {
    const { panel, eyebrow, title, titleRow, meta, body } = previewPanel('document-preview');
    panel.popover = 'manual';
    panel.classList.add('surface-reveal', 'surface-fade');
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

    let hoverLink;
    const preview = createAnchoredPreview(panel, {
        onHide(anchor) {
            anchor?.removeAttribute('aria-describedby');
        }
    });
    const { timers, hide } = preview;

    function place() {
        if (!preview.anchor?.checkVisibility()) {
            hide();
            return;
        }
        placePreview(panel, preview.anchor);
    }

    async function show(link, target) {
        timers.cancelClose();
        if (!link.checkVisibility()) return;
        if (preview.anchor === link && !panel.hidden) {
            return;
        }
        preview.anchor?.removeAttribute('aria-describedby');
        const origin = preview.setAnchor(link);
        link.setAttribute('aria-describedby', panel.id);
        const host = link.closest(':modal, :popover-open') ?? document.body;
        if (panel.parentElement !== host) {
            if (panel.matches(':popover-open')) panel.hidePopover();
            host.append(panel);
        }
        eyebrow.textContent = `PREVIEW / ${documentKind(target)}`;
        title.textContent = target.kind === 'file' ? target.path : link.textContent.trim() || target.path;
        meta.textContent = '';
        open.href = link.href;
        body.textContent = 'Loading preview...';
        panel.hidden = false;
        if (!panel.matches(':popover-open')) panel.showPopover({ source: link });
        body.scrollTop = 0;
        place();
        const result = await loadDocument(target, { preview: true });
        if (!origin.active()) return;
        if (!link.checkVisibility()) {
            hide();
            return;
        }
        const detail = describeLinkOutcome(result);
        if (result.status === 'ready') {
            title.textContent = detail.title;
            meta.textContent = detail.message;
            body.replaceChildren(result.body);
        } else {
            meta.textContent = detail.title;
            body.textContent = detail.message;
        }
        place();
        if (target.heading) scrollToCitation(body, result.scrollTarget);
    }

    function linkFrom(element) {
        const link = element instanceof Element ? element.closest('a[href]') : null;
        if (!link || link.hasAttribute('download') || link.hasAttribute('data-no-document-preview') || panel.contains(link)) {
            return null;
        }
        const target = linkTarget(link, location);
        return target?.kind === 'document' || target?.kind === 'file' ? { link, target } : null;
    }

    document.addEventListener('pointerover', event => {
        const found = linkFrom(event.target);
        if (found && event.pointerType !== 'touch' && !found.link.contains(event.relatedTarget)) {
            hoverLink = found.link;
            timers.open(() => show(found.link, found.target));
        }
    });
    document.addEventListener('focusin', event => {
        const found = linkFrom(event.target);
        const suppressed = found && found.link === suppressedFocus;
        if (found && !suppressed) {
            timers.cancelOpen();
            void show(found.link, found.target);
        } else if (!panel.contains(event.target)) {
            hide();
        }
    });
    document.addEventListener('pointerout', event => {
        if (hoverLink?.contains(event.target) && !hoverLink.contains(event.relatedTarget)) {
            if (panel.contains(event.relatedTarget) || preview.anchor?.contains(event.relatedTarget)) timers.cancelOpen();
            else timers.close();
            hoverLink = null;
        }
    });
    addEventListener('scroll', event => !panel.hidden && !panel.contains(event.target) && place(), true);
    addEventListener('resize', () => !panel.hidden && place());
}

export function installSubagentPreview(dialog, chatIntent, scrollToBottom) {
    const { panel, header, eyebrow, title, meta, body } = previewPanel('subagent-preview');
    panel.popover = 'manual';
    panel.classList.add('surface-fade');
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
