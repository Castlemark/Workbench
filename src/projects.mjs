import path from 'node:path';
import { WorkbenchError } from './store.mjs';

export function projectPaths(prefs) {
    const listed = Array.isArray(prefs.projects) ? prefs.projects : [];
    return [...new Set([...listed, prefs.repository].filter(entry => typeof entry === 'string' && path.isAbsolute(entry)))];
}

// Remembers the projects the user added and which one was opened last.
export function createProjects({ prefs, isRepository, choose, switchTo, current, busyCount, beforeOpen = async () => {} }) {
    function lastOpened(saved) {
        return typeof saved.repository === 'string' && path.isAbsolute(saved.repository) ? saved.repository : null;
    }

    async function startupProject() {
        const repository = lastOpened(await prefs.read());
        return repository && isRepository(repository) ? repository : null;
    }

    async function list() {
        const saved = await prefs.read();
        return {
            current: current(),
            lastOpened: lastOpened(saved),
            busy: busyCount(),
            projects: projectPaths(saved).map(entry => ({ path: entry, name: path.basename(entry), available: isRepository(entry) }))
        };
    }

    async function remember(repository) {
        await prefs.update(saved => ({ ...saved, repository, projects: [...new Set([...projectPaths(saved), repository])] }));
    }

    function known(paths, repository) {
        if (typeof repository !== 'string' || !paths.includes(repository)) {
            throw new WorkbenchError('NOT_FOUND', 'That project is not in the project list.');
        }
        return repository;
    }

    async function openRepository(repository) {
        const changed = repository !== current();
        if (changed) {
            await switchTo(repository);
        }
        return { opening: repository, name: path.basename(repository), changed };
    }

    async function open(input) {
        const repository = input?.path;
        known(projectPaths(await prefs.read()), repository);
        if (!isRepository(repository)) {
            throw new WorkbenchError('NOT_FOUND', `${repository} is no longer a git repository root.`);
        }
        if (repository !== current()) {
            await beforeOpen();
        }
        return openRepository(repository);
    }

    async function add() {
        await beforeOpen();
        const repository = await choose();
        if (!repository) {
            return { canceled: true };
        }
        if (!isRepository(repository)) {
            throw new WorkbenchError('INVALID_INPUT', `${repository} is not a git repository root.`);
        }
        await remember(repository);
        return { ...await openRepository(repository), added: repository };
    }

    async function goHome() {
        await switchTo(null);
    }

    async function remove(input) {
        const repository = input?.path;
        await prefs.update(saved => {
            const paths = projectPaths(saved);
            known(paths, repository);
            if (repository === current()) {
                throw new WorkbenchError('INVALID_INPUT', 'Switch to another project before removing the open one.');
            }
            return {
                ...saved,
                repository: saved.repository === repository ? current() : saved.repository,
                projects: paths.filter(entry => entry !== repository)
            };
        });
        return list();
    }

    return { startupProject, list, open, add, goHome, remove, remember };
}
