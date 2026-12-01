import { graphRenderKey, observeWorkflowMotion, paintSessionActivity, renderGraph } from './graph.mjs';
import { skillPrompt, transitionsFor } from './workflows.mjs';
import { hasStepDelivery, isStepDeliveryRejected, isStepDeliveryUncertain } from './step-state.mjs';
import { createChat } from './chat.mjs';
import { installDocumentPreviews } from './preview.mjs';
import { installDocumentNavigation } from './ticket.mjs';
import { copyHandoff, persistentDetails, referenceContext, renderContext, renderSummary } from './context.mjs';
import { workflowProgress } from './insights.mjs';
import { installProjectPicker } from './project-picker.mjs';
import { createDashboardRefresh } from './dashboard-refresh.mjs';
import { positionOverlay } from './overlay-position.mjs';
import { createRequest, loadDocument } from './renderer-request.mjs';
import { renderMarkdown } from './markdown.mjs';
import { animateBlockSize, measureBlockSize, motionAllowed, onMotionChange } from './motion.mjs';
import { attachTip, hideTip } from './tooltip.mjs';

const $ = selector => document.querySelector(selector);
const token = $('meta[name="workbench-token"]').content;
const request = createRequest(token);
installDocumentPreviews(request);
installDocumentNavigation(request);
let state;
let selected;
let remembersSelection = false;
let busy = false;
let activity;
let activitySessionId;
const closeErrors = new Map();
const activeSection = $('#active');
activeSection.append($('#chat-template').content.cloneNode(true));
const chat = createChat({ token, request });
const completionDialog = $('#complete-workflow-dialog');
const finishOnly = $('#finish-workflow-only');
const finishAndDeliver = $('#finish-and-deliver');
attachTip(finishOnly);
attachTip(finishAndDeliver);
const refreshButton = $('#refresh');
const refreshIcon = refreshButton.querySelector('svg');
const refreshStatus = $('#refresh-status');
let refreshStatusTimer;
attachTip(refreshButton);
void installProjectPicker(request);

const dashboardRefresh = createDashboardRefresh({
    load: () => request('state'),
    canRefresh: () => !busy && !completionDialog.open && (!state || !editing()),
    apply: next => applySnapshot(next, { background: true }),
    onError: showError
});
let catalogKey;
let activeView;

function finished(work) {
    return work.closed || work.currentStepId === null;
}

function rememberSelection(work) {
    if (!remembersSelection || !work || finished(work)) return;
    void request('workflow-selection', { workId: work.id }, { keepalive: true }).catch(showError);
}

