# 12: Discard or clean pending changes

Status: ready-for-agent
Blocked by: 03

**What to build:** A user can explicitly discard tracked changes or clean untracked files with a clear, revalidated understanding of what will be lost.

- [ ] Provide reset/discard of pending tracked changes with the applicable mixed/hard modes and explicit untracked clean, including the pinned reference's directory option. Do not expose generic file editing or deletion.
- [ ] Before execution show the exact repository, target paths, affected index/worktree state and consequences; require confirmation and revalidate the target set. Never implicitly include ignored files, submodule contents or unrelated changes.
- [ ] Coordinate with existing Workbench operations; surface refusal, partial failure and uncertain outcomes. Never auto-clean or bypass Git safeguards.
- [ ] Verify real file/index outcomes, untracked directories, ignored files, unusual filenames, stale target changes and cancellation through the authenticated server and renderer journeys specified in the [approved spec](../spec.md).
