const { contextBridge, ipcRenderer, webUtils } = require('electron');

if (process.isMainFrame) {
    contextBridge.exposeInMainWorld('workbenchFileReferences', {
        register(file) {
            const filename = webUtils.getPathForFile(file);
            return filename ? ipcRenderer.invoke('chat-file-reference', filename) : null;
        }
    });
}