async function confirmWorkflowCompletion(work, step) {
    if (busy || completionDialog.open) return;
    const form = completionDialog.querySelector('form');
    const close = completionDialog.querySelector('.dialog-close');
    const badge = completionDialog.querySelector('.completion-badge');
    const description = $('#complete-workflow-description');
    const progress = form.querySelector('.completion-progress');
    const status = form.querySelector('.completion-status');
    const error = form.querySelector('.completion-error');
    const actions = form.querySelector('.dialog-actions');
    const cancel = actions.querySelector('button[type="button"]');
    const hasSummary = Boolean(work.project && work.sessionId);
    const hasBranch = Boolean(work.workflowBranch);
    let deliveryMethod;
    $('#complete-workflow-heading').textContent = work.title;
    description.textContent = hasSummary
        ? 'Accept the review and save a summary alongside the tickets. Tool permissions will be allowed for this turn only.'
        : 'Accept the review and finish without a summary.';
    if (hasBranch) description.textContent += ' Finishing commits the completion records, including any other changes in the shared dashboard file. Nothing is pushed.';
    description.hidden = false;
    badge.hidden = true;
    progress.hidden = true;
    error.hidden = true;
    actions.hidden = false;
    cancel.textContent = 'Cancel';
    finishOnly.hidden = false;
    finishOnly.disabled = false;
    finishOnly.className = 'primary';
    finishOnly.dataset.tip = hasBranch
        ? 'Commit the completion records and stay on the workflow branch without delivering it.'
        : 'Record the workflow as complete. There is no workflow branch to deliver.';
    finishAndDeliver.hidden = true;
    finishAndDeliver.disabled = true;
    completionDialog.className = `chat-frame completion-dialog ${$('#active').className}`;
    cancel.onclick = close.onclick = () => {
        if (completionDialog.getAttribute('closedby') !== 'none') completionDialog.close();
    };
    completionDialog.oncancel = event => {
        if (completionDialog.getAttribute('closedby') === 'none') event.preventDefault();
    };
    const submitCompletion = async event => {
        event.preventDefault();
        if (actions.hidden) return;
        const method = event.submitter === finishAndDeliver ? deliveryMethod : undefined;
        if (event.submitter === finishAndDeliver && !method) return;
        const from = hasSummary ? measureBlockSize(completionDialog) : 0;
        hideTip();
        completionDialog.setAttribute('closedby', 'none');
        actions.hidden = true;
        error.hidden = true;
        let stream;
        let completed = false;
        let recordsCommitted = false;
        try {
            const input = operation(liveWork(work), step);
            if (hasSummary) {
                description.hidden = true;
                progress.hidden = false;
                badge.textContent = 'Working';
                badge.dataset.state = 'busy';
                badge.hidden = false;
                status.textContent = 'Connecting to the last agent session...';
                status.classList.add('chat-start-progress');
                animateBlockSize(completionDialog, from);
                status.focus();
                stream = chat.watchCompletion(work.sessionId, progress.querySelector('.chat-log'), text => { status.textContent = text; });
                await stream.ready;
                status.textContent = 'Writing the workflow summary...';
                await update('finish-workflow', input, { throwOnFailure: true });
                stream.close();
            } else {
                await update('choose', { ...input, nextStepId: null }, { throwOnFailure: true });
            }
            completed = true;
            if (hasBranch) {
                status.textContent = 'Committing completion records...';
                if (!hasSummary) description.textContent = status.textContent;
                await requestWorkflowDelivery(work, 'commit');
                recordsCommitted = true;
            }
            if (method) {
                status.textContent = method === 'merge' ? 'Merging the workflow branch...' : 'Checking the published branch...';
                const result = await requestWorkflowDelivery(work, method);
                renderWorkflowDeliveryResult(status, work, method, result);
                if (method === 'merge') void request('state').then(next => applySnapshot(next)).catch(showError);
            } else {
                status.textContent = hasSummary ? 'Workflow summary saved.' : 'Workflow completed.';
                if (recordsCommitted) status.append(' Completion records committed. No delivery was run.');
            }
            if (hasSummary) {
                badge.textContent = 'Saved';
                badge.dataset.state = 'idle';
                status.classList.remove('chat-start-progress');
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
            completionDialog.close();
        } catch (failure) {
            badge.textContent = 'Failed';
            badge.dataset.state = 'stopped';
            badge.hidden = false;
            status.classList.remove('chat-start-progress');
            status.textContent = completed ? 'Workflow completed.' : 'Workflow completion did not finish.';
            error.textContent = completed
                ? `${recordsCommitted ? 'Completion records are committed, but delivery did not finish.' : 'Completion records were not committed.'} ${failure.message} Use Deliver workflow on the completed item to retry.`
                : failure.message;
            error.hidden = false;
            cancel.textContent = 'Close';
            finishOnly.hidden = finishAndDeliver.hidden = true;
            actions.hidden = false;
            cancel.focus();
        } finally {
            stream?.close();
            completionDialog.setAttribute('closedby', 'any');
        }
    };
    form.onsubmit = submitCompletion;
    completionDialog.showModal();
    if (!hasBranch) return;
    try {
        const { mode } = await request('settings/workflow-delivery');
        if (!completionDialog.open || form.onsubmit !== submitCompletion || actions.hidden || finishOnly.hidden) return;
        if (mode === 'merge' || mode === 'pr') {
            deliveryMethod = mode;
            finishAndDeliver.dataset.tip = mode === 'merge'
                ? `Commit the completion records, then fast-forward ${work.targetBranch} locally. Nothing is pushed.`
                : 'Commit the completion records, then open the GitHub compare form if the branch is already pushed. Otherwise, push it yourself and retry delivery.';
            finishOnly.className = 'quiet';
            finishAndDeliver.hidden = finishAndDeliver.disabled = false;
            if (document.activeElement === cancel) finishAndDeliver.focus();
        }
    } catch (failure) {
        if (completionDialog.open && form.onsubmit === submitCompletion && !actions.hidden && !finishOnly.hidden) {
            error.textContent = `Could not load workflow delivery settings. You can still finish without delivering. ${failure.message}`;
            error.hidden = false;
        }
    }
}

function renderCompletionSummary(work) {
    const panel = persistentDetails(`${work.id}:completion-summary`, 'Workflow summary', 'workflow-completion-summary surface-reveal', true);
    panel.hidden = true;
    void loadDocument(request, work.completionSummary).then(doc => {
        if (!panel.isConnected) return;
        const body = element('div', undefined, 'markdown-body markdown-card');
        body.innerHTML = renderMarkdown(doc.contents, doc.source);
        panel.append(body);
        panel.hidden = false;
    }, error => {
        if (panel.isConnected) showError(error);
    });
    return panel;
}

function confirmClose(work, explanation) {
    const dialog = $('#close-dialog');
    $('#close-heading').textContent = `Close "${work.title}"?`;
    $('#close-description').textContent = explanation;
    dialog.returnValue = '';
    return new Promise(resolve => {
        dialog.addEventListener('close', () => resolve(dialog.returnValue === 'close'), { once: true });
        dialog.showModal();
    });
}

function closeControl(work) {
    const controls = element('span', undefined, 'work-controls');
    const error = closeErrors.get(work.id) ?? work.closeError;
    if (error) {
        const badge = element('span', '!', 'error-badge');
        badge.tabIndex = 0;
        badge.title = error;
        badge.setAttribute('aria-label', error);
        const tip = element('span', error, 'error-tip speech-bubble');
        tip.dataset.wedge = 'top';
        tip.setAttribute('aria-hidden', 'true');
        badge.append(tip);
        controls.append(badge);
    }
    const toggle = element('button', work.closed ? 'Closed' : 'Close', 'close-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', String(Boolean(work.closed)));
    toggle.disabled = Boolean(work.closed);
    toggle.setAttribute('aria-label', `Close ${work.title}`);
    const explanation = work.project
        ? 'This automatically sets the spec/map and every ticket, including done tickets, to won\'t do.'
        : 'No linked tracker files exist; this closes the dashboard item only.';
    toggle.title = work.closed ? 'Workflow closed' : explanation;
    toggle.onclick = async () => {
        if (busy || $('#close-dialog').open) {
            return;
        }
        if (await confirmClose(work, explanation)) {
            toggle.disabled = true;
            await update('close', { revision: state.revision, workId: work.id, confirmed: true });
            toggle.disabled = Boolean(work.closed);
        }
    };
    controls.append(toggle);
    return controls;
}

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) {
        node.textContent = text;
    }
    if (className) {
        node.className = className;
    }
    return node;
}

