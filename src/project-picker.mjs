import { attachTip, hideTip, showTip } from './tooltip.mjs';

const $ = selector => document.querySelector(selector);

function projectErrorDetail(error) {
    if (error.code === 'NETWORK_ERROR') {
        const cause = error.cause?.cause ?? error.cause;
        const detail = cause?.code ? `${cause.code}: ${cause.message}` : 'No response was available to Workbench.';
        return `${error.message}: ${detail}`;
    }
    return error.code ? `${error.code}: ${error.message}` : error.message;
}

export function createProjectStatus(status) {
    attachTip(status);
    return (message, { error, pending = false } = {}) => {
        hideTip(status);
        status.textContent = message;
        status.toggleAttribute('data-pending', pending);
        if (error) {
            status.dataset.tip = projectErrorDetail(error);
            status.tabIndex = 0;
            if (status.matches(':hover, :focus')) {
                showTip(status);
            }
        } else {
            delete status.dataset.tip;
            status.removeAttribute('tabindex');
        }
    };
}

export function projectOption(project, openProject) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'project-option';
    button.dataset.available = String(project.available);
    const name = document.createElement('span');
    name.className = 'project-option-name';
    name.textContent = project.name;
    const location = document.createElement('span');
    location.className = 'project-option-path';
    location.textContent = project.available ? project.path : `Missing: ${project.path}`;
    button.append(name, location);
    button.onclick = () => void openProject(project);
    return button;
}

export async function requestProjectOpening(request, project, say, { reloadUnchanged = false } = {}) {
    say(project ? `Opening ${project.name}\u2026` : 'Choose a repository in the folder picker\u2026', { pending: true });
    const result = project ? await request('projects/open', { path: project.path }) : await request('projects/add', {});
    if (!result.canceled && (result.changed || reloadUnchanged)) {
        say(`Opening ${result.name}\u2026`, { pending: true });
        window.location.replace('/');
    } else {
        say('');
    }
}

export function createProjectPicker(request, { openProject, onProjectsChanged } = {}) {
    const picker = $('#project-picker');
    const button = $('#project-button');
    const menu = $('#project-menu');
    const list = $('#project-list');
    const home = $('#project-home');
    home.hidden = Boolean(openProject);
    const setup = $('#settings-setup');
    const saySetup = createProjectStatus($('#settings-setup-status'));
    const add = $('#project-add');
    const status = $('#project-status');
    const say = createProjectStatus(status);
    let projects;
    let ready = false;
    let opening = false;

    function updateButtons() {
        const disabled = !ready || opening;
        button.disabled = home.disabled = add.disabled = disabled;
        setup.hidden = !ready || home.hidden;
        setup.disabled = disabled;
        for (const option of list.querySelectorAll('button[data-available]')) {
            option.disabled = disabled || option.dataset.available !== 'true';
        }
        for (const remove of list.querySelectorAll('.project-remove')) {
            remove.disabled = disabled;
        }
    }

    function setAvailability(available, pending = false) {
        ready = available;
        opening = pending;
        if (!ready && menu.matches(':popover-open')) {
            menu.hidePopover();
        }
        picker.hidden = !ready;
        updateButtons();
    }

    function render() {
        const current = projects.projects.find(project => project.path === projects.current);
        $('#project-name').textContent = current?.name ?? 'No project';
        button.title = projects.current ?? '';
        list.replaceChildren(...projects.projects.map(project => {
            const item = document.createElement('li');
            const open = projectOption(project, switchTo);
            open.title = project.available ? project.path : `${project.path} is no longer a git repository`;
            if (project.path === projects.current) {
                open.setAttribute('aria-current', 'true');
            }
            item.append(open);
            if (project.path !== projects.current) {
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'project-remove';
                remove.setAttribute('aria-label', `Remove ${project.name} from the list`);
                remove.title = 'Remove from the list (files are not touched)';
                remove.innerHTML = '<span class="icon-plus icon-close" aria-hidden="true"></span>';
                remove.onclick = () => void removeProject(project);
                item.append(remove);
            }
            return item;
        }));
        updateButtons();
        onProjectsChanged?.(projects);
    }

    function allowSwitch() {
        return !projects?.busy || confirm('An agent is still working or waiting for you in this project. '
            + 'Switching disconnects its live chats; their history is kept. Switch anyway?');
    }

    async function switchTo(project) {
        if (project.path === projects.current) {
            menu.hidePopover();
            return;
        }
        if (!allowSwitch()) {
            return;
        }
        if (openProject) {
            return openProject(project, say);
        }
        return openDashboardProject(project);
    }

    async function openDashboardProject(project) {
        opening = true;
        updateButtons();
        try {
            await requestProjectOpening(request, project, say);
        } catch (error) {
            say(project ? 'Could not open the repository.' : 'Could not add the repository.', { error });
        } finally {
            opening = false;
            updateButtons();
        }
    }

    async function removeProject(project) {
        try {
            projects = await request('projects/remove', { path: project.path });
            render();
            say(`Removed ${project.name} from the list.`);
            list.querySelector('.project-option')?.focus();
        } catch (error) {
            say(error.message);
        }
    }

    async function load() {
        projects = await request('projects');
        render();
    }

    async function goHome(report) {
        if (!allowSwitch()) {
            return;
        }
        opening = true;
        updateButtons();
        report('');
        try {
            await request('projects/home', {});
            window.location.replace('/');
        } catch (error) {
            report('Could not open the home screen.', { error });
        } finally {
            opening = false;
            updateButtons();
        }
    }
    home.onclick = () => goHome(say);
    setup.onclick = () => goHome(saySetup);

    add.onclick = async () => {
        if (!allowSwitch()) {
            return;
        }
        if (openProject) {
            return openProject(undefined, say);
        }
        return openDashboardProject();
    };
    menu.addEventListener('toggle', event => {
        if (event.newState === 'open') {
            say('');
            void load().catch(error => {
                if (!opening && !status.textContent) {
                    say('Could not refresh the project list.', { error });
                }
            });
        }
    });
    return { load, setAvailability };
}

export async function installProjectPicker(request) {
    const picker = createProjectPicker(request);
    try {
        await picker.load();
        picker.setAvailability(true);
    } catch {
        // Hosts without project support (for example the test harness) keep the picker hidden.
    }
}
