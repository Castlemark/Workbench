import assert from 'node:assert/strict';
import test from 'node:test';
import { createInputHistory } from '../src/chat-input-history.mjs';

function turn(id, content, data = {}) {
    return { type: 'user.message', id, data: { content, ...data } };
}

test('replay and paging retain the active turn, independent edits and the unsent draft', () => {
    const history = createInputHistory();
    const recent = [turn('2', 'second'), turn('3', 'third')];
    history.replace(recent);
    assert.equal(history.move(true, 'draft'), 'third');
    assert.equal(history.move(true, 'third edit'), 'second');
    history.replace(structuredClone(recent));
    history.prepend([turn('0', 'first'), turn('1', 'second')]);
    assert.equal(history.move(true, 'second edit'), 'first');
    assert.equal(history.move(true, 'first'), undefined);
    assert.equal(history.move(false, 'first'), 'second edit');
    assert.equal(history.move(false, 'second'), 'third edit');
    assert.equal(history.move(false, ''), 'draft');
    assert.equal(history.move(true, 'draft'), 'third edit');
    assert.equal(history.move(true, 'third edit'), 'second');
    history.reset();
    assert.equal(history.move(true, ''), 'third');
});

test('a duplicate split across reconnect pages keeps its edit and cursor', () => {
    const history = createInputHistory();
    const first = turn('1', 'repeat');
    const second = turn('2', 'repeat');
    const last = turn('3', 'last');
    history.replace([first, second, last]);
    assert.equal(history.move(true, 'draft'), 'last');
    assert.equal(history.move(true, 'last'), 'repeat');
    assert.equal(history.move(false, 'edited'), 'last');
    history.replace([second, last]);
    history.prepend([first]);
    assert.equal(history.move(true, 'last'), 'edited');
    history.replace([first, second, last]);
    assert.equal(history.move(false, 'edited'), 'last');
    assert.equal(history.move(false, 'last'), 'draft');
});

test('a reconnect missing the selected page still allows returning to the draft', () => {
    const history = createInputHistory();
    history.append(turn('1', 'earlier'));
    assert.equal(history.move(true, 'unsent'), 'earlier');
    history.replace([turn('2', 'latest')]);
    assert.equal(history.move(false, 'edited'), 'unsent');
    history.prepend([turn('1', 'earlier')]);
    assert.equal(history.move(true, 'unsent'), 'latest');
    assert.equal(history.move(true, 'latest'), 'edited');
});

test('only consecutive turns with matching text and ordered attachments collapse', () => {
    const history = createInputHistory();
    const files = ['a', 'b'];
    history.replace([
        turn('1', 'repeat'), turn('2', 'other'), turn('3', 'repeat', { attachments: files }),
        turn('4', 'repeat', { attachments: [{ id: 'a' }, { id: 'b' }] })
    ]);
    history.append(turn('5', 'repeat', { attachments: ['b', 'a'] }));
    assert.equal(history.move(true, ''), 'repeat');
    assert.equal(history.move(true, 'edited'), 'repeat');
    assert.equal(history.move(true, 'repeat'), 'other');
    assert.equal(history.move(true, 'other'), 'repeat');
    assert.equal(history.move(false, 'repeat'), 'other');
    assert.equal(history.move(false, 'other'), 'repeat');
    assert.equal(history.move(false, 'repeat'), 'edited');
});

test('recall keeps unmarked messages verbatim even when they look like generated prompts', () => {
    const history = createInputHistory();
    const step = 'The user clicked "Plan" in Workbench, which invoked the "plan" skill.\n\nMessage from the user for this step:\n\nMy note';
    const summary = 'Write a short Markdown completion summary for the Workbench workflow "Plan".';
    history.replace([turn('1', step), turn('2', summary), turn('3', 'Resume')]);
    assert.equal(history.move(true, ''), 'Resume');
    assert.equal(history.move(true, 'Resume'), summary);
    assert.equal(history.move(true, summary), step);
});

test('recall includes authored workflow notes but not generated or delegated prompts', () => {
    const history = createInputHistory();
    history.replace([
        turn('1', 'Prompt\n\nMy note', { request: { kind: 'step', title: 'Chart', promptLength: 6, noteLength: 7 } }),
        turn('3', 'Resume', { request: { kind: 'resume' } }), turn('4', 'generated', { request: { kind: 'summary' } }),
        turn('5', 'generated', { request: { kind: 'setup', title: 'Setup' } }),
        turn('6', 'generated', { request: { kind: 'attachments' } }),
        turn('research', 'Research the ticket', { request: { kind: 'wayfinder-research', title: 'Research' } }),
        turn('7', 'task', { parentToolCallId: 'call' }), { ...turn('8', 'task'), agentId: 'child' },
        { type: 'assistant.message', data: { content: 'reply' } }
    ]);
    assert.equal(history.move(true, ''), 'My note');
    assert.equal(history.move(true, 'My note'), undefined);
});
