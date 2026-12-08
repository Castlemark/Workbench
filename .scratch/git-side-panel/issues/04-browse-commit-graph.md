# 04: Browse the commit graph

Status: claimed
Blocked by: 01, 02

**What to build:** A user browses real repository history in an interactive, incrementally loaded commit graph.

- [ ] Apply the proven approach from ticket 01; display commit relationships, branch and merge topology, HEAD, local and remote refs, tags, stashes and pending changes in side and maximized layouts. Include accessible labels and selection.
- [ ] Load older history incrementally without a fixed cutoff. History pages carry parent identities and continuation information; preserve correct topology and stable lanes across page boundaries.
- [ ] Refresh automatically for local external changes and offer manual refresh/retry; preserve selection and scroll when possible, explain disappearing selections, and restart or explicitly invalidate pagination rather than silently skipping history after refs change.
- [ ] Choose and record page size and refresh cadence with measurable responsiveness and completeness criteria. Expose incomplete/error states rather than presenting partial results as complete; do not perform implicit network fetches.
- [ ] Exercise real merge histories, tags, stashes, changed refs, empty/detached repositories, worktree isolation and project switches through the authenticated interface and renderer journeys, including the feasibility ticket's large-history thresholds.
- [ ] Follow the [approved spec](../spec.md), its reuse and runtime parity rules, and do not copy upstream implementation or assets.

## Answer

### Implementation decisions

- With user approval, promoted ticket 01's native lane renderer into `src/git-history-graph.mjs`; the feasibility journey now exercises the same production module and styles. No copied upstream code, new dependency or network fetch.
- Shared authenticated `GET /api/repository/history` returns 250 commits per page, full parent identities, checkout/HEAD, commit-targeting local/remote refs and tags (including annotated/nested tags), all stash entries, and a versioned continuation. Empty and detached repositories and linked-worktree HEADs are handled explicitly.
- History versions include checkout, HEAD, refs, stash reflog entries and shallow boundaries. Ref changes, stash changes or deepening invalidate old continuations. Uncommitted file edits do not invalidate history. Revalidate before/after each page; stale requests and output/timeout failures are explicit, not partial success.
- Continue using the panel's shared visible-document 3-second refresh timer, plus existing 500 ms polling during mutations. Manual refresh and history-specific retry remain available. No fixed total history cutoff; per-command history output is limited to 8 MiB / 15 seconds, with explicit errors.
- Refresh retains loaded depth, selection and scroll where possible, restarts pagination visibly, and explains missing selections. Late requests cannot overwrite a closed/replaced view; the server rejects responses from an old active project.
- History is a native disclosure with a keyboard-selectable listbox, ref/stash/HEAD labels, a working-changes shortcut, bounded DOM rows, horizontal scrolling and side/maximized/narrow layouts. Selecting a commit shows its subject, full ID, author and date; revision file browsing/diffs belong to later tickets.

### Verification

- Red/green authenticated HTTP coverage: real merge parents, annotated/nested tags, remotes, multiple stash entries, empty/detached repositories, linked-worktree/project isolation, late project responses, malformed/unauthenticated requests, changed-ref/shallow-boundary invalidation, and 10,000 actual commits without gaps or duplicates.
- The real-history fixture requires each 250-commit HTTP page below 5 seconds locally. This is a regression budget for the controlled fixture, not a cross-repository latency guarantee.
- Production renderer retains ticket 01's 10,000-row diamond fixture and worked merge/octopus/disconnected examples: first/later appends <200 ms, cumulative synchronous append work <1,000 ms, 20 keyboard steps <200 ms, JS heap growth <128 MiB, mounted rows <=80, final row reachable.
- Focused run: first append 0.4 ms, later pages 20.9 ms total, maximum append 0.9 ms, 20 keyboard steps 19.1 ms, approximately 4.4 MiB heap growth. These are synchronous DOM/layout measurements, not painted-frame guarantees.
- Real Git/HTTP Electron journeys run in desktop and side-tab configurations: refs/stashes, pending changes, continuation/retry, keyboard selection, horizontal overflow, auto/manual refresh, preserved selection/scroll, disappearing selections, detached HEAD, project switch, narrow/maximized modes and Light/Dark/normal/high-contrast visibility. Reduced motion is enabled. Existing staging/commit panel journey remains green.
- No installed-package or actual screen-reader certification is claimed; accessibility evidence covers named roles, selection, positions and DOM keyboard/focus behavior.
