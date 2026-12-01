const releases = 'https://api.github.com/repos/Castlemark/Workbench/releases';
const releasePage = 'https://github.com/Castlemark/Workbench/releases/tag/';
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function isNewer(candidate, current) {
    const left = stable.exec(candidate)?.slice(1).map(BigInt);
    const right = stable.exec(current)?.slice(1).map(BigInt);
    const difference = left?.findIndex((part, index) => part !== right[index]);
    return difference >= 0 && left[difference] > right[difference];
}

const assets = {
    'win32-x64': version => [`Workbench-Setup-${version}-win-x64.exe`, `Workbench-${version}-win-x64.zip`],
    'darwin-arm64': version => [`Workbench-${version}-mac-arm64.dmg`],
    'linux-x64': version => [`Workbench-${version}-linux-x86_64.AppImage`]
};

export function createDesktopUpdateNotifications({
    version, platform, arch, fetch = globalThis.fetch, openExternal, reportError = console.error
}) {
    const assetNames = assets[`${platform}-${arch}`];
    let state = { status: assetNames && stable.test(version) ? 'idle' : 'unsupported' };
    let launched = false;
    const listeners = new Set();
    const set = next => {
        state = next;
        for (const listener of listeners) listener(next);
    };

    async function check(launch) {
        if (!['idle', 'current', 'check-error'].includes(state.status)) return;
        set({ status: 'checking' });
        try {
            const signal = AbortSignal.timeout(15000);
            let latest = version;
            for (let page = 1; ; page++) {
                const response = await fetch(`${releases}?per_page=100&page=${page}`, { signal });
                if (!response.ok) throw new Error(`Release check failed (${response.status}).`);
                const batch = await response.json();
                if (!Array.isArray(batch)) throw new Error('Invalid release list.');
                for (const release of batch) {
                    if (!release || typeof release.tag_name !== 'string' || typeof release.draft !== 'boolean'
                        || typeof release.prerelease !== 'boolean' || !Array.isArray(release.assets)) {
                        throw new Error('Invalid release metadata.');
                    }
                    if (release.draft || release.prerelease) continue;
                    if (typeof release.published_at !== 'string' || !Number.isFinite(Date.parse(release.published_at))) {
                        throw new Error('Invalid release publication date.');
                    }
                    const tag = release.tag_name;
                    if (!tag.startsWith('v')) continue;
                    const candidate = tag.slice(1);
                    if (isNewer(candidate, latest) && release.assets.some(asset =>
                        asset?.state === 'uploaded' && Number.isSafeInteger(asset.size) && asset.size > 0
                        && assetNames(candidate).includes(asset.name))) {
                        latest = candidate;
                    }
                }
                if (batch.length < 100 || !response.headers.get('link')?.includes('rel="next"')) break;
            }
            set(latest === version ? { status: 'current' } : { status: 'available', version: latest, prompt: launch });
        } catch (error) {
            reportError(error);
            set({ status: launch ? 'idle' : 'check-error' });
        }
    }

    return {
        state: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        launch() {
            if (launched) return;
            launched = true;
            return check(true);
        },
        check: () => check(false),
        dismiss() {
            if (state.prompt) set({ ...state, prompt: false });
        },
        async openRelease() {
            if (state.status !== 'available') return;
            await openExternal(`${releasePage}v${state.version}`);
            if (state.prompt) set({ ...state, prompt: false });
        }
    };
}

export function bindDesktopUpdateNotifications(ipcMain, window, updates, origin) {
    const channel = 'workbench:desktop-update';
    const contents = window.webContents;
    const trusted = frame => {
        try {
            return frame === contents.mainFrame && new URL(frame.url).origin === origin();
        } catch {
            return false;
        }
    };
    const actions = new Map([
        ['check', updates.check], ['open-release', updates.openRelease], ['dismiss', updates.dismiss]
    ]);
    ipcMain.handle(channel, async (event, action) => {
        if (event.sender !== contents || !trusted(event.senderFrame)) return { status: 'unsupported' };
        await actions.get(action)?.();
        return updates.state();
    });
    const unsubscribe = updates.subscribe(state => {
        if (!contents.isDestroyed() && trusted(contents.mainFrame)) contents.send(channel, state);
    });
    window.once('closed', () => {
        unsubscribe();
        ipcMain.removeHandler(channel);
    });
}
