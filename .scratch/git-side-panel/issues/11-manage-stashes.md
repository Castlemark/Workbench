# 11: Manage stashes

Status: ready-for-agent
Blocked by: 09

**What to build:** A user can set aside pending changes, inspect a stash and restore or deliberately remove it.

- [ ] Create a stash with a message and optional untracked files; show and inspect stash entries and changes. Apply or pop with the option to restore the index; create a branch from a stash and drop a stash.
- [ ] Confirm operations that remove saved stash state, including pop and branch-from-stash where removal can occur, with repository, exact target and consequences. Do not silently discard stash state; revalidate stale selectors.
- [ ] Reuse conflict recovery and show actual Git state when apply, pop or branch creation conflicts. Do not claim a stash was removed or restored without verifying the result; retain operation outcomes after panel closure.
- [ ] Test real stash contents, index restoration, untracked inclusion, stale selection, conflicts and failed/partial operations through authenticated server and renderer seams in the [approved spec](../spec.md).
