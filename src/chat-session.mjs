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
    let conversation;
    let conversationAdapter;

    function setConversation(next, feedback = {}) {
        conversation = next;
        const { phase, sessionId, turnId, error } = next;
        const retry = phase === 'lookup-failed' ? 'lookup' : phase === 'check-turn-failed' ? 'check'
            : phase === 'connection-failed' ? 'connect' : undefined;
        const status = feedback.attaching || phase === 'looking-up' ? 'loading'
            : phase === 'lookup-failed' ? 'retry-open'
            : ['connection-failed', 'unavailable'].includes(phase) ? 'unavailable'
            : phase === 'draft' ? 'idle' : undefined;
        conversationAdapter.render({
            status, lookupError: retry === 'lookup' ? error : undefined, retry,
            turnId, turnAction: turnId && phase !== 'restarting' ? retry === 'check' ? 'check' : sessionId ? 'dismiss' : undefined : undefined,
            ...feedback
        });
    }

    function attachConversation(sessionId, turnId, feedback) {
        setConversation({ phase: 'linked', sessionId, turnId }, { ...feedback, attaching: true });
        conversationAdapter.attach(sessionId);
    }

    async function lookupConversation({ checkingTurn = false, turnId } = {}) {
        const expected = scope;
        setConversation({ phase: checkingTurn ? 'checking-turn' : 'looking-up', turnId });
        let link;
        try {
            link = await conversationAdapter.lookup();
        } catch (error) {
            if (scope !== expected) return;
            const retryable = ['STORAGE_BUSY', 'NETWORK_ERROR'].includes(error.code);
            setConversation({
                phase: checkingTurn ? 'check-turn-failed' : retryable ? 'lookup-failed' : 'unavailable',
                turnId, error
            }, checkingTurn || !retryable ? { error: error.message } : undefined);
            return;
        }
        if (scope !== expected) return;
        if (link.sessionId) {
            attachConversation(link.sessionId, turnId, turnId ? { error: null } : undefined);
        } else {
            if (turnId) acknowledge(turnId, false);
            setConversation({ phase: 'draft' }, turnId ? { error: 'The conversation has not started. Try sending again.' } : undefined);
        }
    }

    function resetActivity() {
        scope = Symbol();
        submission = recovery = undefined;
        pending.clear();
        feed.close();
        loading = hasSnapshot = false;
    }

    function conversationDisconnected() {
        if (conversation.phase === 'linked') {
            setConversation({ ...conversation, phase: 'connection-failed' });
        } else if (conversation.phase === 'restarting') {
            conversation = { ...conversation, resumePhase: 'connection-failed' };
        }
    }

    function setLoading(value) {
        loading = value;
        onChange();
    }

    function disconnect() {
        feed.close();
        hasSnapshot = false;
        setLoading(false);
    }

    function clearPendingDraft(message) {
        const clear = message.clearDraft;
        message.clearDraft = undefined;
        clear?.();
    }

    function acknowledge(id, delivered = true) {
        const message = pending.get(id);
        if (!message) return;
        pending.delete(id);
        message.remove();
        if (delivered) clearPendingDraft(message);
        if (conversation?.sessionId && conversation.turnId === id) {
            conversation = { ...conversation, turnId: undefined };
            onChange();
        }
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
        get linkedSessionId() { return conversation?.sessionId; },
        get conversationReady() {
            if (!conversation) return false;
            return conversation.sessionId ? conversation.phase !== 'restarting' && hasSnapshot
                : conversation.phase === 'draft' && !submission;
        },
        get conversationBlocked() {
            return Boolean(conversation?.turnId || ['checking-turn', 'check-turn-failed'].includes(conversation?.phase));
        },
        get canRestartConversation() {
            return Boolean(conversation?.sessionId && conversation.phase !== 'restarting' && !loading && !submission);
        },
        reset() {
            resetActivity();
            conversation = conversationAdapter = undefined;
        },
        openConversation(adapter) {
            conversationAdapter = adapter;
            return lookupConversation();
        },
        retryConversation() {
            if (conversation.phase === 'lookup-failed') return lookupConversation();
            if (conversation.phase === 'check-turn-failed') return lookupConversation({ checkingTurn: true, turnId: conversation.turnId });
            if (conversation.phase === 'connection-failed') {
                attachConversation(conversation.sessionId, conversation.turnId, { error: null });
            }
        },
        dismissUnconfirmedTurn(id) {
            if (conversation?.sessionId && conversation.turnId === id) acknowledge(id, false);
        },
        async restartConversation() {
            const expected = scope;
            const { phase, sessionId, turnId } = conversation;
            setConversation({ phase: 'restarting', resumePhase: phase, sessionId, turnId });
            try {
                await conversationAdapter.restart(sessionId);
            } catch (error) {
                if (scope === expected) {
                    setConversation({ phase: conversation.resumePhase, sessionId, turnId: conversation.turnId }, { error: error.message });
                }
                return;
            }
            if (scope !== expected) return;
            resetActivity();
            setConversation({ phase: 'draft' }, { restarted: true, error: null });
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
                    if (terminal && conversation && conversation.sessionId === id) conversationDisconnected();
                    onError(message, { terminal });
                }
            });
        },
        async submit(resume, perform) {
            const ticket = { resume };
            submission = ticket;
            onChange();
            try {
                return await perform();
            } finally {
                if (submission === ticket) {
                    submission = undefined;
                    onChange();
                }
            }
        },
        requireRecovery(check, recovered, failed) {
            recovery = { check, recovered, failed };
        },
        recover() {
            const attempt = recovery;
            if (!attempt) return;
            attempt.running ??= Promise.resolve().then(async () => {
                if (recovery !== attempt) return;
                let result;
                try {
                    result = await attempt.check(() => recovery === attempt);
                } catch (error) {
                    if (recovery !== attempt) return;
                    if (!attempt.failed) throw error;
                    attempt.failed(error);
                    return;
                }
                if (recovery !== attempt) return;
                recovery = undefined;
                attempt.recovered?.(result);
                return result;
            }).finally(() => { attempt.running = undefined; });
            return attempt.running;
        },
        replayPending(render, { unconfirmedOnly = false } = {}) {
            if (unconfirmedOnly) {
                const message = pending.get(conversation?.turnId);
                if (message) render(message, conversation.turnId);
            } else pending.forEach(render);
        },
        trackPending,
        acknowledge,
        observeTranscript(event) {
            if (event.type === 'user.message' && !event.agentId && !event.data?.parentToolCallId) {
                acknowledge(event.data?.clientTurnId);
            }
        },
        async deliver(id, message, send, firstTurn) {
            const expected = scope;
            trackPending(id, message);
            let result;
            try {
                result = await send();
            } catch (error) {
                if (scope !== expected || !pending.has(id)) return;
                const rejected = rejectedDelivery.has(error.code);
                if (rejected) acknowledge(id, false);
                const delivery = { state: rejected ? 'rejected' : 'uncertain', error };
                if (!firstTurn) return delivery;
                firstTurn.onFailure(delivery);
                await lookupConversation({ checkingTurn: true, turnId: rejected ? undefined : id });
                return;
            }
            if (scope !== expected) return;
            if (firstTurn) attachConversation(result.sessionId);
            if (pending.has(id)) {
                clearPendingDraft(message);
                return { state: 'sent' };
            }
        }
    };
}
