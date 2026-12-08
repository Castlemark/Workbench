# 03: Stage and commit changes

Status: resolved
Blocked by: 02

**What to build:** A user reviews pending changes, stages whole files and commits exactly the index, without accidentally including newer unstaged edits.

- [x] Show staged, unstaged, untracked and conflicted states, including files with changes in both index and worktree. Stage/unstage individual whole files and all eligible files; preserve unrelated changes and handle unborn HEAD, renames, deletes and unusual filenames.
- [x] Commit only staged content with a nonempty message. Keep Commit separate from Push, preserve unstaged content and retain the draft on failure. Honor identity, hooks and signing; explain missing identity or failure without bypassing them. Do not offer hunk staging, amend or empty commits.
- [x] Introduce typed action preparation/execution, freshness validation, checkout-scoped mutation serialization and shared-repository coordination where applicable. Reject stale targets and block conflicting known Workbench operations; do not claim to lock out external processes.
- [x] Track running, successful, failed and uncertain outcomes independently of the view. Closing the panel does not cancel work; reopening shows its outcome and project switches cannot leak results. Surface progress and actionable errors.
- [x] Use structured arguments, literal paths, validated inputs and bounded output; prevent traversal and untrusted client roots. Apply the [approved spec](../spec.md) safety and runtime parity rules to this and later mutations.
- [x] Verify via authenticated server tests using temporary real repos/worktrees and renderer journeys, including mixed staged/unstaged files, failed hooks/signing, stale state, concurrent operations and panel/project lifecycle.

## Implementation decisions

- Extend the shared repository-control service and Git subprocess boundary,
  as approved for this ticket. Do not reuse workflow-record `commit --only`
  semantics: the panel's ordinary `git commit` records the existing index.
- `POST /api/repository/prepare` accepts typed `stage`, `unstage` or `commit`
  actions and a snapshot version. Whole-file paths must match eligible entries
  in that snapshot; omitting paths selects all eligible files. `execute` accepts
  only a server-issued, single-use preparation ID. Preparations expire after
  60 seconds; each service retains at most 32 pending preparations.
- Strengthen freshness with index object IDs and changed-file content hashes
  (including symlink targets and submodule HEAD). This supersedes ticket 02's
  metadata-only token. Bound changed content to 64 MiB total; explain excess
  explicitly, never silently omit it. Git remains authoritative and external
  processes are not locked out; revalidation is not an atomic filesystem snapshot.
- Acquire exclusive ownership by canonical common Git directory before checking
  freshness and running a mutation. This conservatively serializes index-only
  actions across linked worktrees too. Existing workflow branch creation,
  record commits, roadmap commits and delivery use the same reentrant ownership.
- Operation outcomes are checkout-scoped and retained across panel closure and
  project-service replacement during the current process. The HTTP execute
  response acknowledges a running operation, not success. Poll every 500 ms
  only while an open panel observes a running operation; this is not general
  external-change auto-refresh (later tickets).
- Retain the last submitted commit message per checkout while a commit is
  running, failed or uncertain, so a fresh project view can restore it. Clear it
  on success. Unsubmitted edits stay in the mounted view across mode changes
  and panel closure; this is not durable draft storage across app restarts.
- Preserve configured identity, hooks and signing; close subprocess stdin and
  disable invisible Git editor waits. Mutations have a 120-second timeout and
  1 MiB output bound. Interrupted/output-limited commands and commit failures
  with changed or unreadable HEAD are uncertain, with inspection-before-retry
  feedback. No hook/signing bypass, auto-stash, push, amend or empty commits.
- Renames are represented as deleted/added paths. Staging and unstaging use
  literal NUL-delimited path input; unborn unstage changes only the index.
  Conflict resolution stays external; staging is allowed but ordinary commit
  cannot substitute for recovery Continue/Abort actions in ticket 09.
  Exclude unresolved conflicts from both individual Unstage and Unstage all;
  resetting their index entries must not masquerade as conflict resolution.

## Verification

- TDD at the already-approved authenticated HTTP/real-repository and Electron
  renderer seams. Focused HTTP cases cover mixed-content commits, same-status
  content/index staleness, unsupported inputs, missing identity, hook/signing
  failure, output-limit uncertainty, unborn staging/unstaging, literal unusual
  names, renames/deletes, concurrent execution, linked-worktree ownership,
  blocking real workflow branch creation, and project-view replacement.
- Renderer journey covers staged/unstaged mixed files, untracked/conflict labels,
  whole-file staging, commit failures preserving the draft, and a commit outcome
  after close/reopen, in desktop and side-tab modes. Existing shell/motion checks
  remain. New/changed JavaScript modules pass syntax checks; no repository-wide
  typecheck script exists.
- User-approved review baseline: `86522e6b5503c36bf39f22b59892fcfebdcdc63d`.
  This separate commit records the previously approved toolbar icon/motion
  refinements, not another implementation ticket.
- Full Node suite: **464 pass, 1 fail, 2 skip**. The unchanged pre-existing
  `a preview activation cannot finish after a reopen or reanchor` still fails
  with `panel.matches is not a function` in preview code outside this ticket.
- Full Electron suite: **all 19 journeys passed**. After review corrections,
  all **12** repository-control HTTP cases and the desktop/side-tab panel journey
  pass again, including conflict-safe Unstage, draft restoration after a fresh
  navigation and reopening during action preparation.
- Evidence retained outside the checkout in
  `C:\Users\Marc\.copilot\session-state\b7dd2266-23df-4f7d-ba77-a64158705653\files\`:
  `ticket-03-node-tests.log`, `ticket-03-renderer-tests.log`,
  `ticket-03-focused-node-tests.log`, `ticket-03-focused-renderer-tests.log`.

## Review

Review of `5434eb6` against user-approved `86522e6`:

- **Standards:** no findings.
- **Spec:** one medium finding: Unstage could clear unresolved conflict index
  entries without resolving the worktree. Added a failing HTTP regression, then
  excluded conflict paths from backend and UI unstage eligibility. Regression
  verifies the unmerged index entries remain intact.
- Additional lifecycle checks preserve submitted drafts in replacement project
  services and refresh operation progress when the panel reopens while
  preparation is still pending. These passed at the approved seams.
- General graph/file browsing, push, discard/clean, recovery controls and external
  auto-refresh remain excluded from this ticket and assigned to later tickets.

## Resolution

Landed on `git-side-panel` in `5434eb6` and corrected in
`6baec6728953ae3e14b27e8f0d20d24e81b0fe17`. On that committed branch, all 12
repository-control HTTP cases, the desktop/side-tab panel journey and changed
module syntax checks passed before setting this ticket resolved.

No temporary worktrees were created. Dashboard state remains excluded and
uncommitted. No push, PR or dashboard advancement.

Remaining unblocked frontier: **04: Browse the commit graph**, **05: Browse
current files and diffs**, **12: Discard or clean pending changes**.
