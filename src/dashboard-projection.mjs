import { projectWorkItem } from './project-workflows.mjs';
import { isFreestyle } from './workflows.mjs';

const tokens = text => new Set(text.split(/[\s`"'<>()[\],;]+/));

export function isTrackerFolder(folder) {
    return typeof folder === 'string' && folder.length <= 1000 && /^\.scratch\/[^/\\:\x00-\x1f]+$/.test(folder)
        && !['.', '..', '.git'].includes(folder.slice('.scratch/'.length).toLowerCase());
}

export function linkProjects(items, projects) {
    const projectByWork = new Map();
    const unlinked = new Map();
    const claimed = new Set();
    const assign = (work, project) => {
        if (!project || claimed.has(project.source) || projectByWork.has(work.id)) return;
        projectByWork.set(work.id, project);
        claimed.add(project.source);
    };
    const guidedItems = items.filter(work => !isFreestyle(work));
    for (const work of guidedItems) {
        if (work.trackerFolder) assign(work, projects.find(project => project.folder === work.trackerFolder));
    }
    for (const work of guidedItems) {
        if (!work.trackerFolder && work.source) assign(work, projects.find(project => project.source === work.source));
    }
    for (const work of guidedItems) {
        if (work.trackerFolder || work.source) continue;
        const context = tokens(work.context);
        assign(work, projects.find(project => context.has(project.source)));
    }
    const recovered = new Map();
    for (const work of guidedItems) {
        if (work.trackerFolder || work.source || projectByWork.has(work.id)) continue;
        const notes = work.history.filter(entry => ['spec', 'tickets'].includes(entry.stepId)).map(entry => entry.notes ?? '');
        if (['spec', 'tickets'].includes(work.currentStepId)) notes.push(work.pendingOutcome?.notes ?? '');
        const references = tokens(notes.join('\n'));
        const matches = projects.filter(project => references.has(project.source));
        if (matches.length === 1) {
            const [project] = matches;
            const candidates = recovered.get(project) ?? [];
            candidates.push(work);
            recovered.set(project, candidates);
        }
    }
    for (const [project, candidates] of recovered) {
        if (candidates.length === 1) assign(candidates[0], project);
    }
    for (const project of projects) {
        if (!claimed.has(project.source)) {
            const work = projectWorkItem(project);
            unlinked.set(work.id, { work, project });
        }
    }
    return { projectByWork, unlinked };
}

export function dashboardItems(items, projects) {
    const { projectByWork, unlinked } = linkProjects(items, projects);
    return [
        ...items.map(work => {
            const project = projectByWork.get(work.id);
            if (work.status === 'sending' && work.deliverySessionId) {
                work = { ...work, sessionId: work.deliverySessionId };
            }
            return project ? { ...work, project, closed: work.closed || project.closed } : work;
        }),
        ...Array.from(unlinked.values(), ({ work, project }) => ({ ...work, project, unlinkedTracker: true }))
    ];
}
