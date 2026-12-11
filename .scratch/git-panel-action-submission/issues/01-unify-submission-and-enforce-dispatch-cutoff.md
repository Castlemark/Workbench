# 01: Unify Git panel submission and enforce the dispatch cutoff

**What to build:** Make Changes, History, and Fetch Remotes share one private
Git panel submission module. Keep their existing feedback, but make closing
the panel prevent execution only while the Git action is still local. Once the
execute request is sent, closing dismisses the old feedback without cancelling
the request or preventing fresh reconciliation when the same checkout is visible.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] One private module owns the prepare, confirm, execute, and reconcile
  lifecycle, including submission busy state and freshness. History and Fetch
  Remotes no longer submit through Changes; do not transplant the existing
  ordered callback chain.
- [ ] Preserve action-specific confirmation and wording, Changes inline
  indicators and commit drafts, and History and Fetch Remotes progress and
  availability. Only the matching successful commit clears the submitted
  draft if it is still unchanged. History progress follows the matching Git
  operation; unrelated operation data is not treated as its completion.
- [ ] Delay preparation, then close or reopen the panel before releasing the
  response. Verify there is no execute request or stale feedback. Verify that
  dismissing confirmation or invalidating the originating view, checkout, or
  repository version before dispatch also prevents execution.
- [ ] Move the existing post-dispatch reconciliation journey's delay from
  preparation to execution. Verify one dispatch, fresh state for the same
  checkout, no restored dialog, and rejection of an older reopen snapshot.
  Verify that a late response from another checkout does not affect the
  current view.
- [ ] Verify observable behavior through the existing Changes, branches, and
  reconciliation renderer journeys. Keep desktop and VS Code side-tab behavior
  aligned. Preserve server freshness and exact confirmation checks, repository
  polling policy, History loading, and the separate ZIP archive path.
