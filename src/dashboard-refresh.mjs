export function createDashboardRefresh({ load, canRefresh, apply, onError }) {
    let generation = 0;
    let pending = false;

    return {
        invalidate() {
            generation += 1;
        },
        async refresh({ onStart, background = false } = {}) {
            if (!canRefresh()) return 'blocked';
            if (pending) return 'pending';
            pending = true;
            const requested = generation;
            const isCurrent = () => requested === generation && canRefresh();
            try {
                onStart?.();
                const snapshot = await load({ background });
                if (!isCurrent()) return 'superseded';
                apply(snapshot);
                return 'refreshed';
            } catch (error) {
                if (!isCurrent()) return 'superseded';
                onError(error);
                return 'failed';
            } finally {
                pending = false;
            }
        }
    };
}
