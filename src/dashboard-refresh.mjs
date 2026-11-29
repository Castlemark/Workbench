export function createDashboardRefresh({ load, canRefresh, apply, onError }) {
    let generation = 0;
    let pending = false;

    return {
        invalidate() {
            generation += 1;
        },
        async refresh() {
            if (pending || !canRefresh()) return;
            pending = true;
            const requested = generation;
            const isCurrent = () => requested === generation && canRefresh();
            try {
                const snapshot = await load();
                if (isCurrent()) apply(snapshot);
            } catch (error) {
                if (isCurrent()) onError(error);
            } finally {
                pending = false;
            }
        }
    };
}
