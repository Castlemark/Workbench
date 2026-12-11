export function createGitPanelRefresh({ read, canRead, apply, onError, onLoading }) {
    let active;
    let timer;
    let generation = 0;

    function invalidate() {
        generation++;
        clearTimeout(timer);
        active = undefined;
        onLoading(false);
    }

    function refresh({ background = false } = {}) {
        if (!canRead({ background })) return Promise.resolve();
        if (active) {
            if (background || !active.background) return active.promise;
            invalidate();
        }
        clearTimeout(timer);
        const current = { generation: ++generation, background };
        const isCurrent = () => current.generation === generation && canRead({ background: false });
        active = current;
        if (!background) onLoading(true);
        current.promise = (async () => {
            let running = false;
            try {
                const snapshot = await read({ background });
                if (!isCurrent()) return;
                apply(snapshot, { background });
                running = snapshot.operation?.state === 'running';
                return snapshot;
            } catch (error) {
                if (isCurrent()) onError(error);
            } finally {
                if (active === current) {
                    active = undefined;
                    if (!background) onLoading(false);
                    if (running && isCurrent()) timer = setTimeout(() => { void refresh(); }, 500);
                }
            }
        })();
        return current.promise;
    }

    return { refresh, invalidate };
}
