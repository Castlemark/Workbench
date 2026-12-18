import { graphRenderKey, observeWorkflowMotion, paintSessionActivity, renderGraph } from './graph.mjs';
import { catalogWorkflowFor, hasWorkflowSteps, isFreestyle, skillPrompt, transitionsFor } from './workflows.mjs';
import { hasStepDelivery, isStepDeliveryRejected, isStepDeliveryUncertain, restorableChat } from './step-state.mjs';
import { createChat } from './chat.mjs';
import { createAnchoredPreview, installDocumentPreviews } from './preview.mjs';
import { createDocumentLoader } from './document-content.mjs';
import { installDocumentNavigation } from './ticket.mjs';
import { copyHandoff, persistentDetails, referenceContext, renderContext, renderSummary } from './context.mjs';
import { readyWayfinderTickets, workflowDisplayName, workflowProgress } from './insights.mjs';
import { installProjectPicker } from './project-picker.mjs';
import { createDashboardRefresh } from './dashboard-refresh.mjs';
import { positionOverlay } from './overlay-position.mjs';
import { createRequest, loadDocument } from './renderer-request.mjs';
import { renderMarkdown } from './markdown.mjs';
import { animateBlockSize, measureBlockSize, motionAllowed, onMotionChange } from './motion.mjs';
import { attachTip, hideTip } from './tooltip.mjs';
import { createRoadmapReview, createWorkflowCompletion } from './workflow-completion.mjs';
import { installGitPanel } from './git-panel.mjs';

