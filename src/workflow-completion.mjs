export function createWorkflowCompletion({ isCompleted, hasBranch, finish, deliver }) {
    const afterFinish = hasBranch ? 'commit' : 'delivery';
    let remaining = isCompleted() ? afterFinish : 'finish';
    let running = false;

    return {
        get phase() { return remaining; },
        async run(method, progress) {
            if (running) throw new Error('Workflow completion is already running.');
            running = true;
            try {
                if (remaining === 'finish') {
                    if (!isCompleted()) await finish();
                    remaining = afterFinish;
                }
                if (remaining === 'commit') {
                    progress('commit');
                    await deliver('commit');
                    remaining = 'delivery';
                }
                if (method) {
                    progress(method);
                    return { status: 'delivered', result: await deliver(method) };
                }
                return { status: 'complete', recordsCommitted: hasBranch };
            } catch (error) {
                return { status: 'failed', phase: remaining, error };
            } finally {
                running = false;
            }
        }
    };
}
