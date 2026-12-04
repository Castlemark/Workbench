import { requireValue } from './errors.mjs';

export function createPrerequisiteDownload({ action } = {}, perform, { signal: parent, onProgress } = {}) {
    const label = action === 'build' ? 'Build' : action === 'restore' ? 'Restore' : 'Download';
    const controller = new AbortController();
    const { signal } = controller;
    const { promise, resolve } = Promise.withResolvers();
    let answered = false;
    let phase;
    let outcome = 'failed';
    function cancel() {
        controller.abort();
        resolve('cancel');
    }
    parent?.addEventListener('abort', cancel, { once: true });
    if (parent?.aborted) cancel();
    const completion = (async () => {
        try {
            const decision = await promise;
            signal.throwIfAborted();
            if (decision === 'decline') {
                outcome = 'declined';
                throw new Error(`${label} declined.`);
            }
            const verified = await perform({
                signal,
                progress(next) {
                    signal.throwIfAborted();
                    if (next === phase) return;
                    phase = next;
                    onProgress?.(phase);
                }
            });
            signal.throwIfAborted();
            outcome = 'ready';
            return verified;
        } catch (error) {
            if (signal.aborted) {
                outcome = 'cancelled';
                if (error.code === 'BUILD_CLEANUP_UNCONFIRMED')
                    throw new Error(`${label} cancelled. ${error.message}`);
                throw new Error(`${label} cancelled.`);
            }
            throw error;
        } finally {
            parent?.removeEventListener('abort', cancel);
        }
    })();
    return {
        completion, cancel,
        get outcome() { return outcome; },
        answer(decision) {
            requireValue(decision === 'cancel' || (!signal.aborted && !answered && ['approve', 'decline'].includes(decision)),
                'Choose Approve, Decline, or Cancel for this request.');
            if (decision === 'cancel') cancel();
            else {
                answered = true;
                resolve(decision);
            }
        }
    };
}
