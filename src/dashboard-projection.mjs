import { projectWorkItem } from './project-workflows.mjs';

export function linkProjects(items, projects) {
    const projectByWork = new Map();
    const unlinked = new Map();
    const tokensByItem = items.map(work => new Set(work.context.split(/[\s`"'<>()[\],;]+/)));
    for (const project of projects) {
        const index = items.findIndex((work, i) => work.source === project.source || tokensByItem[i].has(project.source));
        if (index < 0) {
            const work = projectWorkItem(project);
            unlinked.set(work.id, { work, project });
        } else if (!projectByWork.has(items[index].id)) {
            projectByWork.set(items[index].id, project);
        }
    }
    return { projectByWork, unlinked };
}

export function dashboardItems(items, projects) {
    const { projectByWork, unlinked } = linkProjects(items, projects);
    return [
        ...items.map(work => {
            const project = projectByWork.get(work.id);
            return project ? { ...work, project, closed: work.closed || project.closed } : work;
        }),
        ...Array.from(unlinked.values(), ({ work, project }) => ({ ...work, project }))
    ];
}
