# Add a Git control side panel

Status: ready-for-agent
Work ID: 50a1f0cb-1a0f-4a2b-9849-8dbb017b3682

Approved by the user on 2026-12-08, including the testing seams and renderer-feasibility prerequisite.

## Problem Statement

Users must leave Workbench to understand repository history, inspect pending changes, and perform Git operations. The header shows the current branch but offers no repository-control surface. Users need an integrated Git client without losing their dashboard context.

## Solution

Add a native **Git panel**, opened by clicking the header branch. Combine a Git Graph-inspired commit graph with a current repository file tree, staged/unstaged changes, read-only diffs, and Git actions.

The panel has a fixed-width right-hand mode and a maximized mode occupying the dashboard beneath the app header. Implement the agreed Git Graph command set, plus staging and ordinary commit creation, with Workbench-native interactions and explicit destructive-action safeguards.

## User Stories

1. As a user, I want to toggle the Git panel from the header branch, so that repository control is immediately accessible.
2. As a user, I want the panel alongside the dashboard, so that I retain my workflow context.
3. As a user, I want to maximize and restore the panel without losing selection or scroll, so that I can inspect complex history.
4. As a user, I want closing the panel to restore the unchanged dashboard, so that Git browsing does not disrupt my work.
5. As a narrow-window user, I want the expanded layout automatically, so that controls remain usable.
6. As a user, I want equivalent behavior in desktop and the VS Code side tab, so that runtime choice does not change repository semantics.
7. As a user, I want the selected project's enclosing repository identified clearly, so that actions never target an unexpected checkout.
8. As a linked-worktree user, I want each working copy's index and files distinguished, so that shared history does not mix working changes.
9. As a user, I want clear missing-Git and non-repository states, so that unavailable data is not mistaken for an empty repository.
10. As a user, I want empty repositories and detached HEAD represented accurately, so that the panel works before the first commit and outside named branches.
11. As a user, I want commits, parent connections, local and remote refs, tags, stashes, and pending changes shown together, so that I understand repository history.
12. As a user, I want older history loaded incrementally without a fixed cutoff, so that large histories remain accessible.
13. As a user, I want branch selection and branch-pattern filters, so that I can focus the graph.
14. As a user, I want to find commits by message, author, date, hash, branch, or tag, so that I can locate relevant history.
15. As a user, I want graph navigation to HEAD, stashes, parents, and children, so that I can follow history efficiently.
16. As a user, I want graph display and column controls, so that history remains readable in both panel modes.
17. As a user, I want commit metadata, messages, changed files, ref membership, and annotated-tag details, so that I can inspect a revision.
18. As a user, I want commit-to-commit and commit-to-working-change comparisons, so that I can understand differences.
19. As a user, I want read-only revision and working-change diffs, so that I can inspect content without checking out history.
20. As a user, I want copy actions for identifiers, ref names, and file paths, so that I can use them elsewhere.
21. As a user, I want explicit file-opening and safe web-link actions, so that external navigation is intentional. On 2026-12-09 the user clarified that Workbench has no editor-specific host integration: accurately label the existing OS-default-application action and explicitly report that editor integration is unavailable, rather than claiming the default application is an editor. This supersedes the earlier Open in editor wording. Changed-file names additionally open existing regular working-copy files in their OS default application when clicked, with hover/focus feedback; this approved follow-up supersedes preview-first behavior for those names only. Deleted files, symbolic links, directories/submodules, executable launchers, and missing OS-opening capabilities show explicit errors. Stage/unstage controls do not open files.
22. As a user, I want to start, resume, and end a commit/comparison review with persistent reviewed-file markers, so that I can track inspection across sessions.
23. As a user, I want a current file tree including hidden, tracked, and untracked non-ignored files with change indicators, so that I can explore the repository.
24. As a user, I want submodules identified without recursive management, so that repository boundaries remain clear.
25. As a user, I want distinct staged, unstaged, untracked, and conflicted states, so that I know what will be committed.
26. As a user, I want whole-file and all-files staging/unstaging, so that I can assemble a commit.
27. As a user, I want committing to record only staged content with a nonempty message, so that newer unstaged edits remain untouched.
28. As a user, I want hooks, identity, and signing configuration honored, so that Workbench follows my repository's rules.
29. As a user, I want Commit and Push separate, so that local recording never implicitly publishes changes.
30. As a user, I want branch creation, checkout, rename, deletion, fetch-into, merge, pull, push, rebase, and reset actions, so that I can manage branches.
31. As a user, I want commit checkout, cherry-pick, revert, drop, merge, rebase-to, and reset-to actions, so that I can manipulate history deliberately.
32. As a user, I want lightweight and annotated tag creation, inspection, deletion, and push, so that I can manage named revisions.
    Add Tag defaults to Annotated and accepts an optional message. Push to remote is off by default. Enabling it pushes the new tag to one selected remote without force after local creation; a failed push leaves the local tag intact. Standalone Push Tag remains available.
