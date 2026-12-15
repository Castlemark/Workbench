/** @param {string} status @param {string} eventType */
export function sessionTurnStatus(status, eventType) {
    switch (eventType) {
        case 'assistant.turn_start': return 'busy';
        case 'abort': return 'stopped';
        case 'session.idle': return status === 'stopped' ? status : 'idle';
        default: return status;
    }
}

/** @typedef {{id?: string, type: string, agentId?: string, data?: {cancelled?: boolean, parentToolCallId?: string}}} SavedEvent */

/**
 * @template {SavedEvent} Event
 * @param {Iterable<Event>} events
 * @param {(event: Event, previousStatus: string) => void} [onEvent]
 */
export function replaySavedTurns(events, onEvent) {
    let status = 'idle';
    let turnEnded = false;
    let delegatesCancelled = false;
    /** @type {string | undefined} */
    let startId;
    /** @type {Set<string>} */
    const seen = new Set();
    for (const event of events) {
        const { id, type, data } = event;
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        const previousStatus = status;
        if (type === 'subagent.completed' && data?.cancelled && turnEnded) delegatesCancelled = true;
        if (!event.agentId && !data?.parentToolCallId) {
            if (type === 'assistant.turn_start' || type === 'session.shutdown') {
                // Shutdown can end the owning turn before it cancels its delegates.
                if (type === 'session.shutdown' && delegatesCancelled) status = 'stopped';
                turnEnded = delegatesCancelled = false;
                startId = type === 'assistant.turn_start' ? id : undefined;
            } else if (type === 'assistant.turn_end') {
                turnEnded = true;
                startId = undefined;
            } else if (type === 'session.idle' || type === 'abort') {
                startId = undefined;
            }
            status = sessionTurnStatus(status, type);
        }
        onEvent?.(event, previousStatus);
    }
    return { status, startId, seen };
}

/** @param {{status: string, ready: boolean, canComplete: boolean}} state */
export function sessionFinishPanel({ status, ready, canComplete }) {
    if (!ready) return null;
    if (status === 'stopped') return 'continue';
    return status === 'idle' && canComplete ? 'complete' : null;
}
