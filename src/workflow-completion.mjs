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

export function createRoadmapReview({ dialog, enabled, propose, save }) {
    const option = dialog.querySelector('#finish-roadmap-option');
    const toggle = dialog.querySelector('#finish-roadmap-toggle');
    const review = dialog.querySelector('#finish-roadmap-review');
    const entries = dialog.querySelector('#finish-roadmap-entries');
    const description = dialog.querySelector('#complete-workflow-description');
    const finishOnly = dialog.querySelector('#finish-workflow-only');
    const finishAndDeliver = dialog.querySelector('#finish-and-deliver');
    let phase = 'optional';
    let reviewedMethod;

    option.hidden = !enabled;
    toggle.checked = false;
    review.hidden = true;
    entries.value = '';

    return {
        get phase() { return phase; },
        prepare(selected, onPending) {
            if (!toggle.checked) return { ready: true, method: selected };
            if (phase === 'saved') return { ready: true, method: reviewedMethod };
            onPending();
            return (async () => {
                if (phase === 'optional') {
                    description.textContent = 'Generating roadmap entries from the last agent session...';
                    const proposal = await propose();
                    reviewedMethod = selected;
                    phase = 'review';
                    entries.value = proposal.entries;
                    option.hidden = true;
                    review.hidden = false;
                    description.textContent = 'Review the proposed entries. Approving them commits the entire roadmap before finishing.';
                    finishOnly.hidden = false;
                    finishOnly.textContent = selected ? 'Add entries and deliver' : 'Add entries and finish';
                    finishAndDeliver.hidden = true;
                    entries.focus();
                    return { ready: false };
                }
                description.textContent = 'Adding and committing roadmap entries...';
                await save(entries.value);
                phase = 'saved';
                review.hidden = true;
                return { ready: true, method: reviewedMethod };
            })();
        }
    };
}
