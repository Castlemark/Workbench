export function createSessionFeed(token, EventStream = EventSource) {
    let active;

    function close() {
        active?.close();
        active = undefined;
    }

    function connect(sessionId, { onSnapshot, onHistory, onEvent, onError, mode = 'live', timeout }) {
        close();
        const stream = new EventStream(`/api/agent/events?${new URLSearchParams({
            sessionId, token, ...(onHistory ? { history: 'early', page: 'latest' } : {})
        })}`);
        const seen = new Set();
        let initialized = false;
        const timer = timeout && setTimeout(() => fail('Timed out connecting to the session.', true), timeout);
        const handle = {
            close() {
                clearTimeout(timer);
                stream.close();
                if (active === handle) active = undefined;
            }
        };
        active = handle;

        function fail(message, terminal) {
            if (terminal) handle.close();
            onError(message, { initialized, terminal });
        }

        function observe(event) {
            if (event.id && seen.has(event.id)) return;
            if (event.id) seen.add(event.id);
            onEvent?.(event);
        }

        stream.onmessage = message => {
            if (active !== handle) return;
            let event;
            try {
                event = JSON.parse(message.data);
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
                fail('Workbench received an invalid session update.', true);
                return;
            }
            if (event.type === 'workbench.error') {
                fail(event.data.message, true);
            } else if (event.type === 'workbench.history') {
                if (!initialized) onHistory?.(event);
            } else if (event.type === 'workbench.snapshot') {
                clearTimeout(timer);
                const replay = render => event.data.events.forEach(render);
                if (mode === 'observe') {
                    if (initialized) replay(observe);
                    else replay(past => { if (past.id) seen.add(past.id); });
                }
                initialized = true;
                if (mode === 'preview') handle.close();
                onSnapshot?.(event, replay);
            } else if (mode === 'live') {
                onEvent(event);
            } else if (mode === 'observe' && initialized) {
                observe(event);
            }
        };
        stream.onerror = () => {
            if (active === handle) fail('Lost connection to the session.', !initialized || stream.readyState === EventStream.CLOSED);
        };
        return handle;
    }

    return { connect, close };
}

const rejectedDelivery = new Set([
    'INVALID_INPUT', 'SESSION_UNAVAILABLE', 'AGENT_UNAVAILABLE', 'SESSION_BUSY', 'SKILL_UNAVAILABLE', 'COMMAND_UNAVAILABLE',
    'PERMISSION_MODE_REJECTED'
]);

export function createChatSession(token, onChange, EventStream) {
    const feed = createSessionFeed(token, EventStream);
    const pending = new Map();
    let loading = false;
    let hasSnapshot = false;
    let submission;
    let recovery;
    let scope = Symbol();

    function setLoading(value) {
        loading = value;
        onChange();
    }

    function disconnect() {
        feed.close();
        hasSnapshot = false;
        setLoading(false);
    }

    function acknowledge(id, delivered = true) {
        const message = pending.get(id);
        if (!message) return;
        pending.delete(id);
        message.bubble.remove();
        if (delivered) message.clearDraft?.();
    }

    function trackPending(id, message) {
        pending.set(id, message);
    }

    return {
        get loading() { return loading; },
        get hasSnapshot() { return hasSnapshot; },
        get submitting() { return Boolean(submission); },
        get resuming() { return submission?.resume ?? false; },
        get deliveryUncertain() { return Boolean(recovery); },
        reset() {
            scope = Symbol();
            submission = recovery = undefined;
            pending.clear();
            feed.close();
            loading = hasSnapshot = false;
        },
        disconnect,
        setLoading,
        connect(id, { mode, onEvent, onHistory, onSnapshot, onError }) {
            hasSnapshot = false;
            setLoading(true);
            feed.connect(id, {
                mode, onEvent, onHistory,
                onSnapshot(event, replay) {
                    hasSnapshot = mode === 'live';
                    onSnapshot(event, replay);
                    setLoading(false);
                },
                onError(message, { terminal }) {
                    hasSnapshot = false;
                    setLoading(!terminal);
                    onError(message, { terminal });
                }
            });
        },
        beginSubmission(resume = false) {
            const ticket = { resume };
            submission = ticket;
            onChange();
            return ticket;
        },
        endSubmission(ticket) {
            if (submission !== ticket) return;
            submission = undefined;
            onChange();
        },
        requireRecovery(check) {
            recovery = check;
        },
        async recover() {
            const check = recovery;
            const expected = scope;
            const result = await check();
            if (scope !== expected || recovery !== check) return;
            recovery = undefined;
            return result;
        },
        replayPending: render => pending.forEach(render),
        trackPending,
        acknowledge,
        async deliver(id, message, send) {
            const expected = scope;
            trackPending(id, message);
            try {
                await send();
                if (scope === expected && pending.has(id)) {
                    const clearDraft = message.clearDraft;
                    message.clearDraft = undefined;
                    clearDraft();
                    return { state: 'sent' };
                }
            } catch (error) {
                if (scope !== expected || !pending.has(id)) return;
                if (rejectedDelivery.has(error.code)) {
                    acknowledge(id, false);
                    return { state: 'rejected', error };
                }
                return { state: 'uncertain', error };
            }
        }
    };
}
