import { createNavigation } from './navigation.mjs';
import { documentKind, scrollToCitation } from './document-content.mjs';
import { graphLinkReplacement } from './graph.mjs';
import { describeLinkOutcome } from './link-outcome.mjs';
import { linkTarget } from './link-target.mjs';
import { originatingPreview, suppressPreviewFocus } from './preview.mjs';

const $ = selector => document.querySelector(selector);

function installLinkError(openWebLink) {
    const dialog = $('#link-error-dialog');
    const close = $('#link-error-close');
    const issue = $('#link-open-issue');
    let draft;
    let returnTarget;
    close.onclick = () => dialog.close();
    document.addEventListener('workbench:navigate', () => {
        returnTarget = undefined;
        if (dialog.open) dialog.close();
    });
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        const trigger = returnTarget?.();
        returnTarget = undefined;
        focusDocumentTrigger(trigger);
    });
    dialog.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        dialog.close();
    });
    issue.onclick = () => {
        if (draft) void openWebLink(`https://github.com/Castlemark/Workbench/issues/new?${new URLSearchParams(draft)}`);
    };
    return (detail, restore) => {
        draft = detail.draft;
        returnTarget = restore;
        $('#link-error-title').textContent = detail.title;
        $('#link-error-message').textContent = detail.message;
        $('#link-issue-preview').hidden = !draft;
        $('#link-issue-title').textContent = draft?.title ?? '';
        $('#link-issue-body').textContent = draft?.body ?? '';
        issue.hidden = !draft;
        if (!dialog.open) dialog.showModal();
        $('#link-error-scroll').scrollTop = 0;
        close.focus();
    };
}

function documentViewer(showLinkError) {
    const dashboard = $('#dashboard');
    const view = $('#document-view');
    const overlay = $('#document-overlay');
    const scroll = $('#document-scroll');
    const title = $('#ticket-title');
    const meta = $('#ticket-source');
    const kind = $('#document-kind');
    const contents = $('#ticket-contents');
    const error = $('#document-error');
    let shown;

    return (route, result) => {
        const { target, origin } = route;
        const home = target.kind === 'home';
        if (route !== shown) {
            shown = route;
            document.dispatchEvent(new Event('workbench:navigate'));
            const modal = !home && origin?.owner?.matches(':modal');
            dashboard.hidden = !home && !modal;
            view.hidden = home;
            if (modal && !overlay.open) {
                overlay.append(view);
                overlay.showModal();
            } else if (!modal && overlay.open) {
                const trigger = home && origin?.returnTrigger();
                if (trigger) suppressPreviewFocus(trigger);
                overlay.after(view);
                overlay.close();
            }
            document.title = home ? 'Workbench' : 'Document / Workbench';
            if (home) return;
            scroll.scrollTop = 0;
            title.textContent = 'Loading document...';
            meta.textContent = '';
            kind.textContent = 'WORKBENCH / DOCUMENT';
            contents.hidden = true;
            error.hidden = true;
        }
        const outcome = result ?? (['unsupported', 'blocked'].includes(target.kind) ? { status: target.kind, reason: target.reason } : null);
        if (!outcome) return;
        const detail = describeLinkOutcome(outcome);
        if (outcome.status === 'ready') {
            document.title = `${detail.title} / Workbench`;
            title.textContent = detail.title;
            meta.textContent = detail.message;
            kind.textContent = `WORKBENCH / ${documentKind(target)}`;
            contents.replaceChildren(outcome.body);
            contents.hidden = false;
        } else {
            title.textContent = detail.title;
            error.textContent = detail.message;
            error.hidden = false;
        }
        title.focus({ preventScroll: true });
        if (outcome.status === 'unsupported') showLinkError(detail, () => title);
        scrollToCitation(scroll, outcome.scrollTarget, { center: true });
    };
}

function activationOrigin(link) {
    const preview = originatingPreview(link);
    const trigger = preview?.anchor ?? link;
    const owner = trigger.closest('dialog');
    const popover = trigger.closest(':popover-open');
    const href = link.href;
    const replacement = graphLinkReplacement(trigger);
    return {
        owner, popover,
        returnTrigger: () => {
            if ((owner && !owner.open) || (popover && !popover.matches(':popover-open'))) return;
            return trigger.checkVisibility() ? trigger : replacement?.();
        },
        active: () => (!preview || preview.active()) && trigger.checkVisibility() && (!owner || owner.open)
            && (!popover || popover.matches(':popover-open')) && (!link.isConnected || link.href === href)
    };
}

function focusDocumentTrigger(trigger) {
    if (!trigger?.isConnected || !trigger.checkVisibility() || document.activeElement === trigger) return;
    suppressPreviewFocus(trigger);
    trigger.focus({ preventScroll: true });
}

export function installDocumentNavigation(requestDocument, load) {
    const showLinkError = installLinkError(url => navigation.open({ kind: 'web', url }, activationOrigin($('#link-open-issue'))));
    const navigation = createNavigation(window, {
        load, fail: (outcome, origin) => showLinkError(describeLinkOutcome(outcome),
            () => origin?.returnTrigger()),
        render: documentViewer(showLinkError), openWeb: url => requestDocument('open-external', { url }),
        restore: origin => focusDocumentTrigger(origin?.returnTrigger())
    });

    $('#document-back').onclick = navigation.back;
    $('#document-view').addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        navigation.back();
    });
    $('#document-overlay').addEventListener('cancel', event => {
        event.preventDefault();
        navigation.back();
    });
    document.addEventListener('close', event => navigation.cancel(event.target), true);
    document.addEventListener('beforetoggle', event => {
        if (event.newState === 'closed') navigation.cancel(event.target);
    }, true);

    function activate(event) {
        if (event.defaultPrevented || event.button !== (event.type === 'auxclick' ? 1 : 0)) return;
        const link = event.target instanceof Element ? event.target.closest('a[href]:not([download])') : null;
        if (!link) return;
        const target = linkTarget(link, location);
        if (!target) return;
        const internal = ['home', 'document', 'file'].includes(target.kind);
        if (internal && (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (link.target && link.target !== '_self'))) return;
        event.preventDefault();
        void navigation.open(target, activationOrigin(link));
    }
    document.addEventListener('click', activate);
    document.addEventListener('auxclick', activate);
}
