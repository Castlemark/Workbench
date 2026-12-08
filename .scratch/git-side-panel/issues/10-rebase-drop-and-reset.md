# 10: Rebase, drop and reset history

Status: ready-for-agent
Blocked by: 09

**What to build:** A user can deliberately rebase or reset a branch and drop a commit, with clear control over history rewriting.

- [ ] Rebase the current branch onto a selected branch or commit, including interactive rebase plans and the pinned reference's ignore-date option. Obtain all required plan and message input explicitly without an embedded terminal or invisible editor.
- [ ] Drop a selected commit and reset the current branch to a branch or commit with soft, mixed and hard modes. Explain effects on commits, index and working files; require confirmation identifying repository, target and consequences.
- [ ] Reuse conflict state and valid Continue/Abort/Skip recovery, preserve operation state across closure and reopen, reject stale targets and coordinate with known Workbench and linked-worktree operations.
- [ ] Never automatically stash, clean or rewrite unrelated work; surface Git refusal, incomplete plans, signing/hook failures and uncertain outcomes. Existing hooks and signing remain in force.
- [ ] Verify successful and conflicted rebases, interactive plan handling, drop, each reset mode, stale targets, cancellation and restart using real temporary repositories and renderer journeys per the [approved spec](../spec.md).
