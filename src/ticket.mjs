import { renderMarkdown } from './markdown.mjs';
import { createNavigation } from './navigation.mjs';
import { loadDocument, loadProjectFile } from './renderer-request.mjs';

const $ = selector => document.querySelector(selector);

export async function loadSource(request, file, line, { contextLines } = {}) {
    if (!/^[1-9]\d*$/.test(line ?? '') || !Number.isSafeInteger(Number(line))) {
        throw new Error('Provide a valid source line.');
    }
    const bytes = await (await loadProjectFile(request, file)).arrayBuffer();
    let text;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        throw new Error('This file cannot be shown as UTF-8 text.', { cause: error });
    }
    if (text.includes('\0')) throw new Error('This file cannot be shown as text.');
    const lines = text.split(/\r\n|\n|\r/);
    const index = Number(line) - 1;
    const code = document.createElement('pre');
    let highlight;
    if (index >= lines.length) {
        if (contextLines !== undefined) throw new Error(`Line ${line} no longer exists.`);
        code.textContent = text;
    } else {
        const start = contextLines === undefined ? 0 : Math.max(0, index - contextLines);
        const end = contextLines === undefined ? lines.length : Math.min(lines.length, index + contextLines + 1);
        highlight = document.createElement('mark');
        highlight.textContent = lines[index] || ' ';
        if (index > start) code.append(`${lines.slice(start, index).join('\n')}\n`);
        code.append(highlight);
        if (index + 1 < end) code.append(`\n${lines.slice(index + 1, end).join('\n')}`);
    }
    return { code, highlight };
}

export function installDocumentNavigation(requestDocument) {
    const dashboard = $('#dashboard');
    const view = $('#document-view');
    const overlay = $('#document-overlay');
    let originDialog = null;
    let request = 0;
    const navigation = createNavigation(window, async url => {
        const current = ++request;
        document.dispatchEvent(new Event('workbench:navigate'));
        const isHome = url.pathname === '/';
        const fromDialog = !isHome && originDialog?.matches(':modal');
        const wasOverlay = overlay.open;
        dashboard.hidden = !isHome && !fromDialog;
        view.hidden = isHome;
        if (fromDialog) {
            if (!wasOverlay) {
                overlay.append(view);
                overlay.showModal();
            }
            overlay.scrollTo(0, 0);
        } else {
            if (wasOverlay) {
                overlay.after(view);
                overlay.close();
            }
            if (!wasOverlay || !isHome) {
                (isHome ? dashboard : view).scrollTo(0, 0);
                window.scrollTo(0, 0);
            }
        }
        if (isHome) {
            document.title = 'Workbench';
            return;
        }
        document.title = 'Document / Workbench';
        $('#ticket-title').textContent = 'Loading document...';
        $('#ticket-source').textContent = '';
        $('#ticket-contents').hidden = true;
        $('#document-error').hidden = true;
        $('#document-kind').textContent = 'WORKBENCH / DOCUMENT';
        try {
            const params = new URLSearchParams(url.hash.slice(1));
            const file = params.get('file');
            if (file) {
                const line = params.get('line');
                const { code, highlight } = await loadSource(requestDocument, file, line);
                if (current !== request) return;
                document.title = `${file} / Workbench`;
                $('#document-kind').textContent = 'WORKBENCH / SOURCE';
                $('#ticket-title').textContent = file;
                $('#ticket-source').textContent = highlight ? `Line ${line}` : `Line ${line} no longer exists`;
                const contents = $('#ticket-contents');
                contents.replaceChildren(code);
                contents.hidden = false;
                $('#ticket-title').focus({ preventScroll: true });
                highlight?.scrollIntoView({ block: 'center', inline: 'nearest' });
                return;
            }
            const source = params.get('source');
            if (!source) {
                throw new Error('No document source provided.');
            }
            const ticket = await loadDocument(requestDocument, source);
            if (current !== request) {
                return;
            }
            document.title = `${ticket.title} / Workbench`;
            $('#ticket-title').textContent = ticket.title;
            $('#ticket-source').textContent = `${ticket.source} / ${ticket.status}`;
            $('#document-kind').textContent = `WORKBENCH / ${source.endsWith('/spec.md') ? 'SPEC' : source.endsWith('/map.md') ? 'MAP' : 'TICKET'}`;
            $('#ticket-contents').innerHTML = renderMarkdown(ticket.contents, ticket.source);
            $('#ticket-contents').hidden = false;
            $('#ticket-title').focus({ preventScroll: true });
        } catch (error) {
            if (current !== request) {
                return;
            }
            $('#ticket-title').textContent = 'Cannot open document';
            $('#document-error').textContent = error.message;
            $('#document-error').hidden = false;
        }
    });

    $('#document-back').onclick = () => navigation.back();
    overlay.addEventListener('cancel', event => {
        event.preventDefault();
        navigation.back();
    });
    document.addEventListener('close', event => {
        if (event.target === originDialog && !originDialog.open) originDialog = null;
    }, true);
    document.addEventListener('click', event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            return;
        }
        const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
        if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) {
            return;
        }
        const href = link.getAttribute('href');
        if (href.startsWith('#') && !view.hidden && $('#ticket-contents').contains(link)) {
            event.preventDefault();
            const target = document.getElementById(href.slice(1));
            if (target && $('#ticket-contents').contains(target)) {
                target.scrollIntoView();
            }
            return;
        }
        if (location.pathname === '/' && link.origin === location.origin && link.pathname === '/ticket.html') {
            originDialog = link.closest(':modal');
        }
        if (navigation.open(link.href)) {
            event.preventDefault();
        }
    });
}