function showError(error) {
    $('#error').hidden = false;
    $('#error').textContent = error.message;
}

async function update(route, input, { throwOnFailure = false } = {}) {
    if (busy) {
        if (throwOnFailure) throw Object.assign(new Error('Another workflow action is in progress. Try again shortly.'), { notSent: true });
        return false;
    }
    busy = true;
    dashboardRefresh.invalidate();
    $('#error').hidden = true;
    try {
        const next = await request(route, input);
        if (route === 'close') {
            closeErrors.delete(input.workId);
        }
        if (route === 'create') {
            selected = next.createdId;
        }
        applySnapshot(next);
        if (route === 'create') rememberSelection(next.items.find(work => work.id === next.createdId));
        if (route === 'close' || route === 'finish-workflow' || (route === 'choose' && input.nextStepId === null)) {
            $('#completed-work').open = true;
        }
        return true;
    } catch (failure) {
        const error = route === 'finish-workflow' && failure.status === 404 && failure.message === 'Endpoint not found.'
            ? new Error('The running Workbench server does not support this completion request. Restart Workbench, reopen the side tab, and try again.', { cause: failure })
            : failure;
        if (route === 'close') {
            closeErrors.set(input.workId, error.message);
            render();
        }
        showError(error);
        try {
            applySnapshot(await request('state'));
        } catch (refreshError) {
            showError(new Error(`${error.message}\nRefresh also failed: ${refreshError.message}`));
        }
        if (throwOnFailure) throw error;
        return false;
    } finally {
        busy = false;
    }
}

function operation(work, current) {
    return { revision: state.revision, workId: work.id, stepId: current.id };
}

// Completing or retrying a step happens in the chat popup; the chart then offers the next path.
function finishFor(work, step, workflow) {
    return {
        status: work.status,
        choosesPath: transitionsFor(workflow, step.id).length > 1,
        tracker: ['shape', 'design', 'spec', 'tickets'].includes(step.id) || work.project
            ? () => {
                const latest = liveWork(work);
                return {
                    saved: latest?.trackerFolder,
                    suggested: latest?.project?.folder,
                    folders: state.projectWorkflows.filter(project => project.folder).map(project => project.folder)
                };
            } : undefined,
        complete: ({ notes, evidence, trackerFolder }) => update('complete', {
            ...operation(work, step), confirmed: true, notes, evidence, trackerFolder
        }, { throwOnFailure: true }),
        retry: () => update('retry', { ...operation(work, step), confirmed: true })
    };
}

function liveWork(work) {
    return state.items.find(item => item.id === work.id);
}

function openStepChat(work, step, workflow, beforeStart) {
    void chat.openStart({
        work, step, workflow, prompt: skillPrompt(work, step, state.artifact),
        needsBranch: Object.hasOwn(state, 'currentBranch') && !work.workflowBranch,
        finish: finishFor(work, step, workflow),
        start: async choice => {
            const current = liveWork(work);
            if (beforeStart && !(current?.currentStepId === step.id && current.status === 'ready') && !await beforeStart()) {
                throw Object.assign(new Error($('#error').textContent || 'Could not select the workflow step. Try again.'), { notSent: true });
            }
            try {
                await update('start', { ...operation(liveWork(work), step), ...choice }, { throwOnFailure: true });
                const sessionId = liveWork(work)?.sessionId;
                if (!sessionId) throw new Error('The server did not return a session for this skill request.');
                return sessionId;
            } catch (error) {
                const latest = liveWork(work);
                error.workflowBranchSaved = Boolean(latest?.workflowBranch);
                error.notSent ||= isStepDeliveryRejected(error.code) && latest?.currentStepId === step.id && latest.status === 'ready';
                throw error;
            }
        },
        checkSession: async () => {
            applySnapshot(await request('state'));
            const latest = liveWork(work);
            if (latest?.currentStepId !== step.id || !latest.sessionId
                || !hasStepDelivery(latest.status)) {
                throw new Error('There is no session to check yet. Refresh and check the workflow before trying again.');
            }
            return { sessionId: latest.sessionId, finish: finishFor(latest, step, workflow) };
        }
    });
}

