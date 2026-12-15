import { app, BrowserWindow, screen } from 'electron';
import { rm } from 'node:fs/promises';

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

export async function disposeRendererFixture({ window, unsubscribe, server, hub, root }, primaryError) {
    const errors = [];
    for (const dispose of [() => destroyRendererWindow(window), () => unsubscribe?.(),
        () => server?.close(), () => hub?.stop(),
        () => root && rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })]) {
        try {
            await dispose();
        } catch (error) {
            errors.push(error);
        }
    }
    if (!errors.length) return;
    const failure = new AggregateError(errors, 'Renderer fixture cleanup failed');
    if (!primaryError) throw failure;
    console.error(failure);
}

export function reportRendererFailure(error) {
    process.exitCode = 1;
    console.error(error);
    const windows = app.isReady() ? BrowserWindow.getAllWindows().map(geometry) : [];
    const snapshot = windows.length ? { openWindows: windows } : { lastClosedWindow: lastClosedGeometry ?? null };
    console.error(`Renderer geometry: ${JSON.stringify(snapshot)}`);
}
