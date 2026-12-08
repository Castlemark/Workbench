# 06: Inspect and compare revisions

Status: ready-for-agent
Blocked by: 04, 05

**What to build:** A user selects graph entries to inspect commit or stash details and compare repository revisions or working changes.

- [ ] Show commit metadata and messages, changed files, HEAD ancestry and branch/tag/stash membership; show annotated tag name, tagger, date and message, and stash details.
- [ ] Inspect changed-file diffs and individual file content at a revision; compare any two commits or a commit with working changes, preserving old/new paths and change types. Keep results read-only and distinguish index from working content.
- [ ] Provide copy actions for hashes, commit subject, branch/tag/stash names and absolute or relative file paths; explicitly open the current version in an available editor and safe HTTP/HTTPS links externally.
- [ ] Reuse the shared diff and explicit incomplete/binary/size/unavailable feedback from current-file browsing. Treat commit metadata, paths and links as untrusted; do not render executable content or leak credentials.
- [ ] Verify observable results and rendering with merge commits, renames, deletions, binary files, tags, stashes, detached HEAD and comparisons across pagination, using the seams in the [approved spec](../spec.md).
