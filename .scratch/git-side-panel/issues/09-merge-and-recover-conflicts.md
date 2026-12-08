# 09: Merge and recover conflicts

Status: ready-for-agent
Blocked by: 03, 04

**What to build:** A user merges, cherry-picks or reverts from the graph and can safely recover when Git stops for conflicts.

- [ ] Merge a branch, remote branch or selected commit; support normal, no-fast-forward, squash and no-commit choices where Git permits them. Cherry-pick a commit with merge-parent selection, optional origin recording and no-commit; revert with merge-parent selection where applicable.
- [ ] Show active merge, cherry-pick and revert state and conflicted files; offer valid Continue/Abort and applicable Skip. Users resolve files externally and stage them; do not report success while conflicts remain or silently resolve them.
- [ ] Preserve Git's actual operation state across panel closure, project switches and reopening. Use explicit input for required messages; never wait for an invisible editor, bypass hooks or automatically stash.
- [ ] Require confirmations for destructive or history-rewriting variants, identify repository/target/consequences and reject stale preparations. Use the shared operation lifecycle, locks and error/uncertainty handling from ticket 03.
- [ ] Verify successful, no-commit, merge-parent and conflict/recovery paths with temporary real repositories and renderer journeys. Implement recovery so later rebase, stash and pull tickets can reuse it, including valid applicable controls.
- [ ] Follow the [approved spec](../spec.md), including runtime parity and no built-in merge editor.