33. As a user, I want stash creation, inspection, apply, pop, drop, and branch-from-stash actions, so that I can set work aside.
34. As a user, I want explicit reset, discard, and untracked-clean operations, so that I can intentionally remove unwanted changes.
35. As a user, I want **Fetch from Remotes** in History to fetch immediately from configured remotes. The icon shows progress; text is reserved for failures and uncertain outcomes.
    This supersedes the remote-management popup and its add, edit, delete, and prune actions. Fetch may update rewritten remote-tracking history without a separate confirmation, but never prunes branches or tags.
36. As a user, I want archives from supported branch/tag targets, so that I can export a revision.
37. As a user, I want Push to use the configured upstream or ask for a remote and branch, so that publication is predictable.
38. As a user, I want existing Git credentials, SSH, and visible OS helpers used, so that I do not need a separate Workbench account setup.
39. As a user, I want confirmations identifying destructive targets and consequences, so that data loss and history rewriting are deliberate.
40. As a user, I want force-with-lease so that remote changes receive additional protection.
    For branch pushes, use only the first configured push URL per selected remote. Git checks an explicit lease during a leased push, without a separate pre-push remote-tip lookup. A separate **Force Push…** action may push a branch without a lease only after a destination-specific warning and explicit confirmation. This supersedes the earlier branch-only prohibition on force without a lease; it does not change tag push or remote deletion safeguards.
41. As a user, I want stale selections rejected and conflicting known operations blocked, so that actions do not apply to changed targets.
42. As a user, I want conflicts and interrupted-operation state shown with Continue, Abort, and applicable Skip controls, so that I can recover after editing externally.
43. As a user, I want explicit planning/input dialogs for interactive Git operations, so that Git never waits on an invisible editor.
44. As a user, I want progress and actionable failure or uncertain-outcome messages, so that I can decide whether retrying is safe.
45. As a user, I want local external changes refreshed automatically without losing my place, so that the panel remains trustworthy.
46. As a user, I want running operations to survive panel closure and report their outcome on reopening, so that closing a view does not abandon Git work.
47. As a user, I want project switching to isolate repository state and late responses, so that one repository's results never appear in another.
48. As a user, I want keyboard access, visible focus, non-color status cues, theme support, and reduced-motion behavior, so that the panel remains accessible.
49. As a user, I want explicit binary, oversized, unavailable, and incomplete-content states, so that omitted content is never presented as a complete diff.

## Implementation Decisions

