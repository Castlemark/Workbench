# 14: Manage and fetch remotes

Status: resolved
Blocked by: 13

**What to build:** A user manages configured remotes and explicitly fetches or prunes remote-tracking data.

- [x] View, add, edit and delete remotes, including names, fetch URLs and separate push URLs. Support an explicitly selected fetch when adding a remote. Confirm deletions and any destructive ref changes with target and consequences.
- [x] Fetch one or all remotes, optionally prune remote-tracking branches and tags, or explicitly prune a selected remote. Never automatically fetch; show progress, individual outcomes and stale-target protection.
- [x] Use existing authentication and shared network operation lifecycle; redact URLs and errors, report partial/uncertain results, preserve shared-ref/worktree coordination and never hang on an invisible prompt.
- [x] Verify real temporary bare remotes, URL changes, explicit fetch/prune options, failure and cancellation/uncertainty, concurrent worktrees and renderer flows per the [approved spec](../spec.md).

## Answer

**Scope superseded:** History now has a one-click **Fetch from Remotes** button instead of the Remotes popup. Remote management and pruning were removed from both the panel and its action API. Fetch respects tracking mappings and does not prune.

- `0f02736` implements History → Remotes; `8c32779` addresses the two-axis review against `75b7d8b`. The dialog uses the shared repository action flow. Fetch respects configured tracking-branch mappings and exclusions, refuses mappings outside the selected remote's tracking namespace, and warns before allowing tracking history replacement. Git terminal prompts are disabled and network calls are bounded; external credential-helper visibility was not certified.
- The user approved tag pruning only for a selected remote, superseding Git Graph 1.30.0's Fetch All behavior because tags are shared. See story 35 in the [spec](../spec.md). Failed fetches report uncertain or partial outcomes without exposing raw Git errors.
- Verified authenticated real-Git operations, URL changes and redaction, explicit fetch and prune, mixed outcomes, shared ownership across linked-worktree fixtures, and cancellation/focus on desktop and side tab. Full Node suite: 541 passed, 4 skipped, zero failures. Evidence: `ticket-14-node.log` and `ticket-14-renderer.log` under `C:\Users\Marc\.copilot\session-state\7b1ad234-17d4-44b8-bcc0-ae6cfd9313af\files`.
