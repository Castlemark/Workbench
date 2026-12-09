# 11: Manage stashes

Status: resolved
Blocked by: 09

**What to build:** A user can set aside pending changes, inspect a stash and restore or deliberately remove it.

- [x] Create a stash with a message and optional untracked files; show and inspect stash entries and changes. Apply or pop with the option to restore the index; create a branch from a stash and drop a stash.
- [x] Confirm operations that remove saved stash state, including pop and branch-from-stash where removal can occur, with repository, exact target and consequences. Do not silently discard stash state; revalidate stale selectors.
- [x] Reuse conflict recovery and show actual Git state when apply, pop or branch creation conflicts. Do not claim a stash was removed or restored without verifying the result; retain operation outcomes after panel closure.
- [x] Test real stash contents, index restoration, untracked inclusion, stale selection, conflicts and failed/partial operations through authenticated server and renderer seams in the [approved spec](../spec.md).

## Answer

- `501ac76` implements the shared Git panel flow; `ca4f79a` addresses review findings. The pinned [Git Graph stash menus](https://github.com/mhutchie/vscode-git-graph/blob/881a9e613045bacbbadf8940f6b6c5b8bd699335/web/main.ts) informed the options. Creation lives in Changes; actions and saved working, index, and untracked content are available from History.
- Pop and branch-from-stash apply the confirmed object ID and recheck the stash list immediately before removal. Branch creation uses a checkout that refuses ignored-file overwrites. Failed restores retain the stash; a newly created branch can remain after a partial restore. Stash conflicts appear in Changes without Continue or Abort commands that Git does not provide.
- The repository lease serializes Workbench actions, not external Git writers. Git's ordinal deletion does not support an atomic expected-entry check; avoid concurrent external stash updates during removal.
- Four authenticated real-Git cases passed. Desktop and side-tab action journeys passed, covering cancellation and failed-result feedback. Full Node suite: 531 passed, 4 skipped. Type/configuration and whitespace checks passed. Logs: `ticket-11-final-node.log` and `ticket-11-renderer.log` under `C:\Users\Marc\.copilot\session-state\7b1ad234-17d4-44b8-bcc0-ae6cfd9313af\files`.
