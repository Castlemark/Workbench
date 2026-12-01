const { contextBridge, ipcRenderer } = require('electron');

const channel = 'workbench:desktop-update';
contextBridge.exposeInMainWorld('workbenchUpdates', {
    state: () => ipcRenderer.invoke(channel, 'state'),
    check: () => ipcRenderer.invoke(channel, 'check'),
    dismiss: () => ipcRenderer.invoke(channel, 'dismiss'),
    openRelease: () => ipcRenderer.invoke(channel, 'open-release'),
    subscribe(callback) {
        ipcRenderer.on(channel, (_event, state) => callback(state));
    }
});
