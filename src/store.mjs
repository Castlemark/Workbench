import { mkdir, readFile, writeFile, rename, unlink, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { workflowFor, workflows, skillPrompt, transitionsFor } from './workflows.mjs';
import { closeProjectWorkflow, projectWorkItem, readProjectDocument, scanProjectWorkflows } from './project-workflows.mjs';
import { evidenceFields } from './insights.mjs';
import { gitActivity, referencedPaths, repositoryWebUrl } from './git.mjs';

export class WorkbenchError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

function requireValue(condition, message, code = 'INVALID_INPUT') {
    if (!condition) {
        throw new WorkbenchError(code, message);
    }
}

function object(value, keys) {
    requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'Expected an object.');
    requireValue(Object.keys(value).every(key => keys.includes(key)), 'Unexpected input field.');
}

function text(value, max, empty = false) {
    return typeof value === 'string' && value.length <= max && (empty || value.trim().length > 0);
}

function validEvidence(evidence) {
    return evidence !== null && typeof evidence === 'object' && !Array.isArray(evidence)
        && Object.entries(evidence).every(([key, value]) => evidenceFields.some(([field]) => field === key) && text(value, 4000, true));
}

function validOutcome(outcome) {
    return outcome !== null && typeof outcome === 'object' && !Array.isArray(outcome)
        && text(outcome.confirmedAt, 100) && Number.isFinite(Date.parse(outcome.confirmedAt))
        && (outcome.notes === undefined || text(outcome.notes, 12000, true))
        && (outcome.evidence === undefined || validEvidence(outcome.evidence));
}

const stateFormat = 'workbench-dashboard';

function validate(state) {
    const invalid = () => new WorkbenchError('CORRUPT_STATE', 'Unrecognized or corrupt dashboard state. Restore or repair the artifact; it has not been overwritten.');
    if (!state || state.format !== stateFormat || ![1, 2].includes(state.version)
        || !Number.isSafeInteger(state.revision) || state.revision < 0 || !Array.isArray(state.items)) {
        throw invalid();
    }
    const ids = new Set();
    for (const work of state.items) {
        const workflow = workflowFor(work?.workflow);
        if (!workflow || !text(work.id, 100) || ids.has(work.id) || !text(work.title, 160)
            || !text(work.context, 12000, true)
            || !['ready', 'sending', 'awaiting-confirmation', 'delivery-uncertain', 'choosing'].includes(work.status)
            || (work.status === 'choosing') !== validOutcome(work.pendingOutcome)
            || !text(work.updatedAt, 100) || !Number.isFinite(Date.parse(work.updatedAt))
            || !(work.messageId === null || text(work.messageId, 500))
            || !(work.sessionId === undefined || work.sessionId === null || /^[\w.-]{1,200}$/.test(work.sessionId))
            || !(work.closed === undefined || typeof work.closed === 'boolean')
            || !(work.closeError === undefined || work.closeError === null || text(work.closeError, 4000))
            || !(work.error === null || text(work.error, 2000))) {
            throw invalid();
        }
        if (state.version === 1) {
            if (!Number.isInteger(work.completed) || work.completed < 0 || work.completed > workflow.legacySteps.length
                || (work.completed === workflow.legacySteps.length && work.status !== 'ready')) {
                throw invalid();
            }
        } else {
            if (!Array.isArray(work.history)) {
                throw invalid();
            }
            let current = workflow.start;
            if (work.inferredHistory !== undefined
                && (!Array.isArray(work.inferredHistory) || !text(work.source, 1000))) {
                throw invalid();
            }
            for (const entry of [...(work.inferredHistory ?? []), ...work.history]) {
                if (!entry || current === null || entry.stepId !== current
                    || !transitionsFor(workflow, current).some(edge => edge.to === entry.nextStepId)
                    || !(entry.confirmedAt === undefined || (text(entry.confirmedAt, 100) && Number.isFinite(Date.parse(entry.confirmedAt))))
                    || !(entry.notes === undefined || text(entry.notes, 12000, true))
                    || !(entry.evidence === undefined || validEvidence(entry.evidence))) {
                    throw invalid();
                }
                current = entry.nextStepId;
            }
            if (work.currentStepId !== current || (current === null && work.status !== 'ready')
                || (work.status === 'choosing' && transitionsFor(workflow, current).length < 2)) {
                throw invalid();
            }
        }
        ids.add(work.id);
    }
    return state;
}

