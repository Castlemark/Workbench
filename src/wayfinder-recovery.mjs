const configurations = new WeakMap();

export function configureWayfinderRecovery(dialog, work, workflow, actions, showError) {
    const configuration = {};
    configurations.set(dialog, configuration);
    let request = 0;
    const current = sequence => dialog.open && configurations.get(dialog) === configuration && sequence === request;
    const recovery = dialog.querySelector('#chat-wayfinder-recovery');
    const result = recovery.querySelector('#chat-wayfinder-recovery-result');
    const inspect = recovery.querySelector('#chat-wayfinder-inspect-recovery');
    const clear = recovery.querySelector('#chat-wayfinder-clear-journal');
    const restore = recovery.querySelector('#chat-wayfinder-recover-claim');
    recovery.hidden = workflow.id !== 'wayfinder' || !work.trackerFolder || !actions;
    recovery.open = false;
    result.textContent = '';
    clear.hidden = true;
    restore.hidden = true;
    inspect.onclick = async () => {
        const sequence = ++request;
        clear.hidden = true;
        restore.hidden = true;
        result.textContent = '';
        try {
            const inspection = await actions.inspect();
            if (!current(sequence)) return;
            const { journal, claims } = inspection;
            const claimText = claims.length
                ? ` Claims: ${claims.map(claim => `${claim.source} (owner ${claim.owner}, session ${claim.sessionId})`).join(', ')}.`
                : ' No dashboard claims.';
            result.textContent = (journal.status === 'none' ? 'No recovery journal found.'
                : journal.status === 'rolled-back' ? 'All journaled files match their original contents.'
                : 'Journaled files require manual recovery.')
                + (journal.changes?.length ? ` Files: ${journal.changes.map(change => `${change.source} (${change.state})`).join(', ')}.` : '')
                + claimText;
            clear.hidden = journal.status !== 'rolled-back';
            restore.hidden = !inspection.rejectedClaim;
            restore.onclick = async () => {
                if (!window.confirm('Restore this rejected claim to its original ticket contents?')) return;
                try {
                    await actions.recoverClaim(claims[0].owner);
                    if (!current(sequence)) return;
                    restore.hidden = true;
                    result.textContent = 'Rejected claim restored.';
                } catch (error) { if (current(sequence)) showError(error.message); }
            };
            clear.onclick = async () => {
                if (!window.confirm('Clear this journal? All recorded files must still match their original contents.')) return;
                try {
                    await actions.clear(journal.fingerprint);
                    if (!current(sequence)) return;
                    clear.hidden = true;
                    result.textContent = `Rolled-back journal cleared.${claimText}`;
                } catch (error) { if (current(sequence)) showError(error.message); }
            };
        } catch (error) { if (current(sequence)) showError(error.message); }
    };
}
