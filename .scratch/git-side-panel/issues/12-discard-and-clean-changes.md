# 12: Discard or clean pending changes

Status: resolved
Blocked by: 03

**What to build:** A user can explicitly discard tracked changes or clean untracked files with a clear, revalidated understanding of what will be lost.

- [x] Provide reset/discard of pending tracked changes with the applicable mixed/hard modes and explicit untracked clean, including the pinned reference's directory option. Do not expose generic file editing or deletion.
- [x] Before execution show the exact repository, target paths, affected index/worktree state and consequences; require confirmation and revalidate the target set. Never implicitly include ignored files, submodule contents or unrelated changes.
- [x] Coordinate with existing Workbench operations; surface refusal, partial failure and uncertain outcomes. Never auto-clean or bypass Git safeguards.
- [x] Verify real file/index outcomes, untracked directories, ignored files, unusual filenames, stale target changes and cancellation through the authenticated server and renderer journeys specified in the [approved spec](../spec.md).

## Answer

- `2ea8ff6` implements Changes actions; `7d24b38` addresses review findings; `42fbbdd` preserves the existing Open and Stage layout. The shared action dialog reviews the repository, exact paths, and consequences before execution. VS Code's Git discard warning and pinned Git Graph 1.30.0's directory option informed the flow; neither implementation was copied.
- The directory option removes approved leaf files and their reviewed untracked directories only if empty afterward. Already-empty directories are not identified by Git status and are left alone. Ignored files and submodules are protected; conflicts and obstructing paths are refused. The Workbench lease does not exclude external Git writers.
- Both focused authenticated real-Git tests and all final Git panel and History journeys passed on desktop and side tab. Type/configuration and scoped whitespace checks passed. The full Node run before final review refinements reported 534 passed, 4 skipped, zero failures.
- Verification logs: `ticket-12-node.log` and `ticket-12-final-renderer.log` under `C:\Users\Marc\.copilot\session-state\7b1ad234-17d4-44b8-bcc0-ae6cfd9313af\files`.
