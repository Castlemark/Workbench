import { createNavigation } from './navigation.mjs';
import { documentKind } from './document-content.mjs';
import { linkTarget, readTarget, targetHref } from './link-target.mjs';
import { originatingPreviewAnchor } from './preview.mjs';

const $ = selector => document.querySelector(selector);
const formats = {
    'file-url': ['File URL', 'file://host/example.txt', 'Workbench can open file URLs only for files on this computer inside the active project.'],
    absolute: ['Absolute file path', '/outside-project/example.txt', 'Workbench can open absolute paths only when they point to files inside the active project.'],
    scheme: ['Custom URL scheme', 'example-scheme:resource', 'Workbench does not launch other apps from custom URL schemes.'],
    fragment: ['File link with a fragment', 'src/example.js#section', 'Workbench recognizes line citations and Markdown headings, but could not read this fragment.'],
    path: ['Local path', '../outside-project/example.txt', 'Workbench needs a valid path to a file inside the active project.']
};
const blockedMessages = {
    'remote-file': 'This link points to a file on another computer. Workbench only opens local files inside the active project.',
    'outside-project': 'This link uses a parent-directory path. Workbench only opens files inside the active project.',
    'git-metadata': 'This link points to Git metadata. Workbench does not open files inside .git.'
};
const outcomeTitles = {
    blocked: 'Link blocked', missing: 'File not found', unsupported: 'Link format not supported', failed: 'Cannot open document'
};