function requestWorkflowDelivery(work, action) {
    return request('workflow-delivery', { revision: state.revision, workId: work.id, action, confirmed: true });
}

function renderWorkflowDeliveryResult(status, work, method, result) {
    if (method === 'commit') {
        status.textContent = result.commit ? `Completion records committed as ${result.commit}. Nothing was pushed.`
            : 'No uncommitted completion records.';
    } else if (result.url) {
        const link = element('a', 'Continue on GitHub');
        link.href = result.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        status.replaceChildren(link, ' to submit the pull request. The workflow is not merged.');
        link.click();
    } else {
        status.textContent = `Merged locally into ${work.targetBranch}. Nothing was pushed.`;
    }
}

function workflowDelivery(work) {
    const panel = element('section', undefined, 'detail workflow-delivery');
    panel.dataset.source = work.workflowBranch;
    panel.dataset.target = work.targetBranch;
    const status = element('p', '', 'hint');
    status.setAttribute('role', 'status');
    const button = element('button', 'Delivery options', 'quiet');
    button.type = 'button';
    const commit = element('button', 'Commit completion records', 'quiet');
    commit.type = 'button';
    const description = element('p', '', 'hint');
    let pending = false;
    const action = element('select');
    action.setAttribute('aria-label', 'Workflow delivery method');
    for (const [value, label] of [['pr', 'Open pull request'], ['merge', 'Merge directly (local only)'], ['manual', 'Manual']]) {
        const option = element('option', label);
        option.value = value;
        action.append(option);
    }
    const setAction = () => {
        button.textContent = action.selectedOptions[0].textContent;
        button.disabled = pending || action.value === 'manual';
        description.textContent = action.value === 'merge'
            ? `Commit any pending completion records, then fast-forward ${work.targetBranch} from ${work.workflowBranch}. Requires a clean checkout otherwise. Nothing is pushed.`
            : action.value === 'pr'
                ? 'Push the workflow branch first. This opens GitHub’s compare form without creating a PR or switching branches.'
                : 'No delivery action will run. You can deliver the workflow yourself.';
    };
    action.onchange = setAction;
    setAction();
    void request('settings/workflow-delivery').then(({ mode }) => {
        if ([...action.options].some(option => option.value === mode)) action.value = mode;
        setAction();
    }).catch(error => { status.textContent = error.message; });
    async function deliver(method) {
        const branches = `${work.workflowBranch} into ${work.targetBranch}`;
        const prompt = method === 'commit'
            ? `Commit the completion records on ${work.workflowBranch}? This includes any other changes in the shared dashboard file. No unrelated files will be committed.`
            : method === 'pr' ? `Open the GitHub pull request form for ${branches}? Workbench will not push or create the PR.`
                : `Commit any pending completion records, including changes in the shared dashboard file, and fast-forward ${branches} locally? This may switch the checkout to ${work.targetBranch}. Nothing will be pushed.`;
        if (!window.confirm(prompt)) return;
        pending = true;
        commit.disabled = button.disabled = action.disabled = true;
        status.textContent = method === 'commit' ? 'Checking completion records\u2026' : 'Checking branches\u2026';
        try {
            renderWorkflowDeliveryResult(status, work, method, await requestWorkflowDelivery(work, method));
        } catch (error) {
            status.textContent = error.message;
        } finally {
            pending = false;
            commit.disabled = action.disabled = false;
            setAction();
        }
    }
    button.onclick = () => deliver(action.value);
    commit.onclick = () => deliver('commit');
    panel.append(element('h3', 'Deliver workflow'), element('p', `${work.workflowBranch} into ${work.targetBranch}`),
        action, button, description, commit,
        element('p', 'Commit the dashboard and any completion summary separately if needed. This does not merge or push.', 'hint'), status);
    return panel;
}

function openLiveChat(work, step, workflow, readOnly = false) {
    void chat.openLive({ work, step, workflow, readOnly, finish: hasStepDelivery(work.status) ? finishFor(work, step, workflow) : undefined });
}

const itemPreview = element('div', undefined, 'item-preview');
itemPreview.id = 'item-preview';
itemPreview.setAttribute('role', 'dialog');
itemPreview.setAttribute('aria-label', 'Work item summary preview');
itemPreview.hidden = true;
document.body.append(itemPreview);
let itemPreviewRow = null;
let itemPreviewOpenTimer;
let itemPreviewCloseTimer;

function hideItemPreview() {
    clearTimeout(itemPreviewOpenTimer);
    clearTimeout(itemPreviewCloseTimer);
    itemPreviewRow = null;
    itemPreview.hidden = true;
    itemPreview.replaceChildren();
}

