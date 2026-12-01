import { createRequest } from './renderer-request.mjs';
import { createSetupPanel } from './setup-panel.mjs';

const request = createRequest(document.querySelector('meta[name="workbench-token"]').content);
const panel = document.querySelector('#settings-menu');
const status = document.querySelector('#settings-status');
const languageStatus = document.querySelector('#settings-language-status');
const zoom = document.querySelector('#settings-zoom');
const zoomValue = document.querySelector('#settings-zoom-value');
const adapters = [...document.querySelectorAll('[data-language-adapter]')];
let languageSave;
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

function disableAdapters(disabled) {
    for (const adapter of adapters) adapter.disabled = disabled;
}

panel.addEventListener('toggle', async event => {
    if (!setup) (event.newState === 'open' ? settingsSetup : setupHome).append(setupPanel);
    if (event.newState !== 'open') return;
    setup?.refresh();
    disableAdapters(true);
    status.textContent = 'Loading settings\u2026';
    try {
        await languageSave;
        const settings = await request('settings');
        document.querySelector('#settings-version').textContent = settings.version;
        document.querySelector('#settings-runtime').textContent = settings.desktop ? 'Desktop app' : 'Browser / VS Code side tab';
        document.querySelector('#settings-dictation').textContent = settings.dictation ? 'Available' : 'Unavailable on this platform';
        zoom.hidden = settings.zoom === undefined;
        if (!zoom.hidden) renderZoom(settings.zoom);
        for (const adapter of adapters) adapter.checked = settings.languageAdapters[adapter.dataset.languageAdapter];
        disableAdapters(false);
        if (settings.workflowDelivery) {
            deliveryMode.value = settings.workflowDelivery;
            delivery.hidden = false;
        }
        status.textContent = '';
    } catch (error) {
        status.textContent = `Could not load settings. ${error.message}`;
    }
});

for (const input of adapters) {
    input.addEventListener('change', () => {
        const enabled = input.checked;
        const adapter = input.dataset.languageAdapter;
        disableAdapters(true);
        languageStatus.textContent = '';
        languageSave = request('settings/language-adapters', { adapter, enabled })
            .then(settings => { input.checked = settings.languageAdapters[adapter]; })
            .catch(error => {
                input.checked = !enabled;
                languageStatus.textContent = `Could not change language analysis. ${error.message}`;
            })
            .finally(() => disableAdapters(false));
    });
}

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
