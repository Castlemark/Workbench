import { createRequest } from './renderer-request.mjs';
import { createSetupPanel } from './setup-panel.mjs';
import { createDownloadCard } from './download-card.mjs';
import { setMotionPreference } from './motion.mjs';

const token = document.querySelector('meta[name="workbench-token"]').content;
const request = createRequest(token);
const panel = document.querySelector('#settings-menu');
const loadingOverlay = document.querySelector('#settings-loading-overlay');
const computerUseButton = document.querySelector('#settings-computer-use-download');
const computerUseStatus = document.querySelector('#settings-computer-use-status');
const computerUseConsent = document.querySelector('#settings-computer-use-consent');
const computerUseExperiment = document.querySelector('#settings-computer-use-experiment');
const computerUseToggle = document.querySelector('#settings-computer-use-toggle');
const computerUseToggleLabel = document.querySelector('#settings-computer-use-toggle-label');
let computerUseTask;
let computerUseRevision = 0;
let computerUseEnabled = false;
setupUpdates();
const status = document.querySelector('#settings-status');
const languageStatus = document.querySelector('#settings-language-status');
const zoom = document.querySelector('#settings-zoom');
const zoomValue = document.querySelector('#settings-zoom-value');
const motion = document.querySelector('#settings-motion');
const motionSwitch = motion.querySelector('input');
let confirmedMotion = document.documentElement.dataset.motionPreference;
if (confirmedMotion !== 'unavailable') {
    motionSwitch.checked = confirmedMotion === 'reduce';
    motion.hidden = false;
}
const appearance = document.querySelector('#settings-appearance');
const colorScheme = document.querySelector('#settings-color-scheme');
const contrast = document.querySelector('#settings-contrast');
const appearanceControls = [colorScheme, contrast];
const preferences = document.documentElement.dataset;
if (preferences.appearance !== 'unavailable') {
    showAppearancePreferences();
    appearance.hidden = false;
}
const adapters = [...document.querySelectorAll('[data-language-adapter]')];
let languageTask;
let confirmedAdapters;
let pendingSettingsLoads = 0;
const delivery = document.querySelector('#settings-workflow-delivery');
const deliveryMode = delivery.querySelector('select');
const setupPanel = document.querySelector('#setup-panel');
const setupHome = setupPanel.parentElement;
const settingsSetup = document.querySelector('#settings-setup');
const setup = setupHome === settingsSetup ? createSetupPanel(setupPanel, request, { inProject: true }) : undefined;
window.addEventListener('focus', () => {
    if (panel.matches(':popover-open')) setup?.refresh();
});

function renderZoom(factor) {
    zoomValue.value = `${Math.round(factor * 100)}%`;
}

function renderAdapters() {
    for (const adapter of adapters) {
        if (confirmedAdapters) adapter.checked = confirmedAdapters[adapter.dataset.languageAdapter];
        adapter.disabled = Boolean(languageTask) || !confirmedAdapters;
    }
}

function renderSettingsLoading() {
    const loading = pendingSettingsLoads > 0;
    if (loading) panel.setAttribute('aria-busy', 'true');
    else panel.removeAttribute('aria-busy');
    loadingOverlay.hidden = !loading;
    panel.toggleAttribute('data-load-finished', !loading && panel.matches(':popover-open'));
}

function queueLanguageTask(update) {
    const task = (languageTask ?? Promise.resolve()).then(update).finally(() => {
        if (languageTask === task) languageTask = undefined;
        renderAdapters();
    });
    languageTask = task;
    for (const adapter of adapters) adapter.disabled = true;
}

const computerUseRoute = 'settings/computer-use';
const answerComputerUse = (offer, decision, keepalive = false) =>
    request(`${computerUseRoute}/respond`, { requestId: offer.requestId, decision }, { keepalive });

function dismissComputerUse() {
    const offer = computerUseTask?.offer;
    if (offer) void answerComputerUse(offer, 'cancel', true).catch(() => {});
}
window.addEventListener('pagehide', dismissComputerUse);

function renderComputerUse(state) {
    computerUseStatus.textContent = state.message ?? 'A desktop computer use download request is in progress.';
    const experiment = state.experiment;
    const profile = experiment?.scope === 'profile';
    computerUseEnabled = experiment?.enabled === true;
    computerUseButton.hidden = state.state !== 'available' || computerUseEnabled;
    computerUseExperiment.hidden = !experiment || (state.state !== 'installed' && !computerUseEnabled);
    computerUseToggle.checked = computerUseEnabled;
    computerUseToggle.disabled = !computerUseEnabled && !experiment?.available;
    computerUseToggleLabel.textContent = profile ? 'Enable for this Copilot profile' : 'Fixture experiment';
    if (!computerUseExperiment.hidden) {
        if (profile) {
            computerUseStatus.textContent = experiment.enabled === null ? 'Copilot profile state is unavailable.'
                : `Plugin verified. Desktop computer use is ${computerUseEnabled ? 'on' : 'off'} for this Copilot profile.`;
            if (experiment.reason) computerUseStatus.textContent += ` ${experiment.reason}`;
        } else if (computerUseEnabled && experiment.available) {
            computerUseStatus.textContent = 'Fixture experiment enabled for new chats. No real desktop access.';
        } else if (experiment.reason && experiment.reason !== state.message) {
            computerUseStatus.textContent += ` ${experiment.reason}`;
        }
    }
    computerUseStatus.dataset.status = state.state === 'installed' ? 'complete' : '';
}