function showItemPreview(row) {
    const work = state.items.find(item => item.id === row.dataset.workId);
    const workflow = work && state.workflows.find(flow => flow.id === work.workflow);
    if (!workflow || work.id === selected || !row.isConnected) {
        hideItemPreview();
        return;
    }
    itemPreviewRow = row;
    itemPreview.className = `item-preview preview-panel speech-bubble ${workflow.accent}`;
    const body = element('div', undefined, 'item-preview-body');
    body.append(
        element('p', `${workflow.title.toUpperCase()} / ${work.closed ? 'CLOSED' : work.currentStepId === null ? 'COMPLETED' : 'IN PROGRESS'}`, 'eyebrow'),
        element('h3', work.title),
        renderSummary(work, workflow, (prompt, button) => { void copyHandoff(prompt, button); }));
    itemPreview.replaceChildren(body);
    itemPreview.hidden = false;
    positionOverlay(itemPreview, row, { sides: ['right', 'below', 'above'], offset: 15 });
}

function scheduleItemPreviewHide(related) {
    if (related instanceof Element && (itemPreview.contains(related) || itemPreviewRow?.contains(related) || related.closest('.document-preview'))) {
        return;
    }
    clearTimeout(itemPreviewOpenTimer);
    clearTimeout(itemPreviewCloseTimer);
    itemPreviewCloseTimer = setTimeout(hideItemPreview, 200);
}

for (const list of document.querySelectorAll('.item-list')) {
    list.addEventListener('pointerover', event => {
        const row = event.target instanceof Element ? event.target.closest('.item[data-work-id]') : null;
        if (!row || row === itemPreviewRow) {
            clearTimeout(itemPreviewCloseTimer);
            return;
        }
        clearTimeout(itemPreviewOpenTimer);
        clearTimeout(itemPreviewCloseTimer);
        if (row.dataset.selected === 'true') {
            hideItemPreview();
            return;
        }
        hideItemPreview();
        itemPreviewRow = row;
        itemPreviewOpenTimer = setTimeout(() => showItemPreview(row), 350);
    });
    list.addEventListener('pointerout', event => scheduleItemPreviewHide(event.relatedTarget));
}
itemPreview.addEventListener('pointerenter', () => clearTimeout(itemPreviewCloseTimer));
itemPreview.addEventListener('pointerleave', event => scheduleItemPreviewHide(event.relatedTarget));
document.addEventListener('pointerdown', event => {
    if (!itemPreview.contains(event.target) && !itemPreviewRow?.contains(event.target)
        && !$('#document-preview')?.contains(event.target)) hideItemPreview();
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !itemPreview.hidden && !document.querySelector(':modal, :popover-open')) {
        event.preventDefault();
        hideItemPreview();
    }
});
addEventListener('scroll', event => !itemPreview.hidden && !itemPreview.contains(event.target) && hideItemPreview(), true);

function renderCatalog() {
    const cards = $('#workflows');
    $('#new-work-button').disabled = Boolean(state.skillSetup);
    for (const card of cards.children) card.disabled = Boolean(state.skillSetup);
    const key = JSON.stringify(state.workflows);
    if (catalogKey === key) return;
    catalogKey = key;
    cards.replaceChildren();
    const select = $('#workflow');
    const previous = select.value;
    select.replaceChildren();
    for (const [index, workflow] of state.workflows.entries()) {
        const option = element('option', workflow.title);
        option.value = workflow.id;
        select.append(option);
        const card = element('button', undefined, `workflow-card ${workflow.accent}`);
        card.type = 'button';
        card.disabled = Boolean(state.skillSetup);
        card.append(element('span', `0${index + 1} / ${workflow.steps.length} SKILL NODES`, 'number'),
            element('h3', workflow.title), element('p', workflow.description),
            element('span', 'Start a work item \u2192', 'choose'));
        card.onclick = () => {
            select.value = workflow.id;
            openNewWork();
        };
        cards.append(card);
    }
    if (previous) {
        select.value = previous;
    }
}

function render() {
    renderCatalog();
    if (!state.items.some(work => work.id === selected)) {
        selected = (state.items.find(work => !finished(work)) ?? state.items[0])?.id;
    }
    for (const completed of [false, true]) {
        const items = $(completed ? '#completed-work .item-list' : '#open-work .item-list');
        const group = state.items.filter(work => Boolean(finished(work)) === completed);
        if (!group.length) {
            if (!items.firstElementChild?.matches('.hint')) {
                items.replaceChildren(element('p', completed ? 'No completed or closed workflows yet.' : 'No open workflows.', 'hint'));
            }
            continue;
        }
        const existing = new Map([...items.children].map(row => [row.dataset.workId, row]));
        let next = items.firstElementChild;
        for (const work of [...group].reverse()) {
            const workflow = state.workflows.find(flow => flow.id === work.workflow);
            let row = existing.get(work.id);
            existing.delete(work.id);
            if (!row) {
                row = element('div');
                row.dataset.workId = work.id;
                const heading = element('div', undefined, 'item-heading');
                const button = element('button', undefined, 'item-select');
                button.type = 'button';
                heading.append(button, element('span', undefined, 'workflow-badge'));
                row.append(heading);
            }
            const button = row.querySelector('.item-select');
            button.onclick = () => {
                selected = work.id;
                render();
                rememberSelection(work);
            };
            if (button.textContent !== work.title) button.textContent = work.title;
            button.setAttribute('aria-pressed', String(work.id === selected));
            row.className = `item ${workflow.accent}${completed ? ' completed' : ''}`;
            row.dataset.selected = String(work.id === selected);
            const { percent } = workflowProgress(work, workflow);
            const badge = row.querySelector('.workflow-badge');
            badge.className = `workflow-badge ${workflow.accent}`;
            if (badge.textContent !== `${percent}%`) badge.textContent = `${percent}%`;
            badge.title = `${workflow.title}: ${percent}% workflow progress${work.closed ? ' (closed)' : ''}`;
            button.setAttribute('aria-label', `${work.title}, ${badge.title}`);
            if (row !== next) items.insertBefore(row, next);
            next = row.nextElementSibling;
        }
        for (const row of existing.values()) {
            if (row === itemPreviewRow) hideItemPreview();
            row.remove();
        }
    }
    renderActive();
}

