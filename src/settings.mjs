import { createRequest } from './renderer-request.mjs';

const request = createRequest(document.querySelector('meta[name="workbench-token"]').content);
const panel = document.querySelector('#settings-menu');
const status = document.querySelector('#settings-status');
const zoom = document.querySelector('#settings-zoom');
const zoomValue = document.querySelector('#settings-zoom-value');

function renderZoom(factor) {
    zoomValue.value = `${Math.round(factor * 100)}%`;
}

panel.addEventListener('toggle', async event => {
    if (event.newState !== 'open') return;
    status.textContent = 'Loading settings\u2026';
    try {
        const settings = await request('settings');
        document.querySelector('#settings-version').textContent = settings.version;
        document.querySelector('#settings-runtime').textContent = settings.desktop ? 'Desktop app' : 'Browser / VS Code side tab';
        document.querySelector('#settings-dictation').textContent = settings.dictation ? 'Available' : 'Unavailable on this platform';
        zoom.hidden = settings.zoom === undefined;
        if (!zoom.hidden) renderZoom(settings.zoom);
        status.textContent = '';
    } catch (error) {
        status.textContent = `Could not load settings. ${error.message}`;
    }
});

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
