# 15: Fetch branches and pull

Status: ready-for-agent
Blocked by: 08, 09, 14

**What to build:** A user fetches a remote branch into a local branch or explicitly pulls and recovers safely from conflicts.

- [ ] Fetch a chosen remote branch into a chosen local branch, including an explicit force-fetch choice with target-specific confirmation and stale/shared-ref checks.
- [ ] Pull a selected remote branch using applicable normal, no-fast-forward and squash options. Support an explicitly chosen checkout-then-pull flow; show both actions and their outcomes, and never perform an unrequested pull.
- [ ] Reuse network progress, credential/error and uncertain-outcome handling, plus conflict recovery and external resolution. Do not auto-stash, silently resolve conflicts or wait for an invisible editor.
- [ ] Verify local bare-remote and worktree outcomes, non-fast-forward/force-fetch safeguards, checkout-then-pull partial failure, merge conflicts and Continue/Abort/Skip as applicable through the seams in the [approved spec](../spec.md).
