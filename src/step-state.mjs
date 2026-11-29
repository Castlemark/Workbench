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
    return ['INVALID_INPUT', 'AGENT_UNAVAILABLE', 'SESSION_UNAVAILABLE', 'SKILL_UNAVAILABLE', 'SESSION_BUSY'].includes(code);
}
