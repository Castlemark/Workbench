import test from 'node:test';
import assert from 'node:assert/strict';
import { canUnstage, conflicted, gitFileStatus, staged, unstaged } from '../src/git-status.mjs';

test('Git status labels distinguish index and worktree changes', () => {
    assert.deepEqual(gitFileStatus({ index: 'M', worktree: ' ' }), {
        letter: 'M', color: 'modified', text: 'Modified'
    });
    assert.deepEqual(gitFileStatus({ index: 'M', worktree: 'D' }), {
        letter: 'D', color: 'deleted', text: 'Deleted'
    });
    assert.deepEqual(gitFileStatus({ index: 'M', worktree: 'D' }, 'staged'), {
        letter: 'M', color: 'modified', text: 'Modified'
    });
    assert.equal(gitFileStatus({ index: ' ', worktree: ' ' }), undefined);
});

test('Git status labels preserve special, renamed, and conflicted states', () => {
    assert.deepEqual(gitFileStatus({ kind: 'submodule' }), {
        letter: 'S', color: 'submodule', text: 'Submodule'
    });
    assert.deepEqual(gitFileStatus({ index: '?', worktree: '?' }), {
        letter: 'U', color: 'untracked', text: 'Untracked'
    });
    assert.deepEqual(gitFileStatus({ index: 'R', worktree: ' ' }), {
        letter: 'R', color: 'renamed', text: 'Renamed'
    });
    assert.deepEqual(gitFileStatus({ index: 'C', worktree: ' ' }), {
        letter: 'C', color: 'renamed', text: 'Copied'
    });
    assert.deepEqual(gitFileStatus({ index: 'U', worktree: 'U' }), {
        letter: '!', color: 'conflicting', text: 'Conflicted'
    });
    assert.throws(() => gitFileStatus({ index: 'X', worktree: ' ' }), /Unknown Git status/);
});

test('Git change predicates retain staging and conflict eligibility rules', () => {
    const stagedChange = { index: 'M', worktree: ' ' };
    const unstagedChange = { index: ' ', worktree: 'M' };
    const partiallyStaged = { index: 'M', worktree: 'M' };
    const conflict = { index: 'U', worktree: ' ' };

    assert.equal(staged(stagedChange), true);
    assert.equal(unstaged(stagedChange), false);
    assert.equal(staged(unstagedChange), false);
    assert.equal(unstaged(unstagedChange), true);
    assert.equal(staged(partiallyStaged), true);
    assert.equal(unstaged(partiallyStaged), true);
    assert.equal(canUnstage(partiallyStaged), true);
    assert.equal(conflicted(conflict), true);
    assert.equal(canUnstage(conflict), false);
    assert.equal(staged({ index: '?', worktree: '?' }), false);
});
