# 02: Open the Git panel

Status: resolved
Blocked by: None (can start immediately)

**What to build:** A user opens a repository-aware Git panel from the header and can maximize, restore and close it without losing dashboard context.

- [x] Toggle a fixed-width right panel via the header branch; maximize across the dashboard beneath the header, restore prior selection and scroll, and return to the unchanged dashboard on close. Use expanded mode in a narrow viewport; do not resize the side panel or enter OS fullscreen.
- [x] Discover the enclosing checkout of the selected project, including project subfolders; identify the checkout and correctly distinguish linked worktrees, unborn HEAD, detached HEAD, non-repositories and missing Git. Never accept arbitrary client-supplied repository roots.
- [x] Establish the shared authenticated repository-control service and read-only versioned snapshot contract with canonical checkout/common-repository identities. UI and service must not mix late results across project changes; manual refresh and visible errors are available.
- [x] Use shared theme, accessibility and reduced-motion behavior; verify keyboard/focus behavior and both desktop and VS Code side-tab runtimes. Choose and document a measurable fixed width and narrow-layout threshold and verify usability.
- [x] Exercise observable behavior through the authenticated local server with real temporary repositories and existing renderer journeys, including worktrees, project switches, unavailable states and authorization.
- [x] Follow the [approved spec](../spec.md); the panel need not yet contain a commit graph or mutating actions.

## Implementation decisions

- Side mode is **480 CSS pixels**; viewports **below 1,000 CSS pixels** use expanded
  mode. Maximize fills the dashboard below the retained header, not OS fullscreen.
  At 360 pixels the Refresh/Close controls remain inside the panel.
- Reuse the existing Git subprocess boundary, authenticated server routing, shared
  theme roles and surface/reduced-motion patterns. General repository reads live
  separately from workflow-record commit/delivery rules. The previously approved
  native renderer decision is unchanged; Dagre remains removed.
- `GET /api/repository` accepts no parameters and uses only the active project's
  enclosing checkout. Its available snapshot carries canonical `checkout`,
  `commonDirectory` and worktree-specific `gitDirectory`, `head`, `changes`,
  `refs`, `activeOperation`, and an opaque `version`. Unavailable states distinguish
  missing Git from a non-repository; other failures surface through normal server
  error reporting and visible Refresh/retry feedback.
- The version hashes the observed metadata/status/ref snapshot, **not file bytes**.
  Reads are observations, not an atomic Git transaction or a guarantee against
  external writes. Later mutation tickets must revalidate exact content and
  targets, not treat this token as sufficient destructive-action safety.

## Verification

- TDD at the approved HTTP and Electron renderer seams. Four temporary-repository
  HTTP cases cover subfolders, unborn/named/detached HEAD, linked-worktree identity,
  status/ref version changes, a real merge conflict, unavailable states,
  authorization, forbidden root parameters and late project-switch responses.
- `npm run test:renderer -- git-panel` passes in desktop and side-tab modes:
  toggle/maximize/restore/close, expanded narrow layout, focus return and Escape,
  nonzero scroll retention, stale-response rejection after close/reopen, read
  errors/retry, missing-Git feedback, and light/dark normal/high-contrast status
  readability. Behavioral checks use reduced motion; the normal-motion close
  path also reaches its final hidden state. Escape uses DOM keyboard events, not
  OS input; this is not a screen-reader or installed-package certification.
- `npm run test:renderer -- git-panel dashboard` passes; changed JavaScript
  modules pass `node --check`.
- Full Node suite: **456 pass, 1 fail, 2 skip**. The unchanged pre-existing preview
  case, `a preview activation cannot finish after a reopen or reanchor`, still
  fails with `panel.matches is not a function`. It was reproduced before this
  ticket; preview code/tests are outside this change.
- Two-axis review baseline approved by the user: `204218a` (Dagre removal).
  Reviewed implementation commit: `cf81a8c3e05bb8f4e84d8268a432cc05c17840f4`.
- Full renderer run: 18 of 19 journeys passed; completion caught a changed header
  fallback label. Preserved the existing fallback, then reran `completion` and
  `git-panel`: both passed (panel in desktop and side-tab). All 19 journeys have
  passing evidence, but not from a single all-green run. HTTP cases and client
  syntax checks also passed again after the correction.

## Review

- **Standards:** one finding: `claimed` is absent from the general triage table.
  Dismissed because this work item's explicit workflow instructions require
  `claimed` before implementation and `resolved` after verified landing; changing
  those statuses would violate the governing workflow. No smell findings.
- **Spec:** no findings for this ticket's acceptance boundary.
- No graph, file browser, staging, mutations, live refresh, or network actions
  were added. Those remain with their numbered tickets.

## Resolution

Implementation landed on `git-side-panel` in `cf81a8c`; compatibility correction
landed in `bf2bd4e940f2910b1a5ffe1ebb01727eef7d155e`. The completion and panel
journeys passed again on that committed branch before resolution.

Full-suite logs are retained outside the checkout at
`C:\Users\Marc\.copilot\session-state\b7dd2266-23df-4f7d-ba77-a64158705653\files\ticket-02-node-tests.log`
and `ticket-02-renderer-tests.log` in the same folder. Focused reproduction
commands are above.

Remaining unblocked frontier: **03: Stage and commit**, **04: Browse commit
graph**, **05: Browse files and diffs**. No other ticket was started. No temporary
worktrees were created; the dashboard artifact remains excluded and uncommitted.