- **Scope baseline:** Git Graph 1.30.0 at upstream commit `881a9e613045bacbbadf8940f6b6c5b8bd699335` is the fixed capability reference, not a moving dependency. The stories above define Workbench's acceptance boundary. Upstream command options must be inventoried during ticket breakdown and mapped to an included behavior, an explicit safety adaptation, or a stated exclusion; no silent omissions.
- **Independent implementation:** Do not embed or copy Git Graph's implementation or restricted assets. Its VS Code dependencies and license make it unsuitable as a distributable component.
- **UX/UI reference:** When implementing a feature, review how the pinned Git Graph extension presents the equivalent feature and adapt its layout and interactions to Workbench's shared UI conventions and safety requirements.
- **Reuse:** Extend the existing bounded Git subprocess boundary and reuse unified-diff presentation. Keep general repository commands separate from workflow-record commits and GitHub-specific delivery. Agent-turn snapshots are not Git diffs. The existing workflow-card graph router is not a Git history layout engine.
- **Rendering dependency gate:** Before graph-dependent implementation tickets begin, complete a bounded renderer feasibility task. Compare an independent native lane renderer with a maintained, license-compatible library. Require correct merge topology across pagination, stable lanes, selection, accessible row interactions, and practical rendering of a generated large-history fixture. Record the selected approach and evidence in the tracker. Archived illustrative graph libraries are not approved merely because they render branches. This gate resolves uncertainty before dependent implementation rather than pretending a renderer is already proven.
- **Shared service boundary:** One repository-control service owns discovery, snapshots, paginated history, content/comparisons, typed action preparation/execution, and operation status. Expose it through the existing authenticated server boundary to both renderers. Do not execute Git through agent chat or accept arbitrary shell commands from the UI.
- **Local HTTP is not Git transport:** The authenticated HTTP interface connects Workbench's UI to its local backend, which runs the installed Git executable. Fetch/pull/push continue to use the configured remote transport, such as SSH, HTTPS, or a local path, and existing Git credentials.
- **Identity and coordination:** Use canonical checkout identity for working-copy state and common-repository identity for shared refs/history. Serialize panel mutations per checkout and coordinate shared-repository mutations across linked worktrees where needed. Integrate with known Workbench Git-operation ownership; this does not exclude external processes.
- **State contract:** Snapshots identify checkout, HEAD, refs, index/worktree status, active Git operation, and a freshness/version token. History pages carry parent identities and continuation information. Action preparation identifies the exact target and prerequisites; execution revalidates relevant state and confirmation, rejecting stale targets. Operation records distinguish running, succeeded, failed, and uncertain outcomes.
- **Git remains authoritative:** Durable repository facts and recovery state come from Git, not UI flags. Review/display preferences belong to local Workbench state, scoped to repository and immutable comparison identities; do not write them into the working tree. Review tracking applies to committed revisions/comparisons, not mutable pending changes.
- **Safe command execution:** Use structured arguments, literal paths, validated refs, bounded reads, and operation-appropriate timeouts. Never interpolate shell commands or accept an arbitrary client-supplied repository root. Reject traversal and unintended repository escape. Treat repository text and metadata as untrusted display content.
- **Commit semantics:** Separate staged and unstaged views, including files with both states. Commit the existing index only; do not substitute the workflow-record `commit --only` behavior. Preserve unstaged content and retain the draft message after failure. Respect hooks, identity, and signing.
- **Safety:** Destructive and rewriting actions require target-specific confirmation. Defaults are non-force, and forced pushes use an explicitly checked lease except for the separate, confirmed branch action in story 40. No automatic stashing, cleaning, hook bypass, or conflict resolution. Recheck destructive file/ref targets before execution. Changes shared with another worktree must not be presented as isolated to the current one.
- **Branch deletion and replacement (2026-12-09):** Delete one selected local or remote branch per action; combined or batch deletion is out of scope. Local deletion and forced replacement assume no external Git process mutates local refs during the Workbench action. Continue to recheck targets under the Workbench operation lease and use native Git worktree safeguards; the lease does not exclude external processes. The remote expected-tip lease still applies.
- **Recovery:** Detect merge, rebase, cherry-pick, and revert states. Offer only valid recovery actions; do not report success while unresolved conflicts remain. Interactive plans and messages use explicit Workbench dialogs without an embedded terminal or invisible editor waits.
- **Network:** Only explicit actions fetch, pull, or push. Use existing Git remote/authentication configuration. Choose upstream by configuration, asking when absent. Never capture/store credentials or silently bypass host/signing checks. Redact secrets in diagnostics. A timeout or lost connection after a mutation must not imply nothing changed; reconcile and warn before retry.
- **Layout and interaction:** Fixed-width side mode; dashboard-area maximization with header retained; expanded mode for narrow layouts. Preserve selection, scroll, and commit draft across mode changes. Reuse shared disclosure, surface motion, theme, and reduced-motion behavior. Column resizing is distinct from excluded panel resizing.
- **Files and content:** The file tree represents the current checkout; commit details list historical changed files separately. Show deleted, renamed, conflicted, binary, and submodule entries accurately. Read-only content has explicit size/encoding/unavailability feedback. External editor capabilities are checked rather than assumed in either runtime.
- **Refresh and lifetime:** Refresh local changes automatically and allow manual retry, without implicit network access. Preserve context where targets survive; explain disappeared selections. History pagination must remain complete or explicitly restart after invalidation, never silently skip commits. Closing the panel does not cancel Git; project switches detach the view while preserving repository-scoped operation ownership and suppressing late cross-project results.
- **Tuning:** Exact side width, page sizes, refresh cadence, and content limits are local implementation choices. Their tickets must define and verify measurable limits, visible overflow/limit feedback, and usability in side/maximized modes. They may not silently reduce the agreed scope.

