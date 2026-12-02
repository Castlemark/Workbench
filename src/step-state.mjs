// A delivery attempt exists, even if the agent has not acknowledged it.
export function hasStepDelivery(status) {
    return status === 'awaiting-confirmation' || isStepDeliveryUncertain(status);
}

export function isStepDeliveryUncertain(status) {
    return status === 'sending' || status === 'delivery-uncertain';
}

export function needsDeliveryVerification(status) {
    return status === 'sending';
}

export function isStepDeliveryRejected(code) {
    return ['INVALID_INPUT', 'AGENT_UNAVAILABLE', 'SESSION_UNAVAILABLE', 'SKILL_UNAVAILABLE', 'SESSION_BUSY', 'PERMISSION_MODE_REJECTED'].includes(code);
}

export function restorableChat(work) {
    const restore = work?.chatRestore;
    if (!restore || work.closed || work.currentStepId === null || !work.sessionId || work.sessionId !== restore.sessionId) return undefined;
    if (work.status === 'choosing') {
        return work.currentStepId === restore.stepId && !work.pendingOutcome?.inferred ? restore : undefined;
    }
    return work.status === 'ready' && work.history.at(-1)?.stepId === restore.stepId ? restore : undefined;
}