function showProjectSetup(active) {
    const { skill, sessionId } = state.skillSetup;
    if (chat.keepsSetupOpen(sessionId)) return;
    if (chat.isOpen()) chat.close();
    clearActiveContent(active);
    active.className = 'project-skill-setup';
    const work = { id: 'project-skill-setup', title: 'Set up repository skills', sessionId };
    const step = { title: 'Setup', skill };
    const workflow = { title: 'Repository', accent: 'orange', steps: [step] };
    const finish = {
        status: 'awaiting-confirmation',
        complete: async () => {
            busy = true;
            dashboardRefresh.invalidate();
            try {
                const next = await request('project-skill-setup/finish', {});
                await chat.leaveSetup();
                applySnapshot(next);
                active.classList.add('surface-reveal');
                $('#new-work-button').focus({ preventScroll: true });
            } finally {
                busy = false;
            }
        }
    };
    void chat.openSetup({
            work, step, workflow, finish,
            prompt: 'Run the setup skill to configure this repository’s issue tracker and domain documentation.',
            start: async ({ settings, note, attachments }) => {
                try {
                    return (await request('project-skill-setup/start', { settings, note, attachments })).sessionId;
                } catch (error) {
                    error.notSent = !['DELIVERY_FAILED', 'NETWORK_ERROR', 'SESSION_BUSY'].includes(error.code);
                    throw error;
                }
            },
            checkSession: async () => {
                const setup = (await request('state')).skillSetup;
                if (!setup?.sessionId) throw new Error('No setup session was found. Reload Workbench to retry.');
                return { sessionId: setup.sessionId, finish };
            }
    });
}

function clearActiveContent(active) {
    for (const child of [...active.children]) {
        if (child.id !== 'chat-dialog') child.remove();
    }
}

