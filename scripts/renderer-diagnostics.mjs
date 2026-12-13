import { app, BrowserWindow, screen } from 'electron';

let lastClosedGeometry;

function geometry(window) {
    try {
        const { width, height } = window.getContentBounds();
        return {
            contentWidthDip: width,
            contentHeightDip: height,
            deviceScaleFactor: screen.getDisplayMatching(window.getBounds()).scaleFactor,
            appZoomFactor: window.webContents.getZoomFactor()
        };
    } catch (error) {
        return { unavailable: error.message };
    }
}

export function destroyRendererWindow(window) {
    if (!window || window.isDestroyed()) return;
    lastClosedGeometry = geometry(window);
    window.destroy();
}

export function reportRendererFailure(error) {
    process.exitCode = 1;
    console.error(error);
    const windows = app.isReady() ? BrowserWindow.getAllWindows().map(geometry) : [];
    const snapshot = windows.length ? { openWindows: windows } : { lastClosedWindow: lastClosedGeometry ?? null };
    console.error(`Renderer geometry: ${JSON.stringify(snapshot)}`);
}
