const conflictPairs = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

export function gitFileStatus(file, side) {
    const index = file.index ?? ' ';
    const worktree = file.worktree ?? ' ';
    const pair = index + worktree;
    if (!side && file.kind === 'submodule') return { letter: 'S', color: 'submodule', text: 'Submodule' };
    if (conflictPairs.has(pair)) return { letter: '!', color: 'conflicting', text: 'Conflicted' };
    if (pair === '??') return { letter: 'U', color: 'untracked', text: 'Untracked' };
    const code = side === 'staged' ? index : side === 'unstaged' ? worktree
        : worktree !== ' ' ? worktree : index;
    const statuses = {
        M: ['modified', 'Modified'], A: ['added', 'Added'], D: ['deleted', 'Deleted'],
        R: ['renamed', 'Renamed'], C: ['renamed', 'Copied'], T: ['modified', 'Type changed']
    };
    if (code === ' ' || !code) return undefined;
    const status = statuses[code];
    if (!status) throw new Error(`Unknown Git status: ${pair}`);
    return { letter: code, color: status[0], text: status[1] };
}

export function conflicted(change) {
    return change.index === 'U' || change.worktree === 'U'
        || ['AA', 'DD'].includes(change.index + change.worktree);
}

export function staged(change) {
    return ![' ', '?'].includes(change.index);
}

export function canUnstage(change) {
    return staged(change) && !conflicted(change);
}

export function unstaged(change) {
    return change.worktree !== ' ';
}