async function updateComputerUse(action) {
    if (computerUseTask) return;
    const task = computerUseTask = {};
    computerUseRevision += 1;
    try {
        await action(task);
    } finally {
        computerUseTask = undefined;
    }
}

computerUseToggle.onchange = () => updateComputerUse(async () => {
    const enabled = computerUseToggle.checked;
    computerUseToggle.disabled = true;
    try {
        renderComputerUse(await request(`${computerUseRoute}/opt-in`, { enabled }));
    } catch (error) {
        try { renderComputerUse(await request(computerUseRoute)); }
        catch {
            computerUseToggle.checked = computerUseEnabled;
            computerUseToggle.disabled = false;
        }
        computerUseStatus.textContent = error.message;
    }
});

computerUseButton.onclick = () => updateComputerUse(async task => {
    computerUseButton.disabled = true;
    try {
        const { offer } = await request(`${computerUseRoute}/start`, {});
        task.offer = offer;
        if (!panel.matches(':popover-open')) dismissComputerUse();
        computerUseStatus.textContent = '';
        computerUseButton.hidden = true;
        const card = createDownloadCard(offer, async (card, decision) => {
            const buttons = [...card.querySelectorAll('button')].filter(button => button.isConnected);
            for (const button of buttons) button.disabled = true;
            try {
                await answerComputerUse(offer, decision);
            } catch (error) {
                computerUseStatus.textContent = error.message;
                for (const button of buttons) button.disabled = false;
            }
        });
        computerUseConsent.replaceChildren(card);
        computerUseConsent.hidden = false;
        card.querySelector('button').focus();
        for (;;) {
            const state = await request(computerUseRoute);
            if (state.offer?.requestId !== offer.requestId) {
                renderComputerUse(state);
                break;
            }
            card.setDownloadPhase(state.offer.phase);
            await new Promise(resolve => setTimeout(resolve, 150));
        }
    } catch (error) {
        dismissComputerUse();
        computerUseButton.hidden = false;
        computerUseStatus.textContent = error.message;
    } finally {
        computerUseConsent.replaceChildren();
        computerUseConsent.hidden = true;
        computerUseButton.disabled = false;
    }
});

panel.addEventListener('beforetoggle', () => panel.removeAttribute('data-load-finished'));
panel.addEventListener('toggle', event => {
    if (!setup) {
        if (event.newState === 'open') settingsSetup.prepend(setupPanel);
        else setupHome.append(setupPanel);
    }
    if (event.newState !== 'open') {
        dismissComputerUse();
        return;
    }
    setup?.refresh();
    pendingSettingsLoads++;
    renderSettingsLoading();
    status.textContent = 'Loading settings\u2026';
    queueLanguageTask(async () => {
        try {
            const revision = computerUseTask ? null : computerUseRevision;
            const settings = await request('settings');
            if (revision === computerUseRevision) renderComputerUse(settings.computerUse);
            confirmedAdapters = settings.languageAdapters;
            document.querySelector('#settings-version').textContent = settings.version;
            document.querySelector('#settings-runtime').textContent = settings.desktop ? 'Desktop app' : 'Browser / VS Code side tab';
            document.querySelector('#settings-dictation').textContent = settings.dictation ? 'Available' : 'Unavailable on this platform';
            zoom.hidden = settings.zoom === undefined;
            if (!zoom.hidden) renderZoom(settings.zoom);
            if (settings.workflowDelivery) {
                deliveryMode.value = settings.workflowDelivery;
                delivery.hidden = false;
            }
            status.textContent = '';
        } catch (error) {
            confirmedAdapters = undefined;
            status.textContent = `Could not load settings. ${error.message}`;
        } finally {
            pendingSettingsLoads--;
            if (pendingSettingsLoads > 0) status.textContent = 'Loading settings\u2026';
            renderSettingsLoading();
        }
    });
});

for (const input of adapters) {
    input.addEventListener('change', () => {
        const enabled = input.checked;
        const adapter = input.dataset.languageAdapter;
        languageStatus.textContent = '';
        queueLanguageTask(async () => {
            try {
                confirmedAdapters = (await request('settings/language-adapters', { adapter, enabled })).languageAdapters;
            } catch (error) {
                languageStatus.textContent = `Could not change language analysis. ${error.message}`;
            }
        });
    });
}

