export function configureWayfinderRecovery(dialog, work, workflow, actions, showError) {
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
        clear.hidden = true;
        restore.hidden = true;
        result.textContent = '';
        try {
            const inspection = await actions.inspect();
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
                    restore.hidden = true;
                    result.textContent = 'Rejected claim restored.';
                } catch (error) { showError(error.message); }
            };
            clear.onclick = async () => {
                if (!window.confirm('Clear this journal? All recorded files must still match their original contents.')) return;
                try {
                    await actions.clear(journal.fingerprint);
                    clear.hidden = true;
                    result.textContent = `Rolled-back journal cleared.${claimText}`;
                } catch (error) { showError(error.message); }
            };
        } catch (error) { showError(error.message); }
    };
}
