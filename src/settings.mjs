import { createRequest } from './renderer-request.mjs';
import { createSetupPanel } from './setup-panel.mjs';
import { setMotionPreference } from './motion.mjs';

const request = createRequest(document.querySelector('meta[name="workbench-token"]').content);
const panel = document.querySelector('#settings-menu');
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
const adapters = [...document.querySelectorAll('[data-language-adapter]')];
let languageTask;
let confirmedAdapters;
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

function queueLanguageTask(update) {
    const task = (languageTask ?? Promise.resolve()).then(update).finally(() => {
        if (languageTask === task) languageTask = undefined;
        renderAdapters();
    });
    languageTask = task;
    for (const adapter of adapters) adapter.disabled = true;
}

panel.addEventListener('toggle', event => {
    if (!setup) (event.newState === 'open' ? settingsSetup : setupHome).append(setupPanel);
    if (event.newState !== 'open') return;
    setup?.refresh();
    status.textContent = 'Loading settings\u2026';
    queueLanguageTask(async () => {
        try {
            const settings = await request('settings');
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
