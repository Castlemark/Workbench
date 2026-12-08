# 17: Find, navigate and customize the graph

Status: ready-for-agent
Blocked by: 04

**What to build:** A user can focus a large graph, find history and navigate it efficiently with accessible controls.

- [ ] Filter all or selected branches and user-defined branch glob patterns; search message, date, author, hash, branch and tag. Distinguish loaded-only results from unsearched history and make older history reachable.
- [ ] Navigate to HEAD and next/previous stash, adjacent commits and parents/children including alternative merge paths; provide keyboard-accessible find, refresh, navigation, dialogs and dismissal.
- [ ] Provide graph display controls and column show/hide and resizing, including Date, Author and Commit. Preserve chosen display preferences locally by repository, not as working-tree files; panel width itself remains fixed.
- [ ] Verify filtering, search completeness indicators, keyboard navigation, large paginated history, persistence, both layouts, themes, contrast, forced colors and reduced motion using the [approved spec](../spec.md) seams.
- [ ] Pinned upstream inventory mapping: viewing, loading, filtering, find and graph state belong to tickets 04 and 17; commit/tag/stash details, comparisons, copy and file/link opening to 05 and 06; review lifecycle to 07; branch/commit checkout, create, rename and delete to 08; merge/cherry-pick/revert and recovery to 09; rebase/drop/reset to 10; stash to 11; clean/reset pending changes to 12; push to 13; remote management/fetch/prune to 14; fetch-into/pull to 15; tags and archives to 16. Staging and normal commit are additional Workbench functionality in 03.
- [ ] Record safety adaptations for force operations, confirmation, no implicit network operations, no invisible interactive prompts, credential handling and shared worktrees from the spec. The user explicitly excluded Git author-identity editing, issue-number-link configuration and external directory-diff integration during ticket breakdown; honor existing identity and retain in-panel diffs.
- [ ] Map excluded upstream integrations rather than silently implementing them: PR forms; VS Code status-bar, command-palette, SCM, editor and terminal integrations (replaced only by agreed Workbench equivalents); independent repository discovery/selection; avatar-cache administration; literal extension settings and repository configuration export; automatic future-upstream parity. Do not copy upstream code or restricted assets.
