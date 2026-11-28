import { renderMarkdown } from './markdown.mjs';
import { createNavigation } from './navigation.mjs';

const $ = selector => document.querySelector(selector);

export function installDocumentNavigation(token) {
    let request = 0;
    const navigation = createNavigation(window, async url => {
        const current = ++request;
        document.dispatchEvent(new Event('workbench:navigate'));
        const isHome = url.pathname === '/';
        $('#dashboard').hidden = !isHome;
        $('#document-view').hidden = isHome;
        window.scrollTo(0, 0);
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
            const source = new URLSearchParams(url.hash.slice(1)).get('source');
            if (!source) {
                throw new Error('No document source provided.');
            }
            const response = await fetch(`/api/document?${new URLSearchParams({ source })}`, {
                headers: { 'X-Workbench-Token': token }
            });
            const ticket = await response.json();
            if (current !== request) {
                return;
            }
            if (!response.ok) {
                throw new Error(ticket.error || `Cannot open document (${response.status}).`);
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
    document.addEventListener('click', event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            return;
        }
        const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
        const href = link?.getAttribute('href');
        if (href?.startsWith('#') && !$('#document-view').hidden && $('#ticket-contents').contains(link)) {
            event.preventDefault();
            const target = document.getElementById(href.slice(1));
            if (target && $('#ticket-contents').contains(target)) {
                target.scrollIntoView();
            }
            return;
        }
        if (link && !link.hasAttribute('download') && (!link.target || link.target === '_self') && navigation.open(link.href)) {
            event.preventDefault();
        }
    });
}
