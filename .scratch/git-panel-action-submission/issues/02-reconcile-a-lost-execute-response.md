# 02: Reconcile a lost execute response without resending

**What to build:** When a Git action was dispatched but no usable execute
response arrives, reconcile against a fresh snapshot of the same checkout.
Show only what the repository evidence supports rather than guessing that the
action succeeded or retrying it automatically.

**Blocked by:** 01 (Unify Git panel submission and enforce the dispatch cutoff).

**Status:** ready-for-agent

- [ ] Reconcile through the existing refresh path when the originating
  checkout is visible. A sent request is not proof of acceptance or success;
  use the matching Git operation identity when known and do not claim an
  outcome the snapshot cannot establish.
- [ ] Keep feedback scoped to the current view and checkout. Closing the
  original view must not revive its dialog or display its late errors in
  another checkout.
- [ ] Verify through the existing Git panel reconciliation journey that a lost
  response triggers a fresh same-checkout read but no second execute request.
  Cover both a snapshot that establishes the outcome and one that does not,
  and verify that stale feedback is not shown after dismissal.
- [ ] Keep repository polling policy, server contracts, and exact confirmation
  checks unchanged.
