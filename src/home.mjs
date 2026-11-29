import { createProjectPicker, createProjectStatus, projectOption } from './project-picker.mjs';
import { createRequest } from './renderer-request.mjs';

const $ = selector => document.querySelector(selector);
const token = $('meta[name="workbench-token"]').content;
const request = createRequest(token);
const projectPanel = $('#welcome-project');
const open = $('#welcome-open');
const list = $('#welcome-projects');
const projectStatus = $('#welcome-project-status');
const showProjectStatus = createProjectStatus(projectStatus);
const setupHeading = $('#welcome-setup-heading');
const setupDescription = $('#welcome-setup-description');
const setupInstructions = setupDescription.textContent;
const signIn = $('#welcome-sign-in');
const installSkills = $('#welcome-install-skills');
const cliDownload = $('#welcome-cli-download');
const copilotStatus = $('#welcome-copilot-status');
const vscodeStatus = $('#welcome-vscode-status');
const vscodeDownload = $('#welcome-vscode-download');
const bridgeStep = $('#welcome-bridge-step');
const bridgeStatus = $('#welcome-bridge-status');
const bridgeInstall = $('#welcome-bridge-install');
const vscodeError = $('#welcome-vscode-error');
const bridgeMarketplace = $('#welcome-bridge-marketplace');
const editor = $('#welcome-editor');
const editorSummary = $('#welcome-editor .welcome-status');
const editorEntry = $('#welcome-editor-entry');
const editorCode = $('#welcome-editor-code');
const editorPair = $('#welcome-editor-pair');
const editorDisconnect = $('#welcome-editor-disconnect');
const editorStatus = $('#welcome-editor-status');
const finishSignIn = 'Finish signing in in your browser\u2026';
let ready = false;
let opening = false;
let changingEditorPairing = false;
let checkingSetup = false;
let setupAction;
let setupVersion = 0;
let signInPoll;
let checkingVSCode = false;
const picker = createProjectPicker(request, { openProject, onProjectsChanged: renderProjects });

async function updateEditor(action) {
    if (editorPair.disabled) return;
    const body = action === 'pair' ? { code: editorCode.value } : action === 'disconnect' ? {} : undefined;
    editorPair.disabled = editorDisconnect.disabled = true;
    if (action !== 'status') {
        changingEditorPairing = true;
        editorCode.value = '';
        updateProjectButtons();
    }
    try {
        const { paired, project } = await request(`editor/${action}`, body);
        editorSummary.dataset.status = paired ? 'complete' : 'incomplete';
        editorSummary.textContent = paired ? 'VS Code paired' : 'Pair VS Code';
        editorEntry.hidden = editorPair.hidden = paired;
        editorStatus.textContent = paired ? `Paired. Open this folder in Workbench: ${project}` : 'Not paired.';
        editorDisconnect.disabled = !paired;
    } catch (error) {
        editorStatus.textContent = error.message;
        editorDisconnect.disabled = false;
    } finally {
        editorPair.disabled = false;
        changingEditorPairing = false;
        updateProjectButtons();
    }
}

function updateProjectButtons() {
    const heading = ready ? 'Workbench is ready' : 'Set up Workbench';
    if (setupHeading.textContent !== heading) {
        setupHeading.textContent = heading;
        setupDescription.textContent = ready ? 'You can now open a project and start a workflow.' : setupInstructions;
    }
    projectPanel.toggleAttribute('data-setup-locked', !ready);
    open.disabled = !ready || opening || changingEditorPairing;
    picker.setAvailability(ready, opening || changingEditorPairing);
    for (const button of list.querySelectorAll('button[data-available]')) {
        button.disabled = open.disabled || button.dataset.available !== 'true';
    }
}

