import { paintSessionActivity, renderGraph } from './graph.mjs';
import { skillPrompt, transitionsFor } from './workflows.mjs';
import { createChat } from './chat.mjs';
import { installDocumentPreviews } from './preview.mjs';
import { installDocumentNavigation } from './ticket.mjs';
import { copyHandoff, referenceContext, renderContext, renderSummary } from './context.mjs';
import { workflowProgress } from './insights.mjs';
import { installProjectPicker } from './project-picker.mjs';

const $ = selector => document.querySelector(selector);
const token = $('meta[name="workbench-token"]').content;
installDocumentPreviews(token);
installDocumentNavigation(token);
let state;
let selected;
let busy = false;
let activity;
const closeErrors = new Map();
const chat = createChat({ token, request });
void installProjectPicker(request);

function finished(work) {
    return work.closed || work.currentStepId === null;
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

async function request(route, input) {
    const response = await fetch(`/api/${route}`, {
        method: input === undefined ? 'GET' : 'POST',
        headers: { 'X-Workbench-Token': token, ...(input === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(input === undefined ? {} : { body: JSON.stringify(input) })
    }).catch(cause => {
        throw Object.assign(new Error(cause.message, { cause }), { code: 'NETWORK_ERROR' });
    });
    const result = await response.json();
    if (!response.ok) {
        throw Object.assign(new Error(result.error || `Request failed (${response.status}).`), { code: result.code });
    }
    return result;
}

function showError(error) {
    $('#error').hidden = false;
    $('#error').textContent = error.message;
}

async function update(route, input) {
    if (busy) {
        return false;
    }
    busy = true;
    $('#error').hidden = true;
    try {
        state = await request(route, input);
        if (route === 'close') {
            closeErrors.delete(input.workId);
            $('#completed-work').open = true;
        }
        if (route === 'create') {
            selected = state.createdId;
        }
        render();
        return true;
    } catch (error) {
        if (route === 'close') {
            closeErrors.set(input.workId, error.message);
            render();
        }
        showError(error);
        try {
            state = await request('state');
            render();
        } catch (refreshError) {
            showError(new Error(`${error.message}\nRefresh also failed: ${refreshError.message}`));
        }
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
        complete: ({ notes, evidence }) => update('complete', { ...operation(work, step), confirmed: true, notes, evidence }),
        retry: () => update('retry', { ...operation(work, step), confirmed: true })
    };
}

function liveWork(work) {
    return state.items.find(item => item.id === work.id);
}

function openStepChat(work, step, workflow, beforeStart) {
    void chat.openStart({
        work, step, workflow, prompt: skillPrompt(work, step, state.artifact),
        finish: finishFor(work, step, workflow),
        start: async choice => {
            if (beforeStart && !await beforeStart()) {
                chat.showError($('#error').textContent);
                return null;
            }
            const started = await update('start', { ...operation(liveWork(work), step), ...choice });
            if (!started) {
                chat.showError($('#error').textContent);
                return null;
            }
            return liveWork(work)?.sessionId ?? null;
        }
    });
}

function openLiveChat(work, step, workflow, readOnly = false) {
    void chat.openLive({ work, step, workflow, readOnly, finish: work.status === 'ready' || work.status === 'choosing' ? undefined : finishFor(work, step, workflow) });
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
    itemPreview.className = `item-preview speech-bubble ${workflow.accent}`;
    const body = element('div', undefined, 'item-preview-body');
    body.append(
        element('p', `${workflow.title.toUpperCase()} / ${work.closed ? 'CLOSED' : work.currentStepId === null ? 'COMPLETED' : 'IN PROGRESS'}`, 'eyebrow'),
        element('h3', work.title),
        renderSummary(work, workflow, (prompt, button) => { void copyHandoff(prompt, button); }));
    itemPreview.replaceChildren(body);
    itemPreview.hidden = false;
    const gap = 8;
    const offset = 15;
    const target = row.getBoundingClientRect();
    const width = itemPreview.offsetWidth;
    const height = itemPreview.offsetHeight;
    const beside = target.right + offset + width <= innerWidth - gap;
    const left = beside ? target.right + offset : Math.max(gap, Math.min(target.left, innerWidth - width - gap));
    const top = Math.max(gap, Math.min(beside ? target.top : target.bottom + offset, innerHeight - height - gap));
    itemPreview.style.left = `${left}px`;
    itemPreview.style.top = `${top}px`;
    itemPreview.dataset.wedge = beside ? 'left' : 'top';
    const at = beside ? target.top + target.height / 2 - top : target.left + target.width / 2 - left;
    itemPreview.style.setProperty('--wedge-at', `${Math.max(24, Math.min(at, (beside ? height : width) - 24))}px`);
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
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !itemPreview.hidden) {
        hideItemPreview();
    }
});
addEventListener('scroll', event => !itemPreview.hidden && !itemPreview.contains(event.target) && hideItemPreview(), true);

function render() {
    hideItemPreview();
    const cards = $('#workflows');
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
    if (!state.items.some(work => work.id === selected)) {
        selected = (state.items.find(work => !finished(work)) ?? state.items[0])?.id;
    }
    for (const completed of [false, true]) {
        const items = $(completed ? '#completed-work .item-list' : '#open-work .item-list');
        items.replaceChildren();
        const group = state.items.filter(work => Boolean(finished(work)) === completed);
        if (!group.length) {
            items.append(element('p', completed ? 'No completed or closed workflows yet.' : 'No open workflows.', 'hint'));
            continue;
        }
        for (const work of [...group].reverse()) {
            const workflow = state.workflows.find(flow => flow.id === work.workflow);
            const button = element('button', work.title, 'item-select');
            button.type = 'button';
            button.setAttribute('aria-pressed', String(work.id === selected));
            button.onclick = () => { selected = work.id; render(); };
            const row = element('div', undefined, `item ${workflow.accent}${completed ? ' completed' : ''}`);
            row.dataset.selected = String(work.id === selected);
            row.dataset.workId = work.id;
            const heading = element('div', undefined, 'item-heading');
            const { percent } = workflowProgress(work, workflow);
            const badge = element('span', `${percent}%`, `workflow-badge ${workflow.accent}`);
            badge.title = `${workflow.title}: ${percent}% workflow progress${work.closed ? ' (closed)' : ''}`;
            button.setAttribute('aria-label', `${work.title}, ${badge.title}`);
            heading.append(button, badge);
            row.append(heading);
            items.append(row);
        }
    }
    renderActive();
    $('#status').textContent = `Saved locally in repository artifact: ${state.artifact} / revision ${state.revision}. Scanned ${state.projectWorkflows.length} local project workflows.`;
}

function renderActive() {
    const active = $('#active');
    active.replaceChildren();
    active.className = '';
    const work = state.items.find(item => item.id === selected);
    if (!work) {
        const empty = element('div', undefined, 'empty');
        empty.append(element('p', 'LESS GUESSWORK. MORE MOMENTUM.', 'eyebrow'),
            element('h2', 'Make room for focused work.'),
            element('p', 'Choose a path above, describe the work, and move through each skill with a clear next step.'));
        active.append(empty);
        return;
    }
    const workflow = state.workflows.find(flow => flow.id === work.workflow);
    active.className = workflow.accent;
    active.append(element('p', `${workflow.title.toUpperCase()} / ${work.closed ? 'CLOSED' : work.currentStepId === null ? 'COMPLETED' : 'IN PROGRESS'}`, 'eyebrow'));
    const heading = element('div', undefined, 'active-heading');
    heading.append(element('h2', work.title, 'active-title'), closeControl(work));
    active.append(heading, renderSummary(work, workflow, (prompt, button) => { void copyHandoff(prompt, button); }));
    const current = workflow.steps.find(step => step.id === work.currentStepId);
    const flow = renderGraph(workflow, work, {
        activity,
        onStart: step => openStepChat(work, step, workflow),
        onResume: step => openLiveChat(work, step, workflow),
        onChoose: step => {
            const choose = () => update('choose', { ...operation(liveWork(work), current), nextStepId: step?.id ?? null });
            if (!step) {
                if (window.confirm('Accept the review and finish this workflow?')) {
                    void choose();
                }
                return;
            }
            openStepChat(work, step, workflow, choose);
        }
    });
    active.append(flow);
    active.append(element('p', 'Follow the colored arrows to see each path. Thicker green arrows mark confirmed transitions. Scroll the chart to see every branch and loop.', 'hint'));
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
    } else {
        const detail = element('div', undefined, 'detail');
        detail.append(element('h3', current.title), element('p', current.instruction));
        if (work.status === 'ready') {
            detail.append(element('p', 'Click the highlighted step to open its chat and invoke the skill. Other steps stay disabled; only an explicitly chosen loop reopens a step.', 'hint'));
            if (work.sessionId) {
                detail.append(openChat('View previous chat'));
            }
        } else if (work.status === 'choosing') {
            detail.append(element('p', 'Step complete. Click the next step in the chart (marked “Choose”) to take that path and start its session.', 'hint'));
            if (work.sessionId) {
                detail.append(openChat('View last chat'));
            }
        } else {
            detail.append(element('p', work.status === 'awaiting-confirmation'
                ? 'The agent session for this step is open. Work with the agent in the chat, then complete the step there.'
                : 'Delivery may be in progress or interrupted. Check the chat, then complete the step or allow a retry there.', 'hint'));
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
    const context = renderContext(work, workflow, referenceContext(state), {
        onSave: context => update('context', { revision: state.revision, workId: work.id, context }),
        rerender: render,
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
    return [...document.querySelectorAll('#active textarea')].some(input => input.value !== input.defaultValue);
}

async function refresh() {
    if (busy || (state && editing())) {
        return;
    }
    try {
        const next = await request('state');
        if (!state || next.revision !== state.revision
            || JSON.stringify(next.items) !== JSON.stringify(state.items)
            || JSON.stringify(next.projectWorkflows) !== JSON.stringify(state.projectWorkflows)) {
            state = next;
            render();
        }
    } catch (error) {
        showError(error);
    }
}

// The work lists share the sidebar's height through flex layout, so folding one resizes the other.
// Measure every list before and after the toggle and animate both between those heights.
const foldDuration = 220;
let settleFold = null;
for (const group of document.querySelectorAll('aside details')) {
    group.querySelector('summary').addEventListener('click', event => {
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
            return;
        }
        event.preventDefault();
        settleFold?.();
        const lists = [...document.querySelectorAll('aside .item-list')];
        const opening = !group.open;
        const heightOf = list => (list.closest('details').open ? list.getBoundingClientRect().height : 0);
        const before = lists.map(heightOf);
        group.open = opening;
        const after = lists.map(heightOf);
        group.open = true;
        const toggled = group.querySelector('.item-list');
        const margin = getComputedStyle(toggled).marginTop;
        const animations = lists.map((list, index) => {
            list.style.flex = 'none';
            list.style.minHeight = '0';
            list.style.overflow = 'hidden';
            const keyframes = [{ height: `${before[index]}px` }, { height: `${after[index]}px` }];
            if (list === toggled) {
                keyframes[opening ? 0 : 1].marginTop = '0px';
                keyframes[opening ? 1 : 0].marginTop = margin;
                keyframes[opening ? 0 : 1].opacity = 0;
            }
            return list.animate(keyframes, { duration: foldDuration, easing: 'ease-in-out' });
        });
        // Settles the fold at its end state; also called synchronously when another fold interrupts this one.
        const settle = () => {
            if (settleFold !== settle) {
                return;
            }
            settleFold = null;
            animations.forEach(animation => animation.cancel());
            group.open = opening;
            for (const list of lists) {
                list.style.flex = list.style.minHeight = list.style.overflow = '';
            }
        };
        settleFold = settle;
        animations[0].onfinish = settle;
    });
}

$('#refresh').onclick = () => { void refresh(); };
$('#workflow').onchange = () => { syncCreateAccent(true); };
$('#create-submit').addEventListener('animationend', event => { event.currentTarget.classList.remove('wipe'); });
await refresh();
setInterval(() => { if (!document.hidden) { void refresh(); } }, 3000);

async function pollActivity() {
    const work = state?.items.find(item => item.id === selected);
    if (!work?.sessionId || !['sending', 'awaiting-confirmation', 'delivery-uncertain'].includes(work.status)) {
        return;
    }
    try {
        activity = await request('agent/activity');
        paintSessionActivity($('#active'), activity);
    } catch {
        // State polling reports connection problems; activity is best-effort decoration.
    }
}
setInterval(() => { if (!document.hidden) { void pollActivity(); } }, 1500);