export function installDocumentNavigation(requestDocument, loadDocument) {
    const dashboard = $('#dashboard');
    const view = $('#document-view');
    const overlay = $('#document-overlay');
    const scroll = $('#document-scroll');
    const title = $('#ticket-title');
    const meta = $('#ticket-source');
    const kind = $('#document-kind');
    const contents = $('#ticket-contents');
    const error = $('#document-error');
    const linkError = $('#link-error-dialog');
    const issue = $('#link-open-issue');
    const closeLinkError = $('#link-error-close');
    closeLinkError.onclick = () => linkError.close();
    linkError.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        linkError.close();
    });
    let issueDraft;

    function showLinkError(title, message, format) {
        const [type, example, explanation] = Object.hasOwn(formats, format) ? formats[format] : [];
        $('#link-error-title').textContent = title;
        $('#link-error-message').textContent = type ? `${type}. ${explanation}` : message;
        issueDraft = type ? {
            title: 'Unsupported link format in Workbench',
            body: `### What happened?\n\nWorkbench showed "Link format not supported".\n\n### Link format\n\n${type} (synthetic example): \`${example}\`\n\n### Expected behavior\n\n<!-- Describe what the link should open. Do not include private paths or URLs. -->`
        } : null;
        $('#link-issue-preview').hidden = !issueDraft;
        $('#link-issue-title').textContent = issueDraft?.title ?? '';
        $('#link-issue-body').textContent = issueDraft?.body ?? '';
        issue.hidden = !issueDraft;
        if (!linkError.open) linkError.showModal();
        closeLinkError.focus();
    }

    function showOutcome({ status, reason, message }) {
        const detail = Object.hasOwn(blockedMessages, reason) ? blockedMessages[reason] : null;
        showLinkError(outcomeTitles[status], message ?? detail ?? 'Workbench could not open this kind of link.',
            status === 'unsupported' ? reason : undefined);
    }

    let revision = 0;
    let routeRevision = 0;
    let originDialog;
    let originLink;
    let pendingLink;
    async function openWebLink(url) {
        const current = revision;
        try {
            await requestDocument('open-external', { url });
        } catch (error) {
            if (current === revision) showLinkError('Cannot open browser', error.message);
        }
    }
    issue.onclick = () => {
        if (issueDraft) void openWebLink(`https://github.com/Castlemark/Workbench/issues/new?${new URLSearchParams(issueDraft)}`);
    };

    const navigation = createNavigation(window, async (url, loaded) => {
        const current = ++routeRevision;
        revision += 1;
        document.dispatchEvent(new Event('workbench:navigate'));
        const isHome = url.pathname === '/';
        const fromDialog = !isHome && originDialog?.matches(':modal');
        dashboard.hidden = !isHome && !fromDialog;
        view.hidden = isHome;
        if (isHome && originLink?.checkVisibility() && document.activeElement !== originLink) {
            originLink.dispatchEvent(new Event('workbench:restore-link-focus', { bubbles: true }));
        }
        if (fromDialog && !overlay.open) {
            overlay.append(view);
            overlay.showModal();
        } else if (!fromDialog && overlay.open) {
            overlay.after(view);
            overlay.close();
        }
        if (isHome) {
            document.title = 'Workbench';
            if (originLink?.checkVisibility()) originLink.focus({ preventScroll: true });
            return;
        }
        scroll.scrollTop = 0;
        document.title = 'Document / Workbench';
        title.textContent = 'Loading document...';
        meta.textContent = '';
        kind.textContent = 'WORKBENCH / DOCUMENT';
        contents.hidden = true;
        error.hidden = true;
        const target = readTarget(url);
        const result = loaded ?? (target ? await loadDocument(target) : { status: 'failed', message: 'No document source provided.' });
        if (current !== routeRevision) return;
        if (result.status === 'ready') {
            document.title = `${result.title} / Workbench`;
            title.textContent = result.title;
            meta.textContent = result.label;
            kind.textContent = `WORKBENCH / ${documentKind(target)}`;
            contents.replaceChildren(result.body);
            contents.hidden = false;
            if (result.scrollTarget) {
                const { top, height } = result.scrollTarget.getBoundingClientRect();
                scroll.scrollTop += top - scroll.getBoundingClientRect().top - Math.max(0, (scroll.clientHeight - height) / 2);
            }
        } else {
            title.textContent = outcomeTitles[result.status];
            error.textContent = result.message;
            error.hidden = false;
        }
        title.focus({ preventScroll: true });
    });

    function back() {
        revision += 1;
        navigation.back();
    }
    $('#document-back').onclick = back;
    view.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        back();
    });
    overlay.addEventListener('cancel', event => {
        event.preventDefault();
        back();
    });
    document.addEventListener('close', event => {
        if (event.target === originDialog && !originDialog.open) originDialog = null;
        if (pendingLink?.revision === revision && event.target === pendingLink.dialog) {
            revision += 1;
        }
    }, true);

    async function openDocument(link, target) {
        const pending = { revision: ++revision, dialog: link.closest('dialog') };
        pendingLink = pending;
        const surface = link.closest(':modal, :popover-open');
        const from = location.href;
        const href = link.href;
        const trigger = originatingPreviewAnchor(link) ?? link;
        const result = await loadDocument(target);
        if (pendingLink === pending) pendingLink = null;
        if (pending.revision !== revision || from !== location.href || !trigger.checkVisibility()
            || (link.isConnected && href !== link.href)
            || (surface && !surface.matches(':modal, :popover-open'))) return;
        if (result.status !== 'ready') {
            showOutcome(result);
            return;
        }
        if (location.pathname === '/') {
            originDialog = link.closest(':modal');
            originLink = trigger;
        }
        navigation.open(targetHref(target), result);
    }

    function activate(event) {
        if (event.defaultPrevented || event.button !== (event.type === 'auxclick' ? 1 : 0)) return;
        const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
        if (!link || link.hasAttribute('download')) return;
        const target = linkTarget(link, location);
        if (!target) return;
        if (target.kind === 'web' || target.kind === 'blocked' || target.kind === 'unsupported') {
            event.preventDefault();
            revision += 1;
            if (target.kind === 'web') void openWebLink(target.url);
            else showOutcome({ status: target.kind, reason: target.reason });
        } else if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && (!link.target || link.target === '_self')) {
            event.preventDefault();
            if (target.kind === 'home') navigation.open('/');
            else void openDocument(link, target);
        }
    }
    document.addEventListener('click', activate);
    document.addEventListener('auxclick', activate);
}
