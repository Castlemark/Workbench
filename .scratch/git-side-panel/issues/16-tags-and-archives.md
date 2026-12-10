# 16: Manage tags and archives

Status: resolved
Blocked by: 04, 13

**What to build:** A user manages tags and exports a selected branch or tag as an archive.

- [x] Create lightweight or annotated tags on a selected commit, with message/signing as configured and optional explicit push to selected remotes. Inspect annotation details; delete local tags and optionally selected remote tags; push tags to selected remote(s).
- [x] Confirm deletion, replacement or force operations with the exact repository, ref, destination and consequences; any forced push must use an explicitly checked lease rather than unrestricted force. Revalidate targets and use shared network/uncertain-outcome handling.
- [x] Create an archive from a selected local or remote branch or tag, choose its destination explicitly and report errors without modifying the checkout. Do not silently overwrite an existing destination.
- [x] Verify signed/annotated and lightweight tag behavior, remote deletion/push, stale refs, overwrite protection and actual archive contents using temporary repositories and renderer journeys per the [approved spec](../spec.md).

## Answer

Implemented in `9f38dbc` and hardened in `4bd2917` on `git-side-panel`.
History uses the shared action menu and existing annotation details. An empty
annotation explicitly creates a lightweight tag; annotated tags honor Git
signing configuration. Push is a separate explicit action. Remote deletion
and replacement use leases against observed tag object IDs and identify the
selected push destinations without echoing credentials. The Workbench lease
does not exclude external Git writers.

ZIP export pins the selected commit, uses the Workbench host save dialog, and
never overwrites a destination or writes inside the checkout or Git directory.
Results are retained in repository operation status for panel reopening.

Four focused authenticated real-Git tests passed on `4bd2917`. The Branches
journey passed for desktop and side tab with a simulated save picker. The full
Node run started before the review fixes: 548 passed, four skipped. Live
credential helpers and native save-picker interactions were not exercised.
Evidence: `ticket-16-focused.log`, `ticket-16-renderer.log`, and
`ticket-16-node.log` in
`C:\Users\Marc\.copilot\session-state\7b1ad234-17d4-44b8-bcc0-ae6cfd9313af\files`.

Review baseline: `4b137d5`. Standards findings on freshness and spec findings
on destination confirmation, signing, archive publication and result
retention were addressed. Renderer coverage now includes tag deletion
confirmation and archive save/cancel; HTTP coverage includes ZIP export from
local branches, remote-tracking branches and annotated tags.

Remaining frontier: [17: Find, navigate and customize the graph](17-find-and-customize-graph.md).

**Add Tag follow-up:** The approved popup now defaults to Annotated even when
the message is blank. This supersedes the original blank-message and
separate-push-only interaction above. Push to remote is optional, unchecked,
and non-force; standalone Push Tag remains available.

The tag context menu matches annotated tags by their peeled commit while
retaining their object ID for Git operations. It offers View Details, Delete
Tag, Push Tag, Create Archive, and Copy Tag Name to Clipboard. Delete Tag is
local by default; selecting remote deletion adds leased deletes for the
confirmed destinations.
