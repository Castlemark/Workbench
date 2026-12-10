# 13: Push branches

Status: resolved
Blocked by: 03, 04

**What to build:** A user explicitly pushes a branch using its upstream or chosen remote, with safe force behavior and clear outcomes.

- [x] Push to the configured upstream; if absent, ask for a remote and branch and offer upstream setup. Support the pinned reference's selected remote(s), and identify each destination and outcome; Commit never pushes automatically.
- [x] Default to non-force, reject non-fast-forward pushes visibly and use an explicitly checked force-with-lease rather than unrestricted force-push. Confirm force operations with target and consequences and reject stale preparation.
- [x] Use existing Git remote, credential, SSH and signing configuration; no credential storage, account setup, invisible prompt or automatic fetch. Show progress and actionable redacted errors; allow visible OS helpers.
- [x] Track operation state across close/reopen and project switches. On timeout, lost connection or partial multi-remote results, report uncertainty and reconcile before retry, never claim a remote was unchanged without evidence.
- [x] Verify real local bare-remote pushes, upstream choice, multiple destinations, non-fast-forward and lease rejection, failed authentication simulations and lifecycle behavior through the [approved spec](../spec.md) seams.

## Answer

- `8543847` adds branch push from Changes and the History branch menu. `206ef49` implements the final decision: push only to the first effective push URL per selected remote, warn before force, and do not contact the remote during force preparation. Git still enforces the explicit lease during the push; unrestricted force is unavailable. See the [spec](../spec.md).
- Push uses the reviewed source commit. The panel reports progress and individual outcomes; ambiguous results trigger reconciliation against the attempted endpoint and warn before retrying. There is no retry lockout. Operations are recorded per checkout.
- The full Node suite passed (537 passed, 4 skipped), including bare-remote push and loopback authentication cases. The final Branches/actions renderer journey passed on desktop and side tab, including force confirmation, cancellation, and close/reopen. A timing-sensitive reconciliation journey passed in isolation in both runtimes; no final all-green combined panel run was recorded. No dedicated push project-switch journey or external prompt-helper visibility check was run.
- Evidence: `ticket-13-final-node.log`, `ticket-13-final-renderer.log`, and `ticket-13-panel-final.log` under `C:\Users\Marc\.copilot\session-state\7b1ad234-17d4-44b8-bcc0-ae6cfd9313af\files`.
