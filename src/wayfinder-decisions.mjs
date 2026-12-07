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