function renderActive(force = false) {
    const active = $('#active');
    const work = state.items.find(item => item.id === selected);
    const workflow = state.workflows.find(flow => flow.id === work?.workflow);
    const references = work ? referenceContext(state) : undefined;
    const key = JSON.stringify([work, workflow, references && { ...references, documents: [...references.documents] }, state.skillSetup, state.currentBranch]);
    if (!force && key === activeView?.key) return;
    const sameWork = work && activeView?.workId === work.id;
    const oldGraph = sameWork && active.querySelector(':scope > .graph-viewport');
    const oldDelivery = sameWork && active.querySelector('.workflow-delivery');
    const graphKey = work && graphRenderKey(workflow, work);
    const reuseGraph = !state.skillSetup && oldGraph && activeView.graphKey === graphKey;
    const scroll = oldGraph ? [oldGraph.scrollLeft, oldGraph.scrollTop] : null;
    const focused = oldGraph?.contains?.(document.activeElement) ? document.activeElement : null;
    const stopGraphMotion = reuseGraph ? activeView.stopGraphMotion : undefined;
    if (!reuseGraph) activeView?.stopGraphMotion?.();
    activeView = { key, graphKey, workId: work?.id, stopGraphMotion };
    if (state.skillSetup) {
        showProjectSetup(active);
        return;
    }
    if (active.classList.contains('project-skill-setup')) {
        chat.close();
    }
    clearActiveContent(active);
    active.className = '';
    if (!work) {
        const empty = element('div', undefined, 'empty');
        empty.append(element('p', 'LESS GUESSWORK. MORE MOMENTUM.', 'eyebrow'),
            element('h2', 'Make room for focused work.'),
            element('p', 'Choose a path above, describe the work, and move through each skill with a clear next step.'));
        active.append(empty);
        return;
    }
    active.className = workflow.accent;
    active.append(element('p', `${workflow.title.toUpperCase()} / ${work.closed ? 'CLOSED' : work.currentStepId === null ? 'COMPLETED' : 'IN PROGRESS'}`, 'eyebrow'));
    const heading = element('div', undefined, 'active-heading');
    heading.append(element('h2', work.title, 'active-title'), closeControl(work));
    active.append(heading, renderSummary(work, workflow, (prompt, button) => { void copyHandoff(prompt, button); }));
    if (work.workflowBranch && work.currentStepId !== null) {
        active.append(element('p', state.currentBranch === work.workflowBranch ? `Workflow branch: ${work.workflowBranch}`
            : `Tickets may be out of date. Check out ${work.workflowBranch} before sending a workflow skill.`, 'hint'));
    }
    if (!work.closed && work.currentStepId === null && work.completionSummary) active.append(renderCompletionSummary(work));
    const current = workflow.steps.find(step => step.id === work.currentStepId);
    const flow = reuseGraph ? oldGraph : renderGraph(workflow, work, {
        center: !scroll,
        activity: activitySessionId === work.sessionId ? activity : undefined,
        onStart: step => openStepChat(liveWork(work), step, workflow),
        onResume: step => openLiveChat(liveWork(work), step, workflow),
        onChoose: step => {
            const latest = liveWork(work);
            if (!step) {
                confirmWorkflowCompletion(latest, current);
                return;
            }
            openStepChat(latest, step, workflow, () => update('choose', { ...operation(liveWork(work), current), nextStepId: step.id }));
        }
    });
    active.append(flow);
    if (!reuseGraph) activeView.stopGraphMotion = observeWorkflowMotion(flow);
    if (scroll) flow.scrollTo(...scroll);
    if (focused) {
        const stepId = focused.dataset.stepId;
        const nextFocus = reuseGraph ? focused : stepId ? flow.querySelector(`[data-step-id="${CSS.escape(stepId)}"]:enabled`) ?? flow : flow;
        nextFocus.focus({ preventScroll: true });
    }
    active.append(element('p', 'Thicker green arrows mark confirmed transitions. Dotted grey arrows lead to or from steps that were not chosen. Scroll the chart to see every branch and loop.', 'hint'));
    if (work.inferredHistory?.length) {
        active.append(element('p', '“From artifacts” marks progress inferred from the tracker, not confirmed skill runs. New steps use the same invocation and confirmation controls.', 'hint'));
    }
    const openChat = (label, className = 'quiet') => {
        const node = element('button', label, `${className} open-chat`);
        node.type = 'button';
        node.onclick = () => openLiveChat(work, current, workflow, className === 'quiet');
        return node;
    };
    if (work.closed) {
        active.append(element('h3', 'Workflow closed.'), element('p', work.project
            ? 'The spec/map and tickets are marked won\'t do. This is not a successful completion or accepted review.'
            : 'This dashboard item is closed. No linked tracker files exist.', 'hint'));
    } else if (!current) {
        active.append(element('h3', 'Workflow complete.'), element('p', work.inferredHistory?.at(-1)?.nextStepId === null
            ? 'The spec/map and all tickets are marked done. Start another work item when you are ready.'
            : 'Chosen path confirmed and review accepted. Start another work item when you are ready.', 'hint'));
        if (work.sessionId) {
            active.append(openChat('View last chat'));
        }
        if (work.workflowBranch) {
            active.append(oldDelivery && oldDelivery.dataset.source === work.workflowBranch && oldDelivery.dataset.target === work.targetBranch
                ? oldDelivery : workflowDelivery(work));
        }
    } else {
        const detail = element('div', undefined, 'detail');
        detail.append(element('h3', current.title), element('p', current.instruction));
        if (work.status === 'ready') {
            detail.append(element('p', 'Click the highlighted step to open its chat and invoke the skill. Other steps stay disabled; only an explicitly chosen loop reopens a step.', 'hint'));
            if (work.sessionId) {
                detail.append(openChat('View previous chat'));
            }
        } else if (work.status === 'choosing') {
            detail.append(element('p', `${work.pendingOutcome?.inferred ? 'Step completion inferred from tracker artifacts.' : 'Step complete.'} Click the next step in the chart (marked “Choose”) to take that path and start its session.`, 'hint'));
            if (work.sessionId) {
                detail.append(openChat('View last chat'));
            }
        } else {
            detail.append(element('p', isStepDeliveryUncertain(work.status)
                ? 'Delivery may be in progress or interrupted. Check the chat, then complete the step or allow a retry there.'
                : 'The agent session for this step is open. Work with the agent in the chat, then complete the step there.', 'hint'));
            if (work.sessionId) {
                detail.append(openChat('Open chat', 'primary'));
            } else {
                const retry = element('button', 'Allow retry...', 'quiet');
                retry.type = 'button';
                retry.onclick = () => {
                    if (window.confirm('No agent session was recorded for this request. Only continue if it is safe to invoke this skill again. Allow retry?')) {
                        void update('retry', { ...operation(work, current), confirmed: true });
                    }
                };
                detail.append(retry);
            }
            if (work.error) {
                detail.append(element('p', work.error));
            }
        }
        active.append(detail);
    }
    const context = renderContext(work, workflow, references, {
        onSave: context => update('context', { revision: state.revision, workId: work.id, context }),
        onSaveOutcomeNotes: (historyIndex, notes) => update('outcome-notes', { revision: state.revision, workId: work.id, historyIndex, notes }),
        rerender: () => renderActive(true),
        loadGit: workId => request(`git?${new URLSearchParams({ workId })}`)
    });
    active.append(context);
}