async function openProject(project, say = showProjectStatus) {
    if (!ready || opening || changingEditorPairing) {
        return;
    }
    opening = true;
    updateProjectButtons();
    say(project ? `Opening ${project.name}\u2026` : 'Choose a repository in the folder picker\u2026', { pending: true });
    try {
        const result = project ? await request('projects/open', { path: project.path }) : await request('projects/add', {});
        if (!result.canceled) {
            say(`Opening ${result.name}\u2026`, { pending: true });
            window.location.replace('/');
        } else {
            say('');
        }
    } catch (error) {
        say('Could not open the repository.', { error });
        if (error.code === 'SETUP_REQUIRED') {
            ready = false;
            void refreshSetup();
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

function pollSignIn(version) {
    signInPoll = setTimeout(async () => {
        try {
            const { pending } = await request('setup/sign-in');
            if (version === setupVersion) {
                if (pending) {
                    pollSignIn(version);
                } else {
                    void refreshSetup();
                }
            }
        } catch {
            if (version === setupVersion) {
                void refreshSetup();
            }
        }
    }, 1500);
}

async function refreshVSCode(install = false) {
    if (checkingVSCode) return;
    checkingVSCode = true;
    bridgeInstall.disabled = true;
    if (install) bridgeStatus.textContent = 'Installing Workbench Editor Bridge\u2026';
    try {
        const { installed, bridgeInstalled } = install
            ? await request('setup/install-editor-bridge', {})
            : await request('setup/vscode');
        vscodeStatus.textContent = installed ? 'VS Code installed' : 'VS Code not found (optional)';
        vscodeStatus.dataset.status = installed ? 'complete' : 'incomplete';
        vscodeDownload.hidden = installed;
        bridgeStep.hidden = !installed;
        bridgeStatus.textContent = bridgeInstalled ? 'Workbench Editor Bridge installed' : 'Workbench Editor Bridge not installed (optional)';
        bridgeStatus.dataset.status = bridgeInstalled ? 'complete' : 'incomplete';
        bridgeInstall.hidden = !installed || bridgeInstalled;
        if (bridgeInstalled || !installed || bridgeMarketplace.hidden) {
            vscodeError.hidden = bridgeMarketplace.hidden = true;
        }
    } catch (error) {
        if (install) {
            bridgeStatus.textContent = 'Workbench Editor Bridge not verified (optional)';
            bridgeMarketplace.hidden = false;
        } else {
            vscodeStatus.textContent = 'Could not check VS Code (optional)';
            vscodeStatus.dataset.status = 'incomplete';
        }
        vscodeError.textContent = `${install ? 'Extension installation failed' : 'VS Code check failed'}: ${error.message}`;
        vscodeError.hidden = false;
    } finally {
        checkingVSCode = false;
        bridgeInstall.disabled = false;
    }
}

async function refreshSetup(action) {
    if (setupAction || (!action && checkingSetup)) {
        return;
    }
    clearTimeout(signInPoll);
    const version = ++setupVersion;
    checkingSetup = true;
    setupAction = action;
    const skillsStatus = $('#welcome-skills-status');
    const missingSkillsDetails = $('#welcome-missing-skills');
    const setupError = $('#welcome-setup-error');
    if (action) {
        ready = false;
        updateProjectButtons();
        signIn.disabled = installSkills.disabled = true;
        setupError.hidden = true;
        if (action === 'sign-in') {
            cliDownload.hidden = true;
            signIn.hidden = true;
            copilotStatus.dataset.status = 'pending';
            copilotStatus.textContent = finishSignIn;
        } else if (action === 'install-skills') {
            skillsStatus.textContent = 'Installing or repairing Matt Pocock skills\u2026';
        }
    }
    try {
        const setup = action ? await request(`setup/${action}`, {}) : await request('setup');
        if (version !== setupVersion) {
            return;
        }
        ready = setup.ready;
        const { authenticated, missingSkills } = setup;
        const { pending, error } = setup.signIn ?? {};
        const skillsReady = missingSkills.length === 0;
        copilotStatus.dataset.status = pending ? 'pending' : authenticated ? 'complete' : 'incomplete';
        skillsStatus.dataset.status = skillsReady ? 'complete' : 'incomplete';
        copilotStatus.textContent = pending
            ? finishSignIn
            : authenticated
            ? 'Copilot signed in'
            : 'Copilot not signed in';
        skillsStatus.textContent = skillsReady ? 'Matt Pocock skills ready' : 'Matt Pocock skills missing';
        missingSkillsDetails.textContent = `Missing or disabled: ${missingSkills.join(', ')}.`;
        missingSkillsDetails.hidden = skillsReady;
        signIn.hidden = pending || authenticated;
        installSkills.disabled = Boolean(pending);
        installSkills.hidden = skillsReady;
        setupError.hidden = authenticated || !error;
        if (error && !authenticated) {
            setupError.textContent = `Sign-in failed: ${error.message}`;
        }
        cliDownload.hidden = authenticated || error?.code !== 'CLI_NOT_FOUND';
        if (pending) {
            pollSignIn(version);
        }
    } catch (error) {
        if (version !== setupVersion) {
            return;
        }
        if (!action && ready && error.code === 'NETWORK_ERROR') {
            if (!opening && !projectStatus.textContent) {
                showProjectStatus('Could not reach Workbench. You can try again.', { error });
            }
            return;
        }
        ready = false;
        if (action === 'sign-in') {
            signIn.hidden = false;
            copilotStatus.dataset.status = 'incomplete';
            copilotStatus.textContent = 'Copilot not signed in';
        }
        installSkills.disabled = copilotStatus.dataset.status === 'pending';
        setupError.textContent = `${action === 'sign-in' ? 'Sign-in failed' : action === 'cancel-sign-in' ? 'Could not cancel sign-in' : action === 'install-skills' ? 'Skills setup failed' : 'Setup check failed'}: ${error.message}`;
        setupError.hidden = false;
    } finally {
        if (version === setupVersion) {
            checkingSetup = false;
            setupAction = undefined;
            signIn.disabled = false;
            updateProjectButtons();
        }
    }
}

open.onclick = () => void openProject();
signIn.onclick = () => void refreshSetup('sign-in');
installSkills.onclick = () => void refreshSetup('install-skills');
bridgeInstall.onclick = () => void refreshVSCode(true);
editor.addEventListener('toggle', () => { if (editor.open) void updateEditor('status'); });
editorPair.onclick = () => void updateEditor('pair');
editorDisconnect.onclick = () => void updateEditor('disconnect');
editorCode.addEventListener('keydown', event => {
    if (event.key === 'Enter') void updateEditor('pair');
});
window.addEventListener('focus', () => {
    void refreshSetup();
    void refreshVSCode();
    void updateEditor('status');
});
void picker.load().catch(error => {
    if (!opening && !projectStatus.textContent) {
        showProjectStatus('Could not load remembered projects.', { error });
    }
});
const [navigation] = performance.getEntriesByType('navigation');
void refreshSetup(navigation?.type === 'reload' ? 'cancel-sign-in' : undefined);
void refreshVSCode();
void updateEditor('status');
