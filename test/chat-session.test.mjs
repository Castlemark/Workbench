import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatSession, createSessionFeed } from '../src/chat-session.mjs';

class EventStream {
    static CLOSED = 2;
    static current;

    constructor(url) {
        this.url = url;
        EventStream.current = this;
    }

    send(event) {
        this.onmessage({ data: JSON.stringify(event) });
    }

    close() {
        this.closed = true;
    }
}

const row = id => ({ type: 'user.message', id, data: { content: id, clientTurnId: id } });
const snapshot = (...events) => ({ type: 'workbench.snapshot', data: { events } });

test('a summary observer ignores earlier history and fills a reconnect gap without duplicating live events', () => {
    const feed = createSessionFeed('token', EventStream);
    const received = [];
    feed.connect('summary-session', { mode: 'observe', onEvent: event => received.push(event.id), onError: assert.fail });
    const stream = EventStream.current;
    stream.send(snapshot(row('previous')));
    stream.send(row('live'));
    stream.send(snapshot(row('previous'), row('live'), row('missed')));
    stream.send(row('missed'));
    stream.send(row('last'));
    feed.close();
    stream.send(row('late'));
    assert.deepEqual(received, ['live', 'missed', 'last']);
    assert.equal(stream.closed, true);
});

test('a history preview replays one snapshot, ignores live events, and closes its stream', () => {
    const feed = createSessionFeed('token', EventStream);
    const received = [];
    feed.connect('previous-session', {
        mode: 'preview', onSnapshot: (_, replay) => replay(event => received.push(event.id)),
        onEvent: assert.fail, onError: assert.fail
    });
    const stream = EventStream.current;
    stream.send(row('unrelated'));
    stream.send(snapshot(row('previous')));
    stream.send(row('late'));
    assert.equal(stream.closed, true);
    assert.deepEqual(received, ['previous']);
});

test('a reconnect transcript confirms an uncertain delivery and clears its draft once', async () => {
    const renders = [];
    const failures = [];
    const session = createChatSession('token', () => {}, EventStream);
    session.connect('active', {
        mode: 'live', onEvent: session.observeTranscript,
        onSnapshot(_, replay) {
            replay(session.observeTranscript);
            session.replayPending(() => renders.push('pending'));
        },
        onError: (_, status) => failures.push(status)
    });
    const stream = EventStream.current;
    stream.send(snapshot());
    const updates = [];
    const delivery = await session.deliver('turn', {
        remove: () => updates.push('removed'),
        clearDraft: () => updates.push('cleared')
    }, async () => { throw new Error('Connection interrupted'); });
    assert.equal(delivery.state, 'uncertain');
    stream.send({ ...row('delegated'), agentId: 'child', data: { clientTurnId: 'turn' } });
    assert.deepEqual(updates, [], 'A delegated message cannot confirm the parent delivery');
    stream.onerror();
    assert.equal(session.loading, true);
    assert.equal(session.hasSnapshot, false);
    assert.deepEqual(failures, [{ terminal: false }]);
    stream.send(snapshot(row('turn')));
    assert.equal(session.loading, false);
    assert.equal(session.hasSnapshot, true);
    stream.send(row('turn'));
    assert.deepEqual(updates, ['removed', 'cleared']);
    assert.deepEqual(renders, []);
});

test('closing a chat ignores recovery and send results from the previous draft', async () => {
    const session = createChatSession('token', () => {}, EventStream);
    const result = Promise.withResolvers();
    let published = false;
    session.requireRecovery(async isCurrent => {
        const found = await result.promise;
        if (isCurrent()) published = true;
        return found;
    }, assert.fail, assert.fail);
    const recovery = session.recover();
    assert.equal(session.recover(), recovery, 'Repeated checks share the outstanding lookup');
    await Promise.resolve();
    const send = session.submit(false, () =>
        session.deliver('turn', { remove: assert.fail, clearDraft: assert.fail }, () => result.promise));
    session.reset();
    const next = Promise.withResolvers();
    const current = session.submit(false, () => next.promise);
    result.resolve({ sessionId: 'old' });
    assert.equal(await recovery, undefined);
    assert.equal(published, false, 'A stale lookup cannot publish its dashboard snapshot');
    assert.equal(await send, undefined);
    assert.equal(session.submitting, true);
    next.resolve();
    await current;
    assert.equal(session.submitting, false);
});

test('conversation recovery retries only the operation that failed and never sends again', async () => {
    const calls = [];
    const session = createChatSession('token', () => {}, EventStream);
    const fail = code => Object.assign(new Error(code), { code });
    const links = [fail('STORAGE_BUSY'), {}, fail('NETWORK_ERROR'), { sessionId: 'original' }];
    await session.openConversation({
        async lookup() {
            calls.push('lookup');
            const result = links.shift();
            if (result instanceof Error) throw result;
            return result;
        },
        attach(id) {
            calls.push(`attach:${id}`);
            session.connect(id, { mode: 'live', onError() {} });
        },
        restart: id => calls.push(`restart:${id}`),
        render() {}
    });
    await session.retryConversation();
    await session.deliver('turn', {
        remove: () => calls.push('remove'), clearDraft: assert.fail
    }, async () => {
        calls.push('send');
        throw fail('NETWORK_ERROR');
    }, { onFailure: result => assert.equal(result.state, 'uncertain') });
    await session.retryConversation();
    EventStream.current.onerror();
    await session.retryConversation();
    session.dismissUnconfirmedTurn('turn');
    await session.restartConversation();
    assert.deepEqual(calls, ['lookup', 'lookup', 'send', 'lookup', 'lookup', 'attach:original',
        'attach:original', 'remove', 'restart:original']);
    assert.equal(session.linkedSessionId, undefined);
});
