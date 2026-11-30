import { createProjectPicker, createProjectStatus, projectOption, requestProjectOpening } from './project-picker.mjs';
import { createRequest } from './renderer-request.mjs';
import { createSetupPanel } from './setup-panel.mjs';

const $ = selector => document.querySelector(selector);
const request = createRequest($('meta[name="workbench-token"]').content);
const projectPanel = $('#welcome-project');
const open = $('#welcome-open');
const list = $('#welcome-projects');
const projectStatus = $('#welcome-project-status');
const showProjectStatus = createProjectStatus(projectStatus);
let ready = false;
let opening = false;
const picker = createProjectPicker(request, { openProject, onProjectsChanged: renderProjects });
const setup = createSetupPanel($('#setup-panel'), request, {
    onChange(isReady) {
        ready = isReady;
        updateProjectButtons();
    },
    onConnectionError(error) {
        if (!opening && !projectStatus.textContent) {
            showProjectStatus('Could not reach Workbench. You can try again.', { error });
        }
    }
});

function updateProjectButtons() {
    projectPanel.toggleAttribute('data-setup-locked', !ready);
    open.disabled = !ready || opening;
    picker.setAvailability(ready, opening);
    for (const button of list.querySelectorAll('button[data-available]')) {
        button.disabled = open.disabled || button.dataset.available !== 'true';
    }
}

async function openProject(project, say = showProjectStatus) {
    if (!ready || opening) {
        return;
    }
    opening = true;
    updateProjectButtons();
    try {
        await requestProjectOpening(request, project, say, { reloadUnchanged: true });
    } catch (error) {
        say('Could not open the repository.', { error });
        if (error.code === 'SETUP_REQUIRED') {
            setup.recheck();
        }
    } finally {
        opening = false;
        updateProjectButtons();
    }
}

function renderProjects({ projects, lastOpened }) {
    const missing = projects.find(project => project.path === lastOpened && !project.available);
    const notice = $('#welcome-missing');
    if (missing) {
        notice.textContent = `The last project could not be found at ${missing.path}. Choose its new location or open another repository.`;
    }
    notice.hidden = !missing;
    list.replaceChildren(...projects.map(project => {
        const item = document.createElement('li');
        item.append(projectOption(project, openProject));
        return item;
    }));
    list.hidden = !projects.length;
    updateProjectButtons();
}

open.onclick = () => void openProject();
window.addEventListener('focus', () => setup.refresh());
void picker.load().catch(error => {
    if (!opening && !projectStatus.textContent) {
        showProjectStatus('Could not load remembered projects.', { error });
    }
});
const [navigation] = performance.getEntriesByType('navigation');
setup.refresh(navigation?.type === 'reload' ? 'cancel-sign-in' : undefined);