function syncCreateAccent(animate = false) {
    const button = $('#create-submit');
    const workflow = state?.workflows.find(candidate => candidate.id === $('#workflow').value);
    const previousColor = getComputedStyle(button).backgroundColor;
    button.className = workflow ? `primary ${workflow.accent}` : 'primary';
    if (animate && getComputedStyle(button).backgroundColor !== previousColor) {
        button.style.setProperty('--wipe-from', previousColor);
        void button.offsetWidth; // Restart the wipe when switching again mid-animation.
        button.classList.add('wipe');
    }
}

function openNewWork() {
    if (!state || state.skillSetup) return;
    hideItemPreview();
    $('#create-error').hidden = true;
    syncCreateAccent();
    const dialog = $('#new-work-dialog');
    if (!dialog.open) {
        dialog.showModal();
    }
    $('#title').focus();
}

$('#new-work-button').onclick = openNewWork;
$('#new-work-close').onclick = () => { $('#new-work-dialog').close(); };
$('#new-work-dialog').addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.target.matches('select:open, select:open option')) {
        event.preventDefault();
        $('#new-work-dialog').close();
    }
});

$('#create-form').onsubmit = async event => {
    event.preventDefault();
    if (!state || state.skillSetup) return;
    $('#create-error').hidden = true;
    const created = await update('create', {
        revision: state.revision, workflow: $('#workflow').value,
        title: $('#title').value, context: $('#context').value
    });
    if (created) {
        $('#title').value = '';
        $('#context').value = '';
        $('#new-work-dialog').close();
    } else if (!$('#error').hidden) {
        $('#create-error').textContent = $('#error').textContent;
        $('#create-error').hidden = false;
    }
};

function editing() {
    return [...activeSection.querySelectorAll('textarea')].some(input =>
        (!input.closest('#chat-dialog') || state?.skillSetup) && input.value !== input.defaultValue);
}

function applySnapshot(next, { background = false } = {}) {
    if (state && next.revision < state.revision) return;
    if (!background) dashboardRefresh.invalidate();
    if (!state) {
        remembersSelection = Object.hasOwn(next, 'lastOpenWorkflow');
        selected = next.items.find(work => work.id === next.lastOpenWorkflow && !finished(work))?.id;
    }
    state = next;
    chat.updateTickets(next.items);
    const branch = $('#project-branch');
    const branchName = next.currentBranch ?? 'Detached HEAD';
    branch.hidden = !Object.hasOwn(next, 'currentBranch');
    if (!branch.hidden && branch.title !== branchName) {
        branch.title = branchName;
        $('#project-branch-name').textContent = branchName;
    }
    render();
}

function showRefreshStatus(message) {
    clearTimeout(refreshStatusTimer);
    refreshStatus.textContent = message;
    refreshStatusTimer = setTimeout(() => { refreshStatus.textContent = ''; }, 2500);
}

function finishRefreshSpin() {
    if (!refreshButton.hasAttribute('aria-busy')) {
        delete refreshButton.dataset.spinning;
    }
}

refreshIcon.addEventListener('animationiteration', finishRefreshSpin);
onMotionChange(() => {
    if (!motionAllowed()) finishRefreshSpin();
});
refreshButton.onclick = async () => {
    hideTip(refreshButton);
    let started = false;
    const result = await dashboardRefresh.refresh({
        onStart() {
            started = true;
            refreshButton.setAttribute('aria-busy', 'true');
            refreshButton.dataset.spinning = '';
            const [spin] = refreshIcon.getAnimations();
            if (spin) spin.currentTime = 0;
        }
    });
    if (started) {
        refreshButton.removeAttribute('aria-busy');
        if (!refreshIcon.getAnimations().length) finishRefreshSpin();
    }
    showRefreshStatus({
        refreshed: 'Dashboard refreshed.',
        pending: 'Refresh already in progress.',
        blocked: 'Finish your current action or edits before refreshing.',
        superseded: 'Dashboard changed during refresh. Try again.',
        failed: 'Could not refresh the dashboard.'
    }[result]);
};
$('#workflow').onchange = () => { syncCreateAccent(true); };
$('#create-submit').addEventListener('animationend', event => { event.currentTarget.classList.remove('wipe'); });
await dashboardRefresh.refresh();
setInterval(() => { if (!document.hidden) { void dashboardRefresh.refresh(); } }, 3000);

function activeSession() {
    const work = state?.items.find(item => item.id === selected);
    return work?.sessionId && hasStepDelivery(work.status) ? work.sessionId : null;
}

const activityRefresh = createDashboardRefresh({
    canRefresh: () => !document.hidden && Boolean(activeSession()),
    async load() {
        const sessionId = activeSession();
        return { sessionId, nextActivity: await request(`agent/activity?${new URLSearchParams({ sessionId })}`) };
    },
    apply({ sessionId, nextActivity }) {
        if (sessionId !== activeSession()) return;
        activity = nextActivity;
        activitySessionId = sessionId;
        paintSessionActivity($('#active'), activity);
    },
    onError() { /* State polling reports connection problems. */ }
});
void activityRefresh.refresh();
setInterval(activityRefresh.refresh, 1500);
