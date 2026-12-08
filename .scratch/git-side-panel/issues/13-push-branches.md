# 13: Push branches

Status: ready-for-agent
Blocked by: 03, 04

**What to build:** A user explicitly pushes a branch using its upstream or chosen remote, with safe force behavior and clear outcomes.

- [ ] Push to the configured upstream; if absent, ask for a remote and branch and offer upstream setup. Support the pinned reference's selected remote(s), and identify each destination and outcome; Commit never pushes automatically.
- [ ] Default to non-force, reject non-fast-forward pushes visibly and use an explicitly checked force-with-lease rather than unrestricted force-push. Confirm force operations with target and consequences and reject stale preparation.
- [ ] Use existing Git remote, credential, SSH and signing configuration; no credential storage, account setup, invisible prompt or automatic fetch. Show progress and actionable redacted errors; allow visible OS helpers.
- [ ] Track operation state across close/reopen and project switches. On timeout, lost connection or partial multi-remote results, report uncertainty and reconcile before retry, never claim a remote was unchanged without evidence.
- [ ] Verify real local bare-remote pushes, upstream choice, multiple destinations, non-fast-forward and lease rejection, failed authentication simulations and lifecycle behavior through the [approved spec](../spec.md) seams.
