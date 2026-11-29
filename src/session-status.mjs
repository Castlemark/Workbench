export function sessionTurnStatus(status, eventType) {
    switch (eventType) {
        case 'assistant.turn_start': return 'busy';
        case 'abort': return 'stopped';
        case 'session.idle': return status === 'stopped' ? status : 'idle';
        default: return status;
    }
}

export function sessionFinishPanel({ status, ready, canComplete }) {
    if (!ready) return null;
    if (status === 'stopped') return 'continue';
    return status === 'idle' && canComplete ? 'complete' : null;
}
