# 09: Merge and recover conflicts

Status: resolved
Blocked by: 03, 04

**What to build:** A user merges, cherry-picks or reverts from the graph and can safely recover when Git stops for conflicts.

- [x] Merge a branch, remote branch or selected commit; support normal, no-fast-forward, squash and no-commit choices where Git permits them. Cherry-pick a commit with merge-parent selection, optional origin recording and no-commit; revert with merge-parent selection where applicable.
- [x] Show active merge, cherry-pick and revert state and conflicted files; offer valid Continue/Abort and applicable Skip. Users resolve files externally and stage them; do not report success while conflicts remain or silently resolve them.
- [x] Preserve Git's actual operation state across panel closure, project switches and reopening. Use explicit input for required messages; never wait for an invisible editor, bypass hooks or automatically stash.
- [x] Require confirmations for destructive or history-rewriting variants, identify repository/target/consequences and reject stale preparations. Use the shared operation lifecycle, locks and error/uncertainty handling from ticket 03.
- [x] Verify successful, no-commit, merge-parent and conflict/recovery paths with temporary real repositories and renderer journeys. Implement recovery so later rebase, stash and pull tickets can reuse it, including valid applicable controls.
- [x] Follow the [approved spec](../spec.md), including runtime parity and no built-in merge editor.

## Answer

Implemented in `294107a` and `e1f0834` on `git-side-panel`. Per the approved reuse decision, Git Graph-inspired History actions use the existing Workbench graph dialog and repository action lifecycle. Recovery lives beside the conflicted files in Changes and is derived from native Git state, not renderer history. Abort and Skip require a target-specific confirmation. Rebase recovery remains for ticket 10.

Git cannot pause a plain fast-forward with No commit; use no fast-forward to stop before creating a merge commit. Squash stages changes for explicit commit. Squash and no-commit cherry-pick can stop with conflicts but no native continuation marker; Workbench shows the conflicts and does not invent Continue, Abort or Skip controls.

Verification: three focused real-Git HTTP tests passed after review refinements; Git panel and real-Git History renderer journeys passed on desktop and side tab. The full Node run reported 521 passed and 4 skipped; project TypeScript configuration and diff checks passed (JavaScript semantic checking is disabled in `jsconfig.json`). The direct review used `84f676a` and tightened recovery metadata validation and confirmation targeting.

Evidence: `ticket-09-git-graph-ux.md`, `ticket-09-node.log`, and `ticket-09-renderer.log` under `C:\Users\Marc\.copilot\session-state\7b1ad234-17d4-44b8-bcc0-ae6cfd9313af\files\`.

Remaining ready frontier: 10, 11, 12, 13, 17.
