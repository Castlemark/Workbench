# 14: Manage and fetch remotes

Status: ready-for-agent
Blocked by: 13

**What to build:** A user manages configured remotes and explicitly fetches or prunes remote-tracking data.

- [ ] View, add, edit and delete remotes, including names, fetch URLs and separate push URLs. Support an explicitly selected fetch when adding a remote. Confirm deletions and any destructive ref changes with target and consequences.
- [ ] Fetch one or all remotes, optionally prune remote-tracking branches and tags, or explicitly prune a selected remote. Never automatically fetch; show progress, individual outcomes and stale-target protection.
- [ ] Use existing authentication and shared network operation lifecycle; redact URLs and errors, report partial/uncertain results, preserve shared-ref/worktree coordination and never hang on an invisible prompt.
- [ ] Verify real temporary bare remotes, URL changes, explicit fetch/prune options, failure and cancellation/uncertainty, concurrent worktrees and renderer flows per the [approved spec](../spec.md).
