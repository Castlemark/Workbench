# 05: Browse current files and diffs

Status: ready-for-agent
Blocked by: 02

**What to build:** A user explores the current repository file tree and inspects pending changes without editing files in Workbench.

- [ ] Show tracked and untracked non-ignored files, including hidden files, with pending-change indicators. Represent renamed, deleted, conflicted and submodule entries accurately; do not recursively manage submodules or browse ignored files.
- [ ] Provide current-file read-only previews and staged/unstaged working-change diffs, preserving their distinct meanings. Open current files in the user's editor only on explicit action and report unsupported or unavailable capabilities.
- [ ] Reuse existing unified-diff presentation, not agent-turn snapshots. Display explicit binary, oversized, encoding, unavailable and incomplete-content states; choose and document measurable limits, with no silent truncation.
- [ ] Use safe literal paths, reject traversal/unintended repository escape and treat file contents as untrusted display data. Preserve context across refreshes and modes; never display results for another project.
- [ ] Verify through authenticated server and renderer journeys using real temporary repos, including subfolders, hidden/untracked/ignored files, mixed index/worktree changes, binary/large files, unusual names and links, desktop and side tab.
- [ ] Follow the [approved spec](../spec.md); file editing, generic file rename/delete and complete historical tree browsing are excluded.