function migrate(state) {
    if (state.version === 2) {
        return state;
    }
    return validate({
        ...state, version: 2,
        items: state.items.map(({ completed, ...work }) => {
            const steps = workflowFor(work.workflow).legacySteps;
            return {
                ...work,
                currentStepId: steps[completed] ?? null,
                history: steps.slice(0, completed).map((stepId, index) => ({
                    stepId, nextStepId: steps[index + 1] ?? null
                }))
            };
        })
    });
}

const notDelivered = ['INVALID_INPUT', 'AGENT_UNAVAILABLE', 'SESSION_UNAVAILABLE', 'SKILL_UNAVAILABLE', 'SESSION_BUSY'];

export function createWorkbench(file, send, { projectRoot, jiraBase = null, lockWaitMs = 2000, release = async () => {} } = {}) {
    async function read() {
        let contents;
        try {
            contents = await readFile(file, 'utf8');
        } catch (error) {
            if (error.code === 'ENOENT') {
                return { format: stateFormat, version: 2, revision: 0, items: [] };
            }
            throw new WorkbenchError('STORAGE_ERROR', `Cannot read dashboard: ${error.message}`);
        }
        try {
            return migrate(validate(JSON.parse(contents)));
        } catch (error) {
            if (error instanceof WorkbenchError) {
                throw error;
            }
            throw new WorkbenchError('CORRUPT_STATE', `Invalid dashboard JSON: ${error.message}. The artifact has not been overwritten.`);
        }
    }

    async function locked(operation) {
        const directory = path.dirname(file);
        const lock = `${file}.lock`;
        let acquired = false;
        try {
            await mkdir(directory, { recursive: true });
            // Several sessions' providers may write concurrently; writes take milliseconds, so wait briefly.
            const deadline = Date.now() + lockWaitMs;
            while (!acquired) {
                try {
                    await mkdir(lock);
                    acquired = true;
                } catch (error) {
                    if (error.code !== 'EEXIST') {
                        throw error;
                    }
                    if (Date.now() >= deadline) {
                        throw new WorkbenchError('STORAGE_BUSY', 'Another dashboard is writing. Refresh and retry. If a provider crashed, see the README for lock recovery.');
                    }
                    await new Promise(resolve => setTimeout(resolve, 25 + Math.random() * 50));
                }
            }
            return await operation();
        } catch (error) {
            if (error instanceof WorkbenchError) {
                throw error;
            }
            throw new WorkbenchError('STORAGE_ERROR', `Dashboard storage failed: ${error.message}`);
        } finally {
            if (acquired) {
                await rmdir(lock);
            }
        }
    }

    async function write(state) {
        validate(state);
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
            await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx' });
            await rename(temporary, file);
        } finally {
            await unlink(temporary).catch(error => {
                if (error.code !== 'ENOENT') {
                    throw error;
                }
            });
        }
    }

    async function mutationState(input) {
        const state = await read();
        requireValue(Number.isSafeInteger(input.revision) && input.revision >= 0, 'A valid revision is required.');
        requireValue(input.revision === state.revision, 'Dashboard changed elsewhere. Refresh before trying again.', 'STALE_STATE');
        if (input.workId) {
            const projects = await scan();
            if (!state.items.some(work => work.id === input.workId)) {
                const discovered = (await discoveredItems(state, projects)).find(work => work.id === input.workId);
                requireValue(discovered, 'Work item not found.', 'NOT_FOUND');
                const { project, ...work } = discovered;
                state.items.push(work);
            }
            const project = projects.find(project => linkedWork(state, project)?.id === input.workId);
            if (project?.closed) {
                state.items.find(work => work.id === input.workId).closed = true;
            }
        }
        return state;
    }

    async function mutate(input, operation) {
        return locked(async () => {
            const state = await mutationState(input);
            await operation(state);
            state.revision += 1;
            await write(state);
            return state;
        });
    }

    function currentWork(state, input) {
        const work = state.items.find(item => item.id === input.workId);
        requireValue(work, 'Work item not found.', 'NOT_FOUND');
        requireValue(!work.closed, 'This workflow is closed.', 'INVALID_STEP');
        const current = workflowFor(work.workflow).steps.find(step => step.id === work.currentStepId);
        requireValue(current && current.id === input.stepId, 'Only the current, uncompleted step is available.', 'INVALID_STEP');
        return work;
    }

    async function scan() {
        let projectWorkflows = [];
        if (projectRoot) {
            try {
                projectWorkflows = await scanProjectWorkflows(projectRoot);
            } catch (error) {
                throw new WorkbenchError('PROJECT_SCAN_ERROR', `Cannot scan local workflows: ${error.message}`);
            }
        }
        return projectWorkflows;
    }

    function linkedWork(state, project) {
        return state.items.find(work => work.source === project.source
            || work.context.split(/[\s`"'<>()[\],;]+/).includes(project.source));
    }

    async function discoveredItems(state, projects = undefined) {
        return (projects ?? await scan()).filter(project => !linkedWork(state, project))
            .map(project => ({ ...projectWorkItem(project), project }));
    }

    async function getState() {
        const state = await read();
        const projectWorkflows = await scan();
        const items = state.items.map(work => {
            const project = projectWorkflows.find(project => linkedWork(state, project)?.id === work.id);
            return project ? { ...work, project, closed: work.closed || project.closed } : work;
        });
        items.push(...await discoveredItems(state, projectWorkflows));
        return { ...state, items, workflows, artifact: file, projectWorkflows, references: await references() };
    }

    let repositoryUrl;
    async function references() {
        repositoryUrl ??= projectRoot ? repositoryWebUrl(projectRoot).catch(() => null) : Promise.resolve(null);
        const url = await repositoryUrl;
        return { commitBase: url ? `${url}/commit/` : null, jiraBase };
    }

    async function initialize() {
        const current = await readFile(file, 'utf8').then(contents => {
            try {
                const state = JSON.parse(contents);
                return state?.version === 2 && state.format === stateFormat;
            } catch {
                return false;
            }
        }, error => {
            if (error.code === 'ENOENT') {
                return false;
            }
            throw new WorkbenchError('STORAGE_ERROR', `Cannot read dashboard: ${error.message}`);
        });
        if (!current) {
            await locked(async () => {
                const state = await read();
                await write(state);
            });
        }
        return getState();
    }

    async function createWork(input) {
        object(input, ['revision', 'workflow', 'title', 'context']);
        requireValue(workflowFor(input.workflow), 'Unknown workflow.');
        requireValue(text(input.title, 160), 'Provide a title of 1-160 characters.');
        requireValue(text(input.context, 12000, true), 'Context must be text of at most 12000 characters.');
        let createdId;
        await mutate(input, state => {
            createdId = randomUUID();
            state.items.push({
                id: createdId, workflow: input.workflow, title: input.title.trim(),
                context: input.context, currentStepId: workflowFor(input.workflow).start, history: [], status: 'ready',
                messageId: null, error: null, updatedAt: new Date().toISOString()
            });
        });
        return { ...await getState(), createdId };
    }

    async function startStep(input) {
        object(input, ['revision', 'workId', 'stepId', 'session', 'settings', 'note', 'attachments']);
        requireValue(['new', 'continue'].includes(input.session ?? 'new'), 'Choose a new or continued session.');
        requireValue(input.note === undefined || text(input.note, 12000, true), 'The message must be text of at most 12000 characters.');
        let deliveryError;
        let rejected;
        await mutate(input, async state => {
            const work = currentWork(state, input);
            requireValue(work.status === 'ready', 'This step has already been sent or needs delivery recovery.', 'STEP_BUSY');
            requireValue(input.session !== 'continue' || work.sessionId, 'There is no earlier session to continue.');
            const previousStatus = work.status;
            work.status = 'sending';
            work.updatedAt = new Date().toISOString();
            state.revision += 1;
            await write(state);
            const step = workflowFor(work.workflow).steps.find(item => item.id === work.currentStepId);
            const prompt = skillPrompt(work, step, file);
            try {
                const result = await send({
                    prompt: input.note?.trim() ? `${prompt}\n\nMessage from the user for this step:\n\n${input.note.trim()}` : prompt,
                    skill: step.skill,
                    previousSessionId: work.sessionId ?? null, reuse: input.session === 'continue',
                    settings: input.settings ?? {}, attachments: input.attachments
                });
                requireValue(text(result?.messageId, 500) && text(result?.sessionId, 200), 'The session did not acknowledge the message.', 'DELIVERY_FAILED');
                work.messageId = result.messageId;
                work.sessionId = result.sessionId;
                work.status = 'awaiting-confirmation';
                work.error = null;
            } catch (error) {
                if (error.sessionId) {
                    work.sessionId = error.sessionId;
                } else if (input.session !== 'continue' && error.previousDeleted) {
                    work.sessionId = null;
                }
                if (notDelivered.includes(error.code)) {
                    rejected = error;
                    work.status = previousStatus;
                } else {
                    deliveryError = error;
                    work.status = 'delivery-uncertain';
                    work.error = String(error.message).slice(0, 2000) || 'Unknown delivery error.';
                }
            }
            work.updatedAt = new Date().toISOString();
        });
        if (rejected) {
            throw new WorkbenchError(rejected.code, rejected.message);
        }
        if (deliveryError) {
            throw new WorkbenchError('DELIVERY_FAILED', `Skill delivery is uncertain: ${deliveryError.message}. Check the chat before allowing a retry.`);
        }
        return getState();
    }

    function outcomeOf(input) {
        requireValue(input.confirmed === true, 'Explicit user confirmation is required.');
        requireValue(text(input.notes, 12000, true), 'Notes must be text of at most 12000 characters.');
        requireValue(input.evidence === undefined || validEvidence(input.evidence), 'Evidence must contain only tests, testRuns, and screenshots text of at most 4000 characters each.');
        const evidence = Object.fromEntries(Object.entries(input.evidence ?? {})
            .map(([key, value]) => [key, value.trim()]).filter(([, value]) => value));
        return {
            confirmedAt: new Date().toISOString(),
            ...(input.notes.trim() ? { notes: input.notes.trim() } : {}),
            ...(Object.keys(evidence).length ? { evidence } : {})
        };
    }

    function requireInvoked(work, outcome) {
        requireValue(['awaiting-confirmation', 'delivery-uncertain', 'sending'].includes(work.status), 'Invoke the step before confirming completion.');
        requireValue(work.status !== 'sending' || outcome.notes, 'For interrupted delivery, record what you verified in the chat.');
    }

    function advance(work, nextStepId, outcome) {
        requireValue(transitionsFor(workflowFor(work.workflow), work.currentStepId).some(edge => edge.to === nextStepId),
            'Choose one of this step\'s available next paths.', 'INVALID_STEP');
        work.history.push({ stepId: work.currentStepId, nextStepId, ...outcome });
        work.currentStepId = nextStepId;
        work.status = 'ready';
        delete work.pendingOutcome;
        work.error = null;
        work.messageId = null;
        work.updatedAt = new Date().toISOString();
    }

    async function confirmStep(input) {
        object(input, ['revision', 'workId', 'stepId', 'confirmed', 'notes', 'nextStepId', 'evidence']);
        const outcome = outcomeOf(input);
        let sessionId;
        await mutate(input, state => {
            const work = currentWork(state, input);
            requireInvoked(work, outcome);
            sessionId = work.sessionId;
            const transitions = transitionsFor(workflowFor(work.workflow), work.currentStepId);
            advance(work, input.nextStepId === undefined && transitions.length === 1 ? transitions[0].to : input.nextStepId, outcome);
        });
        if (sessionId) {
            await release(sessionId);
        }
        return getState();
    }

    // Completes the step without picking a path; with several next steps the user then picks one in the chart.
    async function completeStep(input) {
        object(input, ['revision', 'workId', 'stepId', 'confirmed', 'notes', 'evidence']);
        const outcome = outcomeOf({ notes: '', ...input });
        let sessionId;
        await mutate(input, state => {
            const work = currentWork(state, input);
            requireInvoked(work, outcome);
            sessionId = work.sessionId;
            const transitions = transitionsFor(workflowFor(work.workflow), work.currentStepId);
            if (transitions.length === 1) {
                advance(work, transitions[0].to, outcome);
                return;
            }
            work.status = 'choosing';
            work.pendingOutcome = outcome;
            work.error = null;
            work.messageId = null;
            work.updatedAt = new Date().toISOString();
        });
        if (sessionId) {
            await release(sessionId);
        }
        return getState();
    }

    async function choosePath(input) {
        object(input, ['revision', 'workId', 'stepId', 'nextStepId']);
        requireValue(input.nextStepId === null || text(input.nextStepId, 100), 'Choose a next step.');
        await mutate(input, state => {
            const work = currentWork(state, input);
            requireValue(work.status === 'choosing', 'Complete the step before choosing its next path.', 'INVALID_STEP');
            advance(work, input.nextStepId, work.pendingOutcome);
        });
        return getState();
    }

    async function allowRetry(input) {
        object(input, ['revision', 'workId', 'stepId', 'confirmed']);
        requireValue(input.confirmed === true, 'Confirm that you checked the chat before retrying.');
        await mutate(input, state => {
            const work = currentWork(state, input);
            requireValue(!['ready', 'choosing'].includes(work.status), 'This step is not waiting on a skill run.');
            work.status = 'ready';
            work.messageId = null;
            work.error = null;
            work.updatedAt = new Date().toISOString();
        });
        return getState();
    }

    async function closeWork(input) {
        object(input, ['revision', 'workId', 'confirmed']);
        requireValue(input.confirmed === true, 'Confirm closing this workflow and marking its spec/map and every ticket as won\'t do.');
        let failure;
        await locked(async () => {
            const state = await mutationState(input);
            const work = state.items.find(work => work.id === input.workId);
            requireValue(work, 'Work item not found.', 'NOT_FOUND');
            if (work.closed) {
                return;
            }
            const previous = { ...work };
            const revision = state.revision;
            try {
                const project = (await scan()).find(project => linkedWork(state, project)?.id === work.id);
                requireValue(!work.source || project, 'Linked tracker source is missing; restore it before closing.', 'NOT_FOUND');
                const commit = async () => {
                    work.closed = true;
                    work.closeError = null;
                    work.updatedAt = new Date().toISOString();
                    state.revision = revision + 1;
                    await write(state);
                };
                if (project) {
                    await closeProjectWorkflow(projectRoot, project, commit);
                } else {
                    await commit();
                }
            } catch (error) {
                failure = error;
                for (const key of Object.keys(work)) {
                    delete work[key];
                }
                Object.assign(work, previous, { closeError: `Close failed: ${error.message}`.slice(0, 4000) });
                state.revision = revision + 1;
                await write(state);
            }
        });
        const closed = (await read()).items.find(work => work.id === input.workId);
        if (closed?.closed && closed.sessionId) {
            await release(closed.sessionId);
        }
        if (failure) {
            throw new WorkbenchError('CLOSE_FAILED', `Close failed: ${failure.message}`);
        }
        return getState();
    }

    async function getDocument(input) {
        object(input, ['source']);
        requireValue(text(input.source, 1000), 'A document source is required.');
        const document = (await scan()).flatMap(project => [project, ...project.tickets]).find(document => document.source === input.source);
        requireValue(document, 'Document not found in the local tracker.', 'NOT_FOUND');
        try {
            return {
                title: document.title, status: document.status, source: document.source,
                contents: await readProjectDocument(projectRoot, document.source)
            };
        } catch (error) {
            throw new WorkbenchError('DOCUMENT_READ_ERROR', `Cannot read document: ${error.message}`);
        }
    }

    async function updateContext(input) {
        object(input, ['revision', 'workId', 'context']);
        requireValue(text(input.workId, 100), 'A work item is required.');
        requireValue(text(input.context, 12000, true), 'Context must be text of at most 12000 characters.');
        await mutate(input, state => {
            const work = state.items.find(item => item.id === input.workId);
            requireValue(work, 'Work item not found.', 'NOT_FOUND');
            work.context = input.context;
            work.updatedAt = new Date().toISOString();
        });
        return getState();
    }

    async function getGitActivity(input) {
        object(input, ['workId']);
        requireValue(text(input.workId, 100), 'A work item is required.');
        requireValue(projectRoot, 'Git activity needs a project root.', 'NOT_FOUND');
        const work = (await getState()).items.find(item => item.id === input.workId);
        requireValue(work, 'Work item not found.', 'NOT_FOUND');
        let texts = [work.context, ...work.history.map(entry => entry.notes ?? '')];
        let folder = null;
        if (work.project) {
            folder = work.project.source.replace(/\/[^/]+$/, '/');
            const sources = [work.project.source, ...work.project.tickets.map(ticket => ticket.source)];
            texts = [...texts, ...await Promise.all(sources.map(source => readProjectDocument(projectRoot, source).catch(() => '')))];
        }
        try {
            return await gitActivity(projectRoot, [...(folder ? [folder] : []), ...referencedPaths(texts.join('\n'))]);
        } catch (error) {
            throw new WorkbenchError('GIT_ERROR', `Cannot read git activity: ${error.message}`);
        }
    }

    async function ownsSession(sessionId) {
        return (await read()).items.some(work => work.sessionId === sessionId && !work.closed);
    }

    return { initialize, ownsSession, getState, createWork, startStep, confirmStep, completeStep, choosePath, allowRetry, closeWork, getDocument, updateContext, getGitActivity };
}