motionSwitch.onchange = async () => {
    motionSwitch.disabled = true;
    try {
        const { mode } = await request('settings/motion', { mode: motionSwitch.checked ? 'reduce' : 'system' });
        confirmedMotion = mode;
        setMotionPreference(mode);
        status.textContent = 'Motion preference saved.';
    } catch (error) {
        motionSwitch.checked = confirmedMotion === 'reduce';
        status.textContent = `Could not save motion preference. ${error.message}`;
    } finally {
        motionSwitch.disabled = false;
    }
};

function showAppearancePreferences() {
    colorScheme.value = preferences.appearance;
    contrast.value = preferences.contrast;
}

async function saveAppearancePreferences() {
    for (const control of appearanceControls) control.disabled = true;
    try {
        const saved = await request('settings/appearance', { appearance: colorScheme.value, contrast: contrast.value });
        preferences.appearance = saved.appearance;
        preferences.contrast = saved.contrast;
        status.textContent = 'Appearance preferences saved.';
    } catch (error) {
        status.textContent = `Could not save appearance preferences. ${error.message}`;
    } finally {
        showAppearancePreferences();
        for (const control of appearanceControls) control.disabled = false;
    }
}

for (const control of appearanceControls) control.addEventListener('change', saveAppearancePreferences);

deliveryMode.onchange = async () => {
    deliveryMode.disabled = true;
    try {
        await request('settings/workflow-delivery', { mode: deliveryMode.value });
        status.textContent = 'Workflow delivery preference saved.';
    } catch (error) {
        status.textContent = `Could not save workflow delivery preference. ${error.message}`;
    } finally {
        deliveryMode.disabled = false;
    }
};

zoom.addEventListener('click', async event => {
    const button = event.target.closest('button[data-zoom]');
    if (!button || zoom.hasAttribute('aria-busy')) return;
    zoom.setAttribute('aria-busy', 'true');
    status.textContent = '';
    try {
        renderZoom((await request('settings/zoom', { action: button.dataset.zoom })).zoom);
    } catch (error) {
        status.textContent = `Could not change zoom. ${error.message}`;
    } finally {
        zoom.removeAttribute('aria-busy');
    }
});

function setupUpdates() {
    const row = document.querySelector('#settings-updates');
    const settingsButton = document.querySelector('#settings-button');
    const action = document.querySelector('#settings-update-action');
    const status = document.querySelector('#settings-update-status');
    const dialog = document.querySelector('#update-dialog');
    const description = document.querySelector('#update-description');
    const dialogStatus = document.querySelector('#update-dialog-status');
    let update;

    function render(next) {
        update = next;
        const { status: phase, version, prompt } = next;
        row.hidden = phase === 'unsupported';
        settingsButton.toggleAttribute('data-update-available', Boolean(version));
        settingsButton.setAttribute('aria-label', version ? 'Settings: Workbench update available' : 'Settings');
        action.disabled = phase === 'checking';
        action.textContent = version ? 'Open release' : 'Check for updates';
        status.textContent = phase === 'checking' ? 'Checking for updates…'
            : phase === 'current' ? "You're up to date."
                : phase === 'check-error' ? "Couldn't check for updates."
                    : version ? `Workbench ${version} is available.` : '';
        if (prompt && !dialog.open) {
            description.textContent = `Workbench ${version} is available. Open the release to download and install it manually.`;
            dialogStatus.textContent = '';
            if (panel.matches(':popover-open')) panel.hidePopover();
            dialog.showModal();
        } else if (!prompt && dialog.open) {
            dialog.close();
        }
    }

    async function openRelease(feedback) {
        try {
            await request('settings/updates/open-release', {});
        } catch {
            feedback.textContent = "Couldn't open the release page.";
        }
    }

    const connection = new EventSource(`/api/settings/updates/events?token=${encodeURIComponent(token)}`);
    connection.onmessage = event => render(JSON.parse(event.data));
    connection.onerror = () => {
        if (update && !row.hidden) status.textContent = "Couldn't reach the update check. Reconnecting…";
    };
    action.onclick = async () => {
        if (update?.version) return openRelease(status);
        try {
            await request('settings/updates/check', {});
        } catch {
            status.textContent = "Couldn't check for updates.";
        }
    };
    document.querySelector('#update-open-release').onclick = () => openRelease(dialogStatus);
    dialog.addEventListener('close', () => {
        if (update?.prompt && !dialog.open) void request('settings/updates/dismiss', {}).catch(() => {
            status.textContent = "Couldn't dismiss the update reminder.";
        });
    });
}
