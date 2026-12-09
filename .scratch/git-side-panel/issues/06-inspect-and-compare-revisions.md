# 06: Inspect and compare revisions

Status: resolved
Blocked by: 04, 05

**What to build:** A user selects graph entries to inspect commit or stash details and compare repository revisions or working changes.

- [x] Show commit metadata and messages, changed files, HEAD ancestry and branch/tag/stash membership; show annotated tag name, tagger, date and message, and stash details.
- [x] Inspect changed-file diffs and individual file content at a revision; compare any two commits or a commit with working changes, preserving old/new paths and change types. Keep results read-only and distinguish index from working content.
- [x] Provide copy actions for hashes, commit subject, branch/tag/stash names and absolute or relative file paths; explicitly open the current version in the OS default application and safe HTTP/HTTPS links externally. The user clarified on 2026-12-09 that editor integration is unavailable and must be reported rather than implied.
- [x] Reuse the shared diff and explicit incomplete/binary/size/unavailable feedback from current-file browsing. Treat commit metadata, paths and links as untrusted; do not render executable content or leak credentials.
- [x] Verify observable results and rendering with merge commits, renames, deletions, binary files, tags, stashes, detached HEAD and comparisons across pagination, using the seams in the [approved spec](../spec.md).

## Answer

- Revision inspection, history membership, annotated tags and stash details use the existing authenticated repository service. Changed-file lists compare a commit to its first parent, including merge commits; shallow histories explicitly report unknown HEAD ancestry where appropriate.
- The panel compares pinned commits with another loaded commit, the index or the working tree, and reuses the shared read-only preview. An isolated temporary index and object directory preserve working-tree semantics without changing the checkout's index or object store. Sparse-checkout files absent from the working tree use explicitly labeled index content.
- Limits: revision file content 1 MiB, diffs 2 MiB, changed-file listings 16 MiB, and commit metadata/containing-ref output 8 MiB; the existing history-identity read may impose a lower limit. Binary, encoding, unavailable and oversized results are explicit. Paths are literal and validated; commit text is rendered as text, and links containing URL userinfo or sensitive parameter names are not activated.
- The user clarified that no editor-specific host integration exists: the OS-default application action is labeled accurately and editor integration is reported unavailable. This supersedes the earlier Open in editor wording in the spec.
- Verified on `git-side-panel`: full Node suite 513 passed, 4 skipped (Windows denied symlink creation); full renderer suite passed, including desktop and side-tab history, sparse-checkout and panel journeys. No repository-wide typecheck script is configured; modified JavaScript passed syntax checks. No installed-package or actual screen-reader certification.
- Two-axis review against `57d9fb6`: Standards found no significant issues; Spec identified the editor distinction, resolved by the user's clarification. A focused review identified sparse-checkout handling, corrected and verified.
- Evidence: `C:\Users\Marc\.copilot\session-state\7b1ad234-17d4-44b8-bcc0-ae6cfd9313af\files\ticket-06-final-node.log` and `ticket-06-final-renderer.log`.