const $ = selector => document.querySelector(selector);
const token = $('meta[name="workbench-token"]').content;
const request = createRequest(token);
const gitPanel = installGitPanel(request, { onError: showError });
const loadLinkedDocument = createDocumentLoader(request);
installDocumentPreviews(loadLinkedDocument);
installDocumentNavigation(request, loadLinkedDocument);
let state;
let selected;
let roadmapRequestId = 0;
let selectedRoadmapItem;
let roadmap = { status: 'loading', restriction: null };
let renderedRoadmapPreview;
let dismissedFreestyle;
let remembersSelection = false;
let busy = false;
let activity;
let activitySessionId;
const closeErrors = new Map();
const deliveryRecovery = new Map();
const activeSection = $('#active');
const activeContent = $('#active-content');
activeSection.append($('#chat-template').content.cloneNode(true));
const chat = createChat({ token, request, restoreChat, onDismissFreestyle(workId) {
    dismissedFreestyle = workId;
    renderActive();
    reopenFreestyle.focus({ preventScroll: true });
} });
const reopenFreestyle = element('button', 'Open chat', 'quiet');
reopenFreestyle.onclick = () => {
    dismissedFreestyle = undefined;
    renderActive();
};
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
    load: ({ background }) => request('state', undefined, { background, stateVersion: background ? state?.refreshVersion : undefined }),
    canRefresh: () => !busy && !completionDialog.open && (!state || !editing()),
    apply: next => { if (!next.unchanged) applySnapshot(next, { background: true }); },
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
    const deliverLabel = finishAndDeliver.querySelector('span');
    const alreadyCompleted = work.currentStepId === null;
    const hasSummary = Boolean(work.workflow !== 'wayfinder' && !alreadyCompleted && work.project && work.sessionId);
    const hasBranch = Boolean(work.workflowBranch);
    let deliveryMethod;
    let confirmationSize;
    const roadmapReview = createRoadmapReview({
        dialog: completionDialog, enabled: work.workflow === 'wayfinder' && !alreadyCompleted,
        propose: () => request('wayfinder/roadmap/propose', operation(liveWork(work), step)),
        save: entries => request('wayfinder/roadmap/save', {
            ...operation(liveWork(work), step), entries, confirmed: true
        })
    });
    const completion = deliveryRecovery.get(work.id) ?? createWorkflowCompletion({
        isCompleted: () => liveWork(work)?.currentStepId === null,
        hasBranch,
        async finish() {
            const input = operation(liveWork(work), step);
            if (!hasSummary) {
                await update('choose', { ...input, nextStepId: null }, { throwOnFailure: true });
                return;
            }
            description.hidden = true;
            progress.hidden = false;
            badge.hidden = false;
            status.textContent = 'Connecting to the last agent session...';
            status.classList.add('chat-start-progress');
            animateBlockSize(completionDialog, confirmationSize);
            status.focus();
            const stream = chat.watchCompletion(work.sessionId, progress.querySelector('.chat-log'), text => { status.textContent = text; });
            try {
                await stream.ready;
                status.textContent = 'Writing the workflow summary...';
                await update('finish-workflow', input, { throwOnFailure: true });
            } finally {
                stream.close();
            }
        },
        deliver: method => requestWorkflowDelivery(work, method)
    });
    $('#complete-workflow-heading').textContent = work.title;
    const needsCommit = completion.phase !== 'delivery';
    const noMap = work.workflow === 'wayfinder' && !work.trackerFolder && !work.project;
    description.textContent = work.workflow === 'wayfinder' && !alreadyCompleted
        ? noMap
            ? 'Confirm the route is clear and no map or decision tickets are needed. Workbench will finish without a tracker or local handoff.'
            : 'Confirm the route is clear. Workbench will save a local handoff for a mapped route without implementing the destination.'
        : alreadyCompleted ? needsCommit
        ? 'The workflow is complete. Commit the completion records before delivering its branch.'
        : 'The workflow is complete and its records are committed. You can retry branch delivery.'
        : hasSummary
        ? 'Accept the review and save a summary alongside the tickets. Tool permissions will be allowed for this turn only.'
        : 'Accept the review and finish without a summary.';
    if (hasBranch && needsCommit) description.textContent += ' This commits any other changes in the shared dashboard file too.';
    const completionDescription = description.textContent;
    description.hidden = false;
    badge.hidden = true;
    progress.hidden = true;
    error.hidden = true;
    actions.hidden = false;
    cancel.textContent = 'Cancel';
    finishOnly.textContent = alreadyCompleted ? 'Commit only' : noMap ? 'Finish without a map' : 'Finish only';
    finishOnly.hidden = alreadyCompleted && !needsCommit;
    finishOnly.disabled = false;
    finishOnly.className = 'primary';
    finishOnly.dataset.tip = hasBranch
        ? 'Commit the completion records and stay on the workflow branch without delivering it.'
        : 'Record the workflow as complete. There is no workflow branch to deliver.';
    finishAndDeliver.hidden = true;
    finishAndDeliver.disabled = true;
    deliverLabel.textContent = 'Finish and deliver';
    completionDialog.className = `chat-frame completion-dialog ${state.workflows.find(flow => flow.id === work.workflow)?.accent ?? ''}`;
    cancel.onclick = close.onclick = () => {
        if (completionDialog.getAttribute('closedby') !== 'none') completionDialog.close();
    };
    completionDialog.oncancel = event => {
        if (completionDialog.getAttribute('closedby') === 'none') event.preventDefault();
    };
    const submitCompletion = async event => {
        event.preventDefault();
        if (actions.hidden) return;
        const selected = event.submitter === finishAndDeliver ? deliveryMethod : undefined;
        if (event.submitter === finishAndDeliver && !selected) return;
        hideTip();
        confirmationSize = hasSummary ? measureBlockSize(completionDialog) : undefined;
        completionDialog.setAttribute('closedby', 'none');
        actions.hidden = true;
        error.hidden = true;
        try {
            badge.textContent = 'Working';
            badge.dataset.state = 'busy';
            let prepared = roadmapReview.prepare(selected, () => { badge.hidden = false; });
            // Skipping roadmap review must not delay the completion dialog's immediate feedback.
            if (prepared instanceof Promise) prepared = await prepared;
            if (!prepared.ready) {
                badge.hidden = true;
                actions.hidden = false;
                return;
            }
            const { method } = prepared;
            const outcome = await completion.run(method, phase => {
                status.textContent = phase === 'commit' ? 'Committing completion records...'
                    : phase === 'merge' ? 'Merging the workflow branch...' : `Publishing ${work.workflowBranch} to origin...`;
                if (!hasSummary) description.textContent = status.textContent;
            });
            if (outcome.status === 'failed') {
                const completed = liveWork(work)?.currentStepId === null;
                const recordsCommitted = outcome.phase === 'delivery';
                const retryPR = recordsCommitted && method === 'pr';
                const recoverableAcceptance = outcome.error.acceptance === 'saved' || outcome.error.code === 'NETWORK_ERROR';
                const canResume = hasBranch && (outcome.phase !== 'finish' || recoverableAcceptance);
                if (canResume) {
                    // A later snapshot may confirm acceptance. Reopen with a fresh coordinator for that state.
                    deliveryRecovery.set(work.id, completed ? completion : null);
                    if (completed) renderActive(true);
                }
                badge.textContent = 'Failed';
                badge.dataset.state = 'stopped';
                badge.hidden = false;
                status.classList.remove('chat-start-progress');
                status.textContent = completed ? 'Workflow completed.' : 'Workflow completion did not finish.';
                error.textContent = outcome.error.message;
                if (completed && canResume) {
                    error.textContent = recordsCommitted
                        ? `Completion records are committed, but delivery did not finish. ${outcome.error.message} ${retryPR ? 'Retry delivery or open the pull request manually.' : 'Resume delivery from the dashboard or deliver the branch manually.'}`
                        : `${outcome.error.message} Once the problem is resolved, use Resume branch delivery if available, or commit and deliver the branch manually.`;
                }
                if (!hasSummary) description.textContent = status.textContent;
                error.hidden = false;
                cancel.textContent = 'Close';
                finishOnly.hidden = true;
                finishAndDeliver.hidden = !retryPR;
                if (retryPR) {
                    deliverLabel.textContent = 'Retry delivery';
                    finishAndDeliver.dataset.tip = `Retry publishing ${work.workflowBranch} to origin and opening the GitHub pull request form.`;
                }
                actions.hidden = false;
                cancel.focus();
                return;
            }
            if (deliveryRecovery.delete(work.id)) renderActive(true);
            if (outcome.status === 'delivered') {
                renderWorkflowDeliveryResult(hasSummary ? status : description, work, outcome.result);
                if (method === 'merge') void request('state').then(next => applySnapshot(next)).catch(showError);
            } else {
                status.textContent = hasSummary ? 'Workflow summary saved.' : 'Workflow completed.';
                if (outcome.recordsCommitted) status.append(' Completion records committed. No delivery was run.');
            }
            if (hasSummary || method === 'pr') {
                badge.textContent = 'Saved';
                badge.dataset.state = 'idle';
                status.classList.remove('chat-start-progress');
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
            completionDialog.close();
        } catch (failure) {
            error.textContent = failure.message;
            error.hidden = false;
            badge.hidden = true;
            if (roadmapReview.phase !== 'review') description.textContent = completionDescription;
            actions.hidden = false;
            cancel.focus();
        } finally {
            completionDialog.setAttribute('closedby', 'any');
        }
    };
    form.onsubmit = submitCompletion;
    completionDialog.showModal();
    if (!hasBranch) return;
    try {
        const { mode } = await request('settings/workflow-delivery');
        if (!completionDialog.open || form.onsubmit !== submitCompletion || actions.hidden || !error.hidden) return;
        if (mode === 'merge' || mode === 'pr') {
            deliveryMethod = mode;
            if (mode === 'pr') {
                deliverLabel.textContent = alreadyCompleted ? 'Push and open PR' : 'Finish, push, and open PR';
                description.textContent = `${completionDescription} This action pushes ${work.workflowBranch} to origin and opens GitHub's pull request form.${finishOnly.hidden ? '' : ` ${finishOnly.textContent} does not push.`}`;
            } else if (alreadyCompleted) {
                deliverLabel.textContent = needsCommit ? 'Commit and merge' : 'Merge locally';
            }
            finishAndDeliver.dataset.tip = mode === 'merge'
                ? `${needsCommit ? 'Commit the completion records, then fast-forward' : 'Fast-forward'} ${work.targetBranch} locally. Nothing is pushed.`
                : `${needsCommit ? 'Commit the completion records, push' : 'Push'} ${work.workflowBranch} to origin, then open the GitHub pull request form.`;
            finishOnly.className = 'quiet';
            finishAndDeliver.hidden = finishAndDeliver.disabled = false;
            if (document.activeElement === cancel) finishAndDeliver.focus();
        }
    } catch (failure) {
        if (completionDialog.open && form.onsubmit === submitCompletion && !actions.hidden && error.hidden) {
            error.textContent = `Could not load workflow delivery settings. ${failure.message}`;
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
    const abandoning = work.workflow === 'wayfinder';
    $('#close-heading').textContent = abandoning ? `Abandon "${work.title}"?` : `Close "${work.title}"?`;
    $('#close-description').textContent = explanation;
    const closeButton = dialog.querySelector('[value="close"]');
    closeButton.textContent = abandoning ? 'Abandon workflow' : 'Close workflow';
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
    const abandoning = work.workflow === 'wayfinder';
    const toggle = element('button', work.closed ? (abandoning ? 'Abandoned' : 'Closed') : (abandoning ? 'Abandon' : 'Close'), 'close-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', String(Boolean(work.closed)));
    toggle.disabled = Boolean(work.closed);
    toggle.setAttribute('aria-label', abandoning ? `Abandon ${work.title}` : `Close ${work.title}`);
    const explanation = work.workflow === 'wayfinder'
        ? 'Abandon this unfinished Wayfinder effort. The map will be marked won\'t do; all decision tickets and answers are preserved.'
        : work.project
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

function experimentalBadge() {
    const badge = element('span', undefined, 'workflow-badge experimental-badge');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('aria-hidden', 'true');
    const outline = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    outline.setAttribute('d', 'M8 1.5 15 14H1L8 1.5ZM8 5.5v4M8 11.5v.1');
    icon.append(outline);
    badge.append(icon, 'Experimental');
    return badge;
}

function showError(error) {
    $('#error').hidden = false;
    $('#error-message').textContent = error.message;
}

$('#error-close').addEventListener('click', () => {
    const restoreFocus = document.activeElement === $('#error-close');
    $('#error').hidden = true;
    if (restoreFocus) $('#refresh').focus({ preventScroll: true });
});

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
            $('#new-work-dialog').close();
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
        tracker: ['shape', 'design', 'spec', 'tickets'].includes(step.id)
            || (workflow.id === 'wayfinder' && step.id === 'chart') || work.project
            ? () => {
                const latest = liveWork(work);
                const claimed = new Set(state.items.filter(item => item.id !== work.id && !item.unlinkedTracker)
                    .map(item => item.project?.folder).filter(Boolean));
                return {
                    saved: latest?.trackerFolder,
                    suggested: latest?.project?.folder,
                    allowUnlinkedSelection: !['shape', 'design'].includes(step.id),
                    claimed,
                    folders: state.projectWorkflows.map(project => project.folder).filter(folder => folder && !claimed.has(folder))
                };
            } : undefined,
        complete: ({ notes, evidence, trackerFolder, requireDeliveryAcknowledgment, humanInput }) => update('complete', {
            ...operation(work, step), confirmed: true, notes, evidence, trackerFolder, requireDeliveryAcknowledgment, humanInput
        }, { throwOnFailure: true }),
        retry: () => update('retry', { ...operation(work, step), confirmed: true })
    };
}

function liveWork(work) {
    return state.items.find(item => item.id === work.id);
}

function recoveryFor(work) {
    return {
        inspect: () => request('wayfinder/recovery', { revision: state.revision, workId: work.id }),
        clear: fingerprint => update('wayfinder/recovery/clear',
            { revision: state.revision, workId: work.id, confirmed: true, fingerprint }, { throwOnFailure: true }),
        recoverClaim: owner => update('wayfinder/recovery/claim',
            { revision: state.revision, workId: work.id, confirmed: true, owner }, { throwOnFailure: true })
    };
}

function checkStartSession(select, missing, { refresh = false } = {}) {
    return async isCurrent => {
        const next = await request('state');
        if (!isCurrent()) return;
        if (refresh) applySnapshot(next);
        const match = select(refresh ? state : next);
        if (!match) throw new Error(missing);
        return match;
    };
}

function openStepChat(work, step, workflow, beforeStart) {
    void chat.openStart({
        work, step, workflow, prompt: skillPrompt(work, step, state.artifact),
        needsBranch: Object.hasOwn(state, 'currentBranch') && !work.workflowBranch,
        finish: finishFor(work, step, workflow),
        recovery: recoveryFor(work),
        start: async choice => {
            const current = liveWork(work);
            if (beforeStart && !(current?.currentStepId === step.id && current.status === 'ready') && !await beforeStart()) {
                throw Object.assign(new Error($('#error-message').textContent || 'Could not select the workflow step. Try again.'), { notSent: true });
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
        checkSession: checkStartSession(snapshot => {
            const latest = snapshot.items.find(item => item.id === work.id);
            if (latest?.currentStepId === step.id && latest.sessionId && hasStepDelivery(latest.status)) {
                return { sessionId: latest.sessionId, finish: finishFor(latest, step, workflow) };
            }
        }, 'There is no session to check yet. Refresh and check the workflow before trying again.', { refresh: true })
    });
}

function requestWorkflowDelivery(work, action) {
    return request('workflow-delivery', { revision: state.revision, workId: work.id, action, confirmed: true });
}

function renderWorkflowDeliveryResult(status, work, result) {
    if (result.url) {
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

function openLiveChat(work, step, workflow, readOnly = false) {
    const restore = readOnly && restorableChat(work);
    if (restore) step = workflow.steps.find(candidate => candidate.id === restore.stepId);
    void chat.openLive({ work, step, workflow, readOnly, recovery: recoveryFor(work),
        finish: hasStepDelivery(work.status) ? finishFor(work, step, workflow) : undefined });
}

async function restoreChat(workId, restoreId) {
    await update('restore-chat', { revision: state.revision, workId, restoreId }, { throwOnFailure: true });
    const work = state.items.find(item => item.id === workId);
    const workflow = state.workflows.find(candidate => candidate.id === work.workflow);
    const step = workflow.steps.find(candidate => candidate.id === work.currentStepId);
    return { work, workflow, step, finish: finishFor(work, step, workflow) };
}

const itemPreview = element('div', undefined, 'item-preview');
itemPreview.id = 'item-preview';
itemPreview.setAttribute('role', 'dialog');
itemPreview.setAttribute('aria-label', 'Work item summary preview');
itemPreview.hidden = true;
document.body.append(itemPreview);
const queuePreview = createAnchoredPreview(itemPreview, {
    closeDelay: 200,
    onHide: () => itemPreview.replaceChildren()
});
const { hide: hideItemPreview, timers: itemPreviewTimers } = queuePreview;

function showItemPreview(row) {
    const work = state.items.find(item => item.id === row.dataset.workId);
    const workflow = work && state.workflows.find(flow => flow.id === work.workflow);
    if (!workflow || isFreestyle(work) || work.id === selected || !row.isConnected) {
        hideItemPreview();
        return;
    }
    itemPreview.className = `item-preview preview-panel speech-bubble surface-reveal surface-fade ${workflow.accent}`;
    const body = element('div', undefined, 'item-preview-body surface-scroll-body');
    body.append(
        element('p', `${workflowDisplayName(workflow).toUpperCase()} / ${work.closed ? 'CLOSED' : work.currentStepId === null ? 'COMPLETED' : 'IN PROGRESS'}`, 'eyebrow'),
        element('h3', work.title),
        renderSummary(work, workflow, (prompt, button) => { void copyHandoff(prompt, button); }));
    itemPreview.replaceChildren(body);
    itemPreview.hidden = false;
    positionOverlay(itemPreview, row, { sides: ['right', 'below', 'above'], offset: 15 });
}

for (const list of document.querySelectorAll('.item-list')) {
    list.addEventListener('pointerover', event => {
        const row = event.target instanceof Element ? event.target.closest('.item[data-work-id]') : null;
        if (event.pointerType === 'touch') return;
        if (!row || row === queuePreview.anchor) {
            itemPreviewTimers.cancelClose();
            return;
        }
        if (row.dataset.selected === 'true') {
            hideItemPreview();
            return;
        }
        hideItemPreview();
        queuePreview.setAnchor(row);
        itemPreviewTimers.open(() => showItemPreview(row));
    });
}
addEventListener('scroll', event => !itemPreview.hidden && !itemPreview.contains(event.target) && hideItemPreview(), true);

const workflowPreview = element('div', undefined, 'workflow-preview');
workflowPreview.id = 'workflow-preview';
workflowPreview.setAttribute('role', 'region');
workflowPreview.hidden = true;
$('#workflow-menu').append(workflowPreview);
const catalogPreview = createAnchoredPreview(workflowPreview, {
    closeDelay: 200,
    onHide: anchor => {
        anchor?.removeAttribute('aria-describedby');
        workflowPreview.replaceChildren();
    }
});

function showWorkflowPreview(card, workflow) {
    if (!card.isConnected || !$('#workflow-menu').matches(':popover-open') || !hasWorkflowSteps(workflow)) {
        catalogPreview.hide();
        return;
    }
    workflowPreview.className = `workflow-preview preview-panel speech-bubble surface-reveal surface-fade ${workflow.accent}`;
    workflowPreview.setAttribute('aria-label', `${workflowDisplayName(workflow)} workflow preview`);
    const heading = element('p', `${workflowDisplayName(workflow)} / WORKFLOW PREVIEW`, 'eyebrow');
    const graph = renderGraph(workflow, null, { center: false });
    workflowPreview.style.setProperty('--preview-graph-width', graph.firstElementChild.style.width);
    workflowPreview.replaceChildren(heading, graph);
    card.setAttribute('aria-describedby', workflowPreview.id);
    workflowPreview.hidden = false;
    positionOverlay(workflowPreview, card, { sides: ['right', 'below', 'above'], offset: 15 });
}

function scheduleWorkflowPreview(card, workflow) {
    if (!hasWorkflowSteps(workflow)) {
        catalogPreview.hide();
        return;
    }
    if (catalogPreview.anchor === card) {
        catalogPreview.timers.cancelClose();
        return;
    }
    catalogPreview.hide();
    catalogPreview.setAnchor(card);
    catalogPreview.timers.open(() => showWorkflowPreview(card, workflow));
}

$('#workflow-menu').addEventListener('toggle', event => {
    if (event.newState === 'closed') catalogPreview.hide();
});
addEventListener('scroll', event => {
    if (!workflowPreview.hidden && !workflowPreview.contains(event.target)) catalogPreview.hide();
}, true);

function renderCatalog() {
    const cards = $('#workflows');
    const menu = $('#workflow-menu');
    $('#workflow-picker').hidden = false;
    $('#workflow-button').disabled = Boolean(state.skillSetup);
    if (state.skillSetup && menu.matches(':popover-open')) menu.hidePopover();
    $('#new-work-button').disabled = Boolean(state.skillSetup);
    for (const card of cards.children) card.disabled = Boolean(state.skillSetup);
    const key = JSON.stringify(state.workflows);
    if (catalogKey === key) return;
    catalogKey = key;
    catalogPreview.hide();
    cards.replaceChildren();
    const select = $('#workflow');
    const previous = select.value;
    select.replaceChildren();
    for (const [index, workflow] of state.workflows.entries()) {
        const option = element('option', workflowDisplayName(workflow));
        option.value = workflow.id;
        select.append(option);
        const card = element('button', undefined, `workflow-card ${workflow.accent}`);
        card.type = 'button';
        card.disabled = Boolean(state.skillSetup);
        const title = element('div', undefined, 'workflow-card-title');
        title.append(element('h3', workflow.title));
        if (workflow.experimental) title.append(experimentalBadge());
        card.append(element('span', hasWorkflowSteps(workflow)
            ? `0${index + 1} / ${workflow.steps.length} SKILL NODES` : `0${index + 1} / CHAT`, 'number'), title);
        card.append(element('p', workflow.description),
            element('span', 'Start a work item \u2192', 'choose'));
        card.onclick = () => {
            catalogPreview.hide();
            select.value = workflow.id;
            menu.hidePopover();
            openNewWork();
        };
        card.addEventListener('pointerenter', event => {
            if (event.pointerType !== 'touch') scheduleWorkflowPreview(card, workflow);
        });
        card.addEventListener('focus', () => scheduleWorkflowPreview(card, workflow));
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
                const experimental = experimentalBadge();
                heading.append(button, experimental, element('span', undefined, 'workflow-badge progress-badge'));
                row.append(heading);
            }
            const button = row.querySelector('.item-select');
            button.onclick = () => {
                dismissedFreestyle = undefined;
                selected = work.id;
                render();
                rememberSelection(work);
            };
            if (button.textContent !== work.title) button.textContent = work.title;
            button.setAttribute('aria-pressed', String(work.id === selected));
            row.className = `item ${workflow.accent}${completed ? ' completed' : ''}`;
            row.dataset.selected = String(work.id === selected);
            row.querySelector('.experimental-badge').hidden = !workflow.experimental;
            const badge = row.querySelector('.progress-badge');
            badge.className = `workflow-badge progress-badge ${workflow.accent}`;
            if (isFreestyle(work)) {
                badge.textContent = workflow.title;
                badge.title = workflow.title;
            } else {
                const { percent } = workflowProgress(work, workflow);
                if (badge.textContent !== `${percent}%`) badge.textContent = `${percent}%`;
                badge.title = `${workflowDisplayName(workflow)}: ${percent}% workflow progress${work.closed ? ' (closed)' : ''}`;
            }
            button.setAttribute('aria-label', `${work.title}, ${badge.title}`);
            if (row !== next) items.insertBefore(row, next);
            next = row.nextElementSibling;
        }
        for (const row of existing.values()) {
            if (row === queuePreview.anchor) hideItemPreview();
            row.remove();
        }
    }
    renderActive();
}

function showProjectSetup() {
    const { skill, sessionId } = state.skillSetup;
    if (chat.keepsSetupOpen(sessionId)) return;
    if (chat.isOpen()) chat.close();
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
                const finishedExit = await chat.leaveSetup();
                applySnapshot(next);
                if (finishedExit) {
                    activeContent.classList.add('surface-reveal');
                    $('#new-work-button').focus({ preventScroll: true });
                }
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
            checkSession: checkStartSession(({ skillSetup }) => skillSetup?.sessionId
                ? { sessionId: skillSetup.sessionId, finish } : undefined,
            'No setup session was found. Reload Workbench to retry.')
    });
}

function renderActive(force = false) {
    const active = activeContent;
    const work = state.items.find(item => item.id === selected);
    const workflow = state.workflows.find(flow => flow.id === work?.workflow);
    if (state.skillSetup || isFreestyle(work)) {
        if (!state.skillSetup && dismissedFreestyle === work.id) {
            if (!active.contains(reopenFreestyle)) active.replaceChildren(reopenFreestyle);
            return;
        }
        if (state.skillSetup ? chat.keepsSetupOpen(state.skillSetup.sessionId) : chat.keepsInlineOpen(work.id)) return;
        activeView?.stopGraphMotion?.();
        activeView = undefined;
        if (chat.isOpen()) chat.close();
        active.replaceChildren();
        active.className = '';
        if (state.skillSetup) showProjectSetup();
        else void chat.openFreestyle({ work, workflow });
        return;
    }
    const references = work ? referenceContext(state) : undefined;
    const referenceKey = references && { ...references, documents: [...references.documents] };
    const key = JSON.stringify([work, workflow, referenceKey, state.currentBranch]);
    if (!force && key === activeView?.key) return;
    const sameWork = work && activeView?.workId === work.id;
    const oldGraph = sameWork && activeView.graph?.parentNode === active ? activeView.graph : null;
    const graphKey = work && graphRenderKey(workflow, work);
    const reuseGraph = oldGraph && activeView.graphKey === graphKey;
    const scroll = oldGraph ? [oldGraph.scrollLeft, oldGraph.scrollTop] : null;
    const focused = oldGraph?.contains?.(document.activeElement) ? document.activeElement : null;
    const stopGraphMotion = reuseGraph ? activeView.stopGraphMotion : undefined;
    if (!reuseGraph) activeView?.stopGraphMotion?.();
    const oldContext = sameWork && activeView.context?.parentNode === active ? activeView.context : null;
    const contextKey = work && JSON.stringify([work.history, work.inferredHistory, work.project, work.context, workflow, referenceKey]);
    const reuseContext = oldContext && !force && activeView.contextKey === contextKey;
    activeView = { key, graphKey, contextKey, workId: work?.id, stopGraphMotion };
    chat.closeInline();
    active.className = '';
    if (!work) {
        const empty = element('div', undefined, 'empty');
        empty.append(element('p', 'LESS GUESSWORK. MORE MOMENTUM.', 'eyebrow'),
            element('h2', 'Make room for focused work.'),
            element('p', 'Choose a path above, describe the work, and move through each skill with a clear next step.'));
        active.replaceChildren(empty);
        return;
    }
    const beforeGraph = document.createDocumentFragment();
    const afterGraph = document.createDocumentFragment();
    active.classList.add(workflow.accent);
    const workflowHeading = element('p', `${workflow.title.toUpperCase()} / ${work.closed ? 'CLOSED' : work.currentStepId === null ? 'COMPLETED' : 'IN PROGRESS'}`, 'eyebrow workflow-heading');
    if (workflow.experimental) workflowHeading.append(' ', experimentalBadge());
    beforeGraph.append(workflowHeading);
    const heading = element('div', undefined, 'active-heading');
    heading.append(element('h2', work.title, 'active-title'), closeControl(work));
    beforeGraph.append(heading, renderSummary(work, workflow, (prompt, button) => { void copyHandoff(prompt, button); }));
    if (!work.closed && work.workflow === 'wayfinder' && work.project?.wayfinderMapIssues?.length) {
        beforeGraph.append(element('p', `Wayfinder map needs attention: ${work.project.wayfinderMapIssues.join(' ')}`, 'hint'));
    }
    if (work.workflowBranch && work.currentStepId !== null) {
        beforeGraph.append(element('p', state.currentBranch === work.workflowBranch ? `Workflow branch: ${work.workflowBranch}`
            : `Tickets may be out of date. Check out ${work.workflowBranch} before sending a workflow skill.`, 'hint'));
    }
    if (!work.closed && work.currentStepId === null && work.completionSummary) beforeGraph.append(renderCompletionSummary(work));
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
    afterGraph.append(element('p', 'Thicker green arrows mark confirmed transitions. Dotted grey arrows lead to or from steps that were not chosen. Scroll the chart to see every branch and loop.', 'hint'));
    if (work.inferredHistory?.length) {
        afterGraph.append(element('p', '“From artifacts” marks progress inferred from the tracker, not confirmed skill runs. New steps use the same invocation and confirmation controls.', 'hint'));
    }
    const openChat = (label, className = 'quiet') => {
        const node = element('button', label, `${className} open-chat`);
        node.type = 'button';
        node.onclick = () => openLiveChat(work, current, workflow, className === 'quiet');
        return node;
    };
    if (work.closed) {
        afterGraph.append(element('h3', 'Workflow closed.'), element('p', work.project
            ? 'The spec/map and tickets are marked won\'t do. This is not a successful completion or accepted review.'
            : 'This dashboard item is closed. No linked tracker files exist.', 'hint'));
    } else if (!current) {
        afterGraph.append(element('h3', 'Workflow complete.'), element('p', work.inferredHistory?.at(-1)?.nextStepId === null
            ? 'The spec/map and all tickets are marked done. Start another work item when you are ready.'
            : 'Chosen path confirmed and review accepted. Start another work item when you are ready.', 'hint'));
        if (work.sessionId) {
            afterGraph.append(openChat('View last chat'));
        }
        if (deliveryRecovery.has(work.id)) {
            const retry = element('button', 'Resume branch delivery', 'quiet');
            retry.type = 'button';
            retry.onclick = () => { void confirmWorkflowCompletion(work); };
            afterGraph.append(retry);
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
            detail.append(element('p', `${work.pendingOutcome?.inferred ? 'Step completion inferred from tracker artifacts.' : 'Step complete.'} Choose an available path in the chart to continue.`, 'hint'));
            if (work.workflow === 'wayfinder' && !readyWayfinderTickets(work.project?.tickets).length) {
                detail.append(element('p', 'Decision paths are unavailable: no decisions are ready and unblocked.', 'hint'));
            }
            if (work.sessionId) {
                detail.append(openChat('View last chat'));
            }
        } else {
            detail.append(element('p', isStepDeliveryUncertain(work.status)
                ? 'Delivery may be in progress or interrupted. Check the chat, then complete the step or allow a retry there.'
                : 'The agent session for this step is open. Work with the agent in the chat, then complete the step there.', 'hint'));
            if (work.sessionId) {
                detail.append(openChat('Open chat', 'primary'));
            }
            if (!work.sessionId || (work.status === 'sending' && work.deliverySessionId)) {
                const retry = element('button', 'Allow retry...', 'quiet');
                retry.type = 'button';
                retry.onclick = () => {
                    const prompt = work.sessionId
                        ? 'Only allow a retry if you checked the conversation or confirmed it never opened, and it is safe to invoke the skill again. Allow retry?'
                        : 'No agent session was recorded for this request. Only continue if it is safe to invoke this skill again. Allow retry?';
                    if (window.confirm(prompt)) {
                        void update('retry', { ...operation(work, current), confirmed: true });
                    }
                };
                detail.append(retry);
            }
        }
        if (work.error) detail.append(element('p', work.error));
        afterGraph.append(detail);
    }
    const context = reuseContext ? oldContext : renderContext(work, workflow, references, {
        onSave: context => update('context', { revision: state.revision, workId: work.id, context }),
        onSaveOutcomeNotes: (historyIndex, notes) => update('outcome-notes', { revision: state.revision, workId: work.id, historyIndex, notes }),
        rerender: () => renderActive(true),
        loadGit: workId => request(`git?${new URLSearchParams({ workId })}`)
    });
    for (const child of [...active.children]) {
        if (!(reuseGraph && child === flow) && !(reuseContext && child === context)) child.remove();
    }
    if (!reuseGraph) active.prepend(flow);
    flow.before(beforeGraph);
    flow.after(afterGraph);
    if (!reuseContext) active.append(context);
    Object.assign(activeView, { graph: flow, context });
    if (!reuseGraph) {
        activeView.stopGraphMotion = observeWorkflowMotion(flow);
        if (scroll) flow.scrollTo(...scroll);
        if (focused) {
            const stepId = focused.dataset.stepId;
            const nextFocus = stepId ? flow.querySelector(`[data-step-id="${CSS.escape(stepId)}"]:enabled`) ?? flow : flow;
            nextFocus.focus({ preventScroll: true });
        }
    }
}

function selectedWorkflow() {
    return state && catalogWorkflowFor($('#workflow').value, state.workflows);
}

function syncCreateForm() {
    const button = $('#create-submit');
    const workflow = selectedWorkflow();
    $('#context').hidden = $('label[for="context"]').hidden = !hasWorkflowSteps(workflow);
    button.className = workflow ? `primary ${workflow.accent}` : 'primary';
    const freestyleBlocked = Boolean(selectedRoadmapItem && !hasWorkflowSteps(workflow));
    button.disabled = freestyleBlocked || Boolean(selectedRoadmapItem && (roadmap.status !== 'ready' || roadmap.restriction));
    button.textContent = selectedRoadmapItem ? 'Create and remove from roadmap →' : 'Create work item →';
    $('#roadmap-clear').hidden = !selectedRoadmapItem;
    $('#roadmap-concurrency-warning').hidden = !selectedRoadmapItem;
    $('#roadmap-freestyle-warning').hidden = !freestyleBlocked;
    for (const option of $('#roadmap-items').querySelectorAll('.roadmap-item')) {
        option.setAttribute('aria-pressed', String(option.dataset.roadmapId === roadmap.pressed));
    }
    if (renderedRoadmapPreview !== roadmap.preview) {
        renderedRoadmapPreview = roadmap.preview;
        const title = $('#roadmap-preview-title');
        const preview = $('#roadmap-preview');
        title.hidden = preview.hidden = !roadmap.preview;
        $('#roadmap-preview-empty').hidden = Boolean(roadmap.preview);
        if (roadmap.preview) {
            title.textContent = roadmap.preview.title;
            preview.innerHTML = renderMarkdown(roadmap.preview.context, roadmap.preview.source);
        } else {
            preview.replaceChildren();
        }
    }
}

function renderRoadmapItems(items) {
    const list = $('#roadmap-items');
    list.replaceChildren();
    items.forEach((item, index) => {
        const row = element('li');
        const button = element('button', undefined, 'roadmap-item');
        button.type = 'button';
        button.setAttribute('aria-pressed', 'false');
        button.dataset.roadmapId = item.id;
        button.setAttribute('aria-label', `Roadmap item ${index + 1}: ${item.title}`);
        button.append(element('span', String(index + 1), 'roadmap-item-number'));
        button.append(element('span', item.title, 'roadmap-item-title'));
        button.onclick = () => {
            roadmap.pressed = item.id;
            roadmap.preview = item;
            if (roadmap.status === 'ready' && !roadmap.restriction && selectedRoadmapItem?.id !== item.id) {
                selectedRoadmapItem = item;
                $('#create-error').hidden = true;
                $('#title').value = item.title;
                $('#context').value = item.context;
            }
            syncCreateForm();
        };
        row.append(button);
        list.append(row);
    });
}

function clearRoadmapSelection() {
    selectedRoadmapItem = undefined;
    roadmap.pressed = undefined;
    $('#create-error').hidden = true;
    syncCreateForm();
}

async function loadRoadmapItems() {
    const requestId = ++roadmapRequestId;
    roadmap = { status: 'loading', restriction: null };
    syncCreateForm();
    const status = $('#roadmap-status');
    status.hidden = false;
    status.textContent = 'Loading roadmap\u2026';
    $('#roadmap-items').replaceChildren();
    $('#roadmap-refresh').hidden = true;
    let response;
    try {
        response = await request('roadmap');
    } catch {
        response = null;
    }
    // Closing is checked here; reopening already starts a new request synchronously.
    if (requestId !== roadmapRequestId || !$('#new-work-dialog').open) return;
    const items = response ? response.items : [];
    roadmap = response ? { status: 'ready', restriction: response.restriction } : { status: 'unavailable', restriction: null };
    renderRoadmapItems(items);
    syncCreateForm();
    $('.roadmap-preview-panel').hidden = !items.length;
    $('#roadmap-refresh').hidden = false;
    status.hidden = Boolean(response && !roadmap.restriction && items.length);
    status.textContent = !response ? 'Roadmap unavailable. Manual creation is still available.'
        : roadmap.restriction || (items.length ? '' : 'No roadmap items found. Manual creation is still available.');
}

function openNewWork() {
    if (!state || state.skillSetup) return;
    hideItemPreview();
    $('#create-error').hidden = true;
    const dialog = $('#new-work-dialog');
    if (!dialog.open) {
        selectedRoadmapItem = undefined;
        $('#roadmap-browser').open = false;
        syncCreateForm();
        dialog.showModal();
    }
    void loadRoadmapItems();
    $('#title').focus();
}

$('#new-work-button').onclick = openNewWork;
$('#new-work-close').onclick = () => { $('#new-work-dialog').close(); };
$('#new-work-dialog').addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.target.matches('select:open, select:open option')) {
        event.preventDefault();
        $('#new-work-dialog').close();
    }
});

