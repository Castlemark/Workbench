# Add a Git control side panel

## Delivered

- **Status:** 16 of 17 numbered tickets resolved; [persistent reviewed-file tracking](07-track-code-reviews.md) was intentionally not implemented. No ready tickets remain. See the [spec](../spec.md).
- **Git panel:** Native Workbench panel opened from the header branch, with side and maximized layouts in desktop and the VS Code side tab. History includes a paginated commit graph, branch filters, search, navigation, configurable columns, inline revision details and diffs, and comparisons.
- **Repository actions:** Browse current files, stage and unstage changes, commit the index, and manage history, branches, tags, stashes, and ZIP exports. Destructive actions use target-specific confirmations; History operations show progress and applicable recovery controls.
- **Final follow-ups:** Commit and branch menus were regrouped, branch-name copying and filter toggling were added, and Fetch into a tracking branch and Pull defaults now use Git's upstream mapping. The final implementation commit, `6be9559`, was verified on `origin/git-side-panel`.

## Verification

- **Integration:** Tracker records authenticated HTTP tests with real Git repositories, linked worktrees, and local bare remotes, plus 10,000-commit pagination and graph checks. [Ticket 17](17-find-and-customize-graph.md) records 550 Node tests passed and 4 skipped before its final review fixes; no full-suite rerun was recorded at `6be9559`.
- **Renderer:** History and Branches/actions journeys passed in desktop and the VS Code side tab. The final focused Branches journey covered menu grouping, copying, filtering, and tracking actions. JavaScript configuration and scoped whitespace checks passed.

## Caveats

- **Intentional behavior:** As in Git Graph 1.30.0, previewing a file in a partial clone may fetch missing objects on demand. **Fetch from Remotes** does not prune, and remote configuration is managed outside Workbench.
- **Open finding:** On filesystems without hard-link support, the ZIP export fallback can expose a partially copied destination file.
- **Not certified:** Live remote credential helpers, actual screen readers, and installed-package behavior were not certified.