## Testing Decisions

- **Primary seam:** Exercise the authenticated repository-control HTTP interface against temporary real Git repositories, linked worktrees, and local bare remotes, using the existing server integration-test pattern. Assert returned state and actual Git/file/ref outcomes, not private helper calls or emitted argument arrays.
- **Renderer seam:** Extend the existing Electron renderer journeys for opening, maximizing/restoring, keyboard navigation, dialogs, diff selection, staging, commit drafts, refresh preservation, progress, and errors. Exercise shared desktop/side-tab behavior and narrow layouts.
- Keep these two existing high-level seams; introduce lower-level tests only for behavior that cannot be observed reliably there. Simulate credential/signing/progress failure boundaries without production credentials or network dependencies.
- Cover unborn and detached HEAD, linked worktrees, project subfolders, ignored/untracked/hidden files, submodules, rename/delete, mixed staged/unstaged content, conflicts, binary/large content, and unusual filenames.
- Cover merge topology and pagination completeness across histories with merges, tags, stashes, and external ref changes. Find/navigation must distinguish loaded results from history not yet searched.
- Cover every command family through its observable repository outcome and relevant destructive/failure path. Include upstream selection, non-fast-forward rejection, lease rejection, failed hooks/signing, stale confirmations, concurrent known operations, conflict continuation/abort/skip, and uncertain outcomes.
- Verify that panel closure and project switching neither abandon running operations nor leak results into another repository. Test isolation across worktrees and server authorization/path boundaries.
- Verify themes, contrast/forced colors, status cues, focus, reduced motion, and both layouts. Use the existing renderer fullscreen/diff/motion journeys as prior art rather than creating a second UI harness.
- All destructive tests operate only in named temporary fixtures. No feature behavior has been tested or implemented during shaping/specification.

## Out of Scope

OS fullscreen; user-resizable side-panel width; built-in file or merge editing; hunk/line staging; amend; empty commits; generic file rename/delete; ignored-file browsing; a complete historical file tree; recursive submodule control; independent repository/worktree selection; embedded terminal; account/credential management; automatic fetch; unrestricted force-push outside the confirmed branch action in story 40; PR creation/forms; literal VS Code commands/settings; avatar-cache administration; automatic adoption of future upstream features.

Explicit Git reset/discard/clean actions remain included despite excluding generic file deletion. User-facing graph display controls remain included despite excluding a copy of every extension setting.

## Further Notes

- This supersedes neither the approved terminology nor the shaped safety boundary. It makes the shared service/state contract explicit and places renderer feasibility before dependent implementation.
- No ADR is proposed: the remaining renderer choice has not yet been made, and this specification is the appropriate home for feature-specific contracts.
- Primary references: [pinned upstream README](https://github.com/mhutchie/vscode-git-graph/blob/881a9e613045bacbbadf8940f6b6c5b8bd699335/README.md), [command declarations](https://github.com/mhutchie/vscode-git-graph/blob/881a9e613045bacbbadf8940f6b6c5b8bd699335/package.json), and [license](https://github.com/mhutchie/vscode-git-graph/blob/881a9e613045bacbbadf8940f6b6c5b8bd699335/LICENSE).
- Only this approved spec is committed in the specification step; no implementation, tickets, dashboard edits, push, or PR.