$('#roadmap-refresh').onclick = () => void loadRoadmapItems();
$('#roadmap-clear').onclick = clearRoadmapSelection;

$('#create-form').onsubmit = async event => {
    event.preventDefault();
    if (!state || state.skillSetup) return;
    $('#create-error').hidden = true;
    if (selectedRoadmapItem && (roadmap.status !== 'ready' || roadmap.restriction)) {
        $('#create-error').textContent = roadmap.restriction || 'Refresh the roadmap before creating work.';
        $('#create-error').hidden = false;
        return;
    }
    const workflow = selectedWorkflow();
    if (selectedRoadmapItem && !hasWorkflowSteps(workflow)) {
        $('#create-error').textContent = 'Roadmap items require a guided workflow. Switch back to a guided workflow or clear the roadmap selection.';
        $('#create-error').hidden = false;
        return;
    }
    try {
        await update('create', {
            revision: state.revision, workflow: $('#workflow').value, title: $('#title').value,
            ...(hasWorkflowSteps(workflow) && { context: $('#context').value }),
            ...(selectedRoadmapItem && { roadmapItemId: selectedRoadmapItem.id })
        }, { throwOnFailure: true });
        $('#title').value = '';
        $('#context').value = '';
        clearRoadmapSelection();
    } catch (error) {
        $('#create-error').textContent = !$('#error').hidden ? $('#error-message').textContent : error.message;
        $('#create-error').hidden = false;
        if (selectedRoadmapItem && error.code === 'STALE_ROADMAP') {
            $('#roadmap-browser').open = true;
            $('#roadmap-status').textContent = 'This roadmap selection is stale. Refresh the roadmap and reselect the item.';
            $('#roadmap-status').hidden = false;
            $('#roadmap-refresh').hidden = false;
        }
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
        gitPanel.restoreVisibility(next.gitPanelOpen, Object.hasOwn(next, 'gitPanelOpen'));
        gitPanel.restoreHistoryDisplay(next.gitHistoryDisplaySupported === true);
    }
    state = next;
    chat.updateTickets(next.items);
    const branch = $('#project-branch');
    const branchName = Object.hasOwn(next, 'currentBranch')
        ? next.currentBranch ?? 'Detached HEAD or Git unavailable' : 'Repository';
    branch.hidden = false;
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
$('#workflow').onchange = syncCreateForm;
await dashboardRefresh.refresh();
setInterval(() => {
    if (!document.hidden) {
        void dashboardRefresh.refresh({ background: true });
        gitPanel.refreshBackground();
    }
}, 3000);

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
