# 17: Find, navigate and customize the graph

Status: resolved
Blocked by: 04

**What to build:** A user can focus a large graph, find history and navigate it efficiently with accessible controls.

- [ ] Filter all or selected branches and user-defined branch glob patterns; search message, date, author, hash, branch and tag. Distinguish loaded-only results from unsearched history and make older history reachable.
- [ ] Navigate to HEAD and next/previous stash, adjacent commits and parents/children including alternative merge paths; provide keyboard-accessible find, refresh, navigation, dialogs and dismissal.
- [ ] Provide graph display controls and column show/hide and resizing, including Date, Author and Commit. Preserve chosen display preferences locally by repository, not as working-tree files; panel width itself remains fixed.
- [ ] Verify filtering, search completeness indicators, keyboard navigation, large paginated history, persistence, both layouts, themes, contrast, forced colors and reduced motion using the [approved spec](../spec.md) seams.
- [ ] Pinned upstream inventory mapping: viewing, loading, filtering, find and graph state belong to tickets 04 and 17; commit/tag/stash details, comparisons, copy and file/link opening to 05 and 06; review lifecycle to 07; branch/commit checkout, create, rename and delete to 08; merge/cherry-pick/revert and recovery to 09; rebase/drop/reset to 10; stash to 11; clean/reset pending changes to 12; push to 13; remote management/fetch/prune to 14; fetch-into/pull to 15; tags and archives to 16. Staging and normal commit are additional Workbench functionality in 03.
- [ ] Record safety adaptations for force operations, confirmation, no implicit network operations, no invisible interactive prompts, credential handling and shared worktrees from the spec. The user explicitly excluded Git author-identity editing, issue-number-link configuration and external directory-diff integration during ticket breakdown; honor existing identity and retain in-panel diffs.
- [ ] Map excluded upstream integrations rather than silently implementing them: PR forms; VS Code status-bar, command-palette, SCM, editor and terminal integrations (replaced only by agreed Workbench equivalents); independent repository discovery/selection; avatar-cache administration; literal extension settings and repository configuration export; automatic future-upstream parity. Do not copy upstream code or restricted assets.

## Answer

Implemented in `a52c6d2` and hardened in `f3b1de64fc22eb9e0f5a2b68bb532a6d46e74fe2` on `git-side-panel`. The checklist above records the original acceptance criteria and upstream inventory; ticket 07 remains `wontfix`.

Graph options scope the Git ancestry walk to selected local or remote branches and newline-separated globs. Continuations are bound to the chosen scope. Find searches loaded messages, metadata, and ref names; it distinguishes older, shallow, and oversized-message gaps. HEAD, stash, and parent navigation can load older pages as needed; adjacent and alternate merge paths are keyboard-accessible. Date, Author, and Commit visibility and widths, and graph lines and markers, are saved in Workbench preferences keyed by the canonical common Git directory. Panel sizing is unchanged.

Reused the shared History renderer and preference storage; no external dependency, upstream implementation, or restricted asset was added. The [pinned upstream README](https://github.com/mhutchie/vscode-git-graph/blob/881a9e613045bacbbadf8940f6b6c5b8bd699335/README.md) was an interaction reference. The [spec](../spec.md) remains authoritative for force, confirmation, network, credentials, worktree boundaries, and exclusions. Filtering, finding, and navigation never fetch from remotes.

Verification: final desktop and side-tab History journeys, scoped HTTP tests, 10,000-commit pagination, and JavaScript configuration checks passed. The full Node run before the final review fixes had 550 passes, 4 skips, and no failures. The graph proof passed before the review fixes. Renderer checks used emulated forced colors and reduced motion, not a live screen reader. Review against `1730755` found two Standards and three Spec issues, all addressed: preference restore race, redundant Find scans, older stash and HEAD targets, and accessible metadata.

Evidence: `ticket-17-node.log`, `ticket-17-renderer.log`, and `ticket-17-graph.log` in `C:\Users\Marc\.copilot\session-state\7b1ad234-17d4-44b8-bcc0-ae6cfd9313af\files`. No remaining ready tickets; no workflow worktree was created.
