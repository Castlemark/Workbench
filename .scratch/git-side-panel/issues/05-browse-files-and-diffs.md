# 05: Browse current files and diffs

Status: resolved
Blocked by: 02

**What to build:** A user explores the current repository file tree and inspects pending changes without editing files in Workbench.

- [x] Show tracked and untracked non-ignored files, including hidden files, with pending-change indicators. Represent renamed, deleted, conflicted and submodule entries accurately; do not recursively manage submodules or browse ignored files.
- [x] Provide current-file read-only previews and staged/unstaged working-change diffs, preserving their distinct meanings. Open current files in the user's editor only on explicit action and report unsupported or unavailable capabilities.
- [x] Reuse existing unified-diff presentation, not agent-turn snapshots. Display explicit binary, oversized, encoding, unavailable and incomplete-content states; choose and document measurable limits, with no silent truncation.
- [x] Use safe literal paths, reject traversal/unintended repository escape and treat file contents as untrusted display data. Preserve context across refreshes and modes; never display results for another project.
- [x] Verify through authenticated server and renderer journeys using real temporary repos, including subfolders, hidden/untracked/ignored files, mixed index/worktree changes, binary/large files, unusual names and links, desktop and side tab.
- [x] Follow the [approved spec](../spec.md); file editing, generic file rename/delete and complete historical tree browsing are excluded.

## Answer

### Implementation decisions

- The authenticated repository-control service exposes the current checkout file tree, read-only file content and separate staged/unstaged diffs. The UI uses the shared unified-diff renderer and safely renders repository text as text.
- The tree includes tracked and non-ignored untracked/hidden files, with Git status, rename source, deletion, conflict and submodule labels. Submodule contents are not traversed. Each directory initially shows 200 entries and offers explicit paging.
- Limits: file preview 1 MiB; Git diff output 2 MiB; each Git file-list command 16 MiB. Binary, invalid UTF-8, unavailable, oversized and changed-during-read results are explicit; no truncated result is presented as complete.
- Paths are validated centrally, Git diff uses literal pathspecs, file reads reject traversal and symlinks, and snapshot versions are checked before/after reads. A stale listing asks for manual refresh instead of claiming an automatic retry.
- The preview offers explicit **Open in editor**; the desktop host uses its default application and the side tab reports that the host action is unavailable. The endpoint accepts only current regular repository files, rejects submodules, links and launchers, and revalidates the snapshot.
- Preview reveal reuses shared surface motion and respects reduced motion. Existing shared disclosure styles animate directory expansions.

### Verification

- `node --test test/repository-control.test.mjs`: 31 passed, 2 skipped (Windows denied creation of symbolic links).
- `npm run test:renderer -- git-history git-panel git-graph`: all history and panel journeys passed in desktop and side tab; 10,000-commit graph proof passed.
- `npm test`: 486 passed, 1 failed, 4 skipped. The failure is the existing unrelated `a preview activation cannot finish after a reopen or reanchor` (`panel.matches is not a function` in unchanged `src/preview.mjs` / `test/workbench.test.mjs`).
- Syntax checks and `git diff --check` passed. No repository-wide typecheck script is configured.

### Review

- Standards findings addressed: path validation is shared; preview motion uses the shared reduced-motion-aware surface pattern. The apparent disclosure-motion gap was already covered by shared `details` styles.
- Spec findings addressed: added an explicit current-file open action and changed the stale-listing message to request an actual manual refresh.
- Implementation commits on `git-side-panel`: `36548b3` and `8d83808`. Resolution record committed separately.

### Remaining frontier

Ready/unblocked: 06 (inspect/compare revisions), 08 (manage branches), 09 (merge/recovery), 12 (discard/clean), 13 (push branches), and 17 (graph navigation/customization). No other ticket started. No temporary worktrees created. Unrelated untracked scratch directories remain untouched; see handoff.
