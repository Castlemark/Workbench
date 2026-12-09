# 10: Rebase, drop and reset history

Status: resolved
Blocked by: 09

**What to build:** A user can deliberately rebase or reset a branch and drop a commit, with clear control over history rewriting.

- [x] Rebase the current branch onto a selected branch or commit, including interactive rebase plans and the pinned reference's ignore-date option. Obtain all required plan and message input explicitly without an embedded terminal or invisible editor.
- [x] Drop a selected commit and reset the current branch to a branch or commit with soft, mixed and hard modes. Explain effects on commits, index and working files; require confirmation identifying repository, target and consequences.
- [x] Reuse conflict state and valid Continue/Abort/Skip recovery, preserve operation state across closure and reopen, reject stale targets and coordinate with known Workbench and linked-worktree operations.
- [x] Never automatically stash, clean or rewrite unrelated work; surface Git refusal, incomplete plans, signing/hook failures and uncertain outcomes. Existing hooks and signing remain in force.
- [x] Verify successful and conflicted rebases, interactive plan handling, drop, each reset mode, stale targets, cancellation and restart using real temporary repositories and renderer journeys per the [approved spec](../spec.md).

## Answer

- Implementation: `d431b11`; review corrections and coverage: `2bf57e8`, on `git-side-panel`.
- Reused the History action popup, Changes recovery, and repository operation lease. Adapted the pinned Git Graph [History menus](https://github.com/mhutchie/vscode-git-graph/blob/881a9e613045bacbbadf8940f6b6c5b8bd699335/web/main.ts), [Drop eligibility](https://github.com/mhutchie/vscode-git-graph/blob/881a9e613045bacbbadf8940f6b6c5b8bd699335/web/graph.ts), and [Git commands](https://github.com/mhutchie/vscode-git-graph/blob/881a9e613045bacbbadf8940f6b6c5b8bd699335/src/dataSource.ts) without copying the implementation or opening a terminal.
- User confirmed Drop's merge-free boundary. Drop uses actual history, rejects root/merge commits and divergent descendants, and is not capped at 100 commits. The interactive editor accepts at most 100 linear commits and rejects oversized generated plans before mutation.
- Six authenticated real-Git regressions passed, including all reset modes, stale local changes, untracked collisions, conflict recovery in a reopened server instance, reword Skip, folding and Drop eligibility. Final desktop and side-tab action journeys passed, including cancel at confirmation. Full Node suite: 527 passed, 4 skipped. Type/configuration and whitespace checks passed. Reopen verification used a fresh server instance in the same test process; signing configuration was not exercised.
- Two-axis review against `2b131d7`: two Standards and four Spec findings. Fixed freshness, reword Skip, Drop range eligibility, and detached reset; expanded recovery and plan coverage. The Workbench lease does not exclude external processes.
- Evidence: `C:\Users\Marc\.copilot\session-state\7b1ad234-17d4-44b8-bcc0-ae6cfd9313af\files\ticket-10-final-node.log` and `ticket-10-final-renderer.log`.
