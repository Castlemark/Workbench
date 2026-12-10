# 15: Fetch branches and pull

Status: resolved
Blocked by: 08, 09, 14

**What to build:** A user fetches a remote branch into a local branch or explicitly pulls and recovers safely from conflicts.

- [x] Fetch a chosen remote branch into a chosen local branch, including an explicit force-fetch choice with target-specific confirmation and stale/shared-ref checks.
- [x] Pull a selected remote branch using applicable normal, no-fast-forward and squash options. Support an explicitly chosen checkout-then-pull flow; show both actions and their outcomes, and never perform an unrequested pull.
- [x] Reuse network progress, credential/error and uncertain-outcome handling, plus conflict recovery and external resolution. Do not auto-stash, silently resolve conflicts or wait for an invisible editor.
- [x] Verify local bare-remote and worktree outcomes, non-fast-forward/force-fetch safeguards, checkout-then-pull partial failure, merge conflicts and Continue/Abort/Skip as applicable through the seams in the [approved spec](../spec.md).

## Answer

Implementation `bf5522f`; review corrections `9ba94d1`. The user approved reuse
of the shared action flow and dialogs. [Pinned Git Graph 1.30.0](https://github.com/mhutchie/vscode-git-graph/blob/881a9e613045bacbbadf8940f6b6c5b8bd699335/web/main.ts)
was the interaction reference only. Workbench allows selecting an existing
local destination rather than limiting fetch-into to the same branch name.

Fetch into Local Branch cannot update a branch checked out in any worktree.
It fetches the selected source without applying configured ref mappings or
pruning, then checks ancestry and updates the reviewed local ref only if its
tip still matches. Force also requires the remote tip to match the reviewed tip.
Pull selects the upstream when present and uses the configured remote transport.
The user superseded the blanket clean-index and clean-working-tree requirement:
Git decides whether checkout and merge can preserve local edits, with no
automatic stash. Unresolved conflicts still block Pull. An explicit checkout can
succeed without a successful pull. Pull uses merge recovery (Continue and
Abort, not Skip). Squash conflicts have no native resumable operation. The
Workbench lease coordinates its own operations, not external Git writers.

Verification: all three focused authenticated real-Git tests and the Branches
renderer journey passed after review on desktop and side tab. Full Node suite
before the final review cleanup: 543 passed, 4 skipped, zero failures.
Syntax, JS project configuration, and whitespace checks passed. Evidence:
`ticket-15-focused.log`, `ticket-15-renderer.log`, and `ticket-15-node.log` under
`C:\Users\Marc\.copilot\session-state\7b1ad234-17d4-44b8-bcc0-ae6cfd9313af\files`.
External credential-helper visibility and live network transport were not certified.

Review baseline: `90a747d`. Standards: matched typed action names and removed
redundant dialog freshness tracking. Spec: no outstanding behavior findings.
Remaining ready tickets: 16 (tags and archives), 17 (find and customize graph).
