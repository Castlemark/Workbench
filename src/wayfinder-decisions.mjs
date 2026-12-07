import { requireValue } from './errors.mjs';

export function recordDecisionResult(state, sessionId, input) {
    const matches = state.items.filter(work => work.workflow === 'wayfinder' && work.currentStepId === 'one'
        && work.wayfinderClaim?.sessionId === sessionId && ['sending', 'awaiting-confirmation'].includes(work.status));
    const parallelMatches = state.items.filter(work => work.workflow === 'wayfinder' && work.currentStepId === 'parallel'
        && work.wayfinderParallelClaims?.some(claim => claim.sessionId === sessionId)
        && ['sending', 'awaiting-confirmation'].includes(work.status));
    requireValue(matches.length + parallelMatches.length === 1, 'No active decision claim belongs to this session.', 'INVALID_STEP');
    if (parallelMatches.length) {
        const work = parallelMatches[0];
        const source = input.ticketSource
            ?? (work.wayfinderParallelClaims.length === 1 ? work.wayfinderParallelClaims[0].source : undefined);
        requireValue(source, 'A ticketSource is required for a parallel decision result.', 'INVALID_INPUT');
        requireValue(work.wayfinderParallelClaims.some(claim => claim.source === source && claim.sessionId === sessionId),
            'The result ticket is not claimed by this parallel session.', 'INVALID_TICKET');
        requireValue(!work.wayfinderParallelResults[source], 'A decision result is already awaiting user confirmation for this ticket.', 'INVALID_STEP');
        work.wayfinderParallelResults[source] = input;
        return { status: 'awaiting-user-confirmation', ticketSource: source };
    }
    const work = matches[0];
    requireValue(!work.wayfinderResult, 'A decision result is already awaiting user confirmation.', 'INVALID_STEP');
    work.wayfinderResult = input;
    return { status: 'awaiting-user-confirmation', ticketSource: work.wayfinderClaim.source };
}

export function recordDecisionSessionEvent(work, sessionId, event) {
    const claim = work?.wayfinderParallelClaims?.find(item => item.sessionId === sessionId);
    if (!claim || !['pending', 'running'].includes(claim.status)) return false;
    if (event.type === 'session.idle') {
        claim.status = work.wayfinderParallelResults?.[claim.source] ? 'completed' : 'failed';
        if (claim.status === 'failed') claim.error = 'Session finished without submitting a decision result.';
    } else {
        claim.status = event.type === 'abort' ? 'interrupted' : 'failed';
        claim.error = String(event.data?.message || event.type).slice(0, 4000);
    }
    return true;
}

export function createDecisionLifecycle({ scan, resolve, commit, commitDecision, clearJournal }) {
    return {
        async integrateParallel(state, work, project) {
            const failures = [...(work.wayfinderParallelFailures ?? [])];
            const commitWarnings = [];
            for (const claim of [...work.wayfinderParallelClaims]) {
                const result = work.wayfinderParallelResults?.[claim.source];
                if (!result || claim.status !== 'completed') {
                    failures.push({ source: claim.source, message: claim.error || 'Decision did not complete successfully.' });
                    continue;
                }
                let saved;
                try {
                    const current = (await scan()).find(candidate => candidate.folder === project.folder
                        && candidate.workflow === 'wayfinder');
                    requireValue(current, 'The Wayfinder tracker changed during the parallel save.', 'TRACKER_CONFLICT');
                    saved = await resolve(current, claim, result);
                } catch (error) {
                    failures.push({ source: claim.source, message: String(error?.message || error).slice(0, 4000) });
                    break;
                }
                work.wayfinderParallelClaims = work.wayfinderParallelClaims.filter(item => item.source !== claim.source);
                delete work.wayfinderParallelResults[claim.source];
                await commit(state);
                const warning = await commitDecision(work, saved);
                if (warning) {
                    commitWarnings.push(warning);
                    work.error = commitWarnings.join(' ').slice(0, 2000);
                    await commit(state);
                }
                await clearJournal(project.folder);
            }
            return { failures, commitWarnings };
        }
    };
}

export function trackDecisionEvents(record, reportError) {
    const pending = new Map();
    const running = new Set();
    async function flush(sessionId) {
        if (running.has(sessionId)) return;
        running.add(sessionId);
        try {
            while (pending.has(sessionId)) {
                const queue = pending.get(sessionId);
                const entry = queue[0];
                try {
                    await record(sessionId, entry.event);
                    queue.shift();
                    if (!queue.length) pending.delete(sessionId);
                } catch (error) {
                    entry.error = String(error?.message || error);
                    reportError(new Error(`Could not save Wayfinder session ${sessionId}: ${entry.error}`, { cause: error }));
                    return;
                }
            }
        } finally {
            running.delete(sessionId);
        }
    }
    return {
        observe(sessionId, event) {
            if (!pending.has(sessionId)) pending.set(sessionId, []);
            pending.get(sessionId).push({ event });
            void flush(sessionId);
        },
        async retry() {
            await Promise.all([...pending].filter(([, queue]) => queue[0].error).map(([id]) => flush(id)));
        },
        warning(work) {
            const claim = work.wayfinderParallelClaims?.find(item => pending.get(item.sessionId)?.[0].error);
            return claim ? `Could not save decision activity for ${claim.source}: ${pending.get(claim.sessionId)[0].error}. Work remains unfinished; refresh to retry.` : null;
        }
    };
}
