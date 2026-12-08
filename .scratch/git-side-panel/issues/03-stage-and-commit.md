# 03: Stage and commit changes

Status: claimed
Blocked by: 02

**What to build:** A user reviews pending changes, stages whole files and commits exactly the index, without accidentally including newer unstaged edits.

- [ ] Show staged, unstaged, untracked and conflicted states, including files with changes in both index and worktree. Stage/unstage individual whole files and all eligible files; preserve unrelated changes and handle unborn HEAD, renames, deletes and unusual filenames.
- [ ] Commit only staged content with a nonempty message. Keep Commit separate from Push, preserve unstaged content and retain the draft on failure. Honor identity, hooks and signing; explain missing identity or failure without bypassing them. Do not offer hunk staging, amend or empty commits.
- [ ] Introduce typed action preparation/execution, freshness validation, checkout-scoped mutation serialization and shared-repository coordination where applicable. Reject stale targets and block conflicting known Workbench operations; do not claim to lock out external processes.
- [ ] Track running, successful, failed and uncertain outcomes independently of the view. Closing the panel does not cancel work; reopening shows its outcome and project switches cannot leak results. Surface progress and actionable errors.
- [ ] Use structured arguments, literal paths, validated inputs and bounded output; prevent traversal and untrusted client roots. Apply the [approved spec](../spec.md) safety and runtime parity rules to this and later mutations.
- [ ] Verify via authenticated server tests using temporary real repos/worktrees and renderer journeys, including mixed staged/unstaged files, failed hooks/signing, stale state, concurrent operations and panel/project lifecycle.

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
- Preserve configured identity, hooks and signing; close subprocess stdin and
  disable invisible Git editor waits. Mutations have a 120-second timeout and
  1 MiB output bound. Interrupted/output-limited commands and commit failures
  with changed or unreadable HEAD are uncertain, with inspection-before-retry
  feedback. No hook/signing bypass, auto-stash, push, amend or empty commits.
- Renames are represented as deleted/added paths. Staging and unstaging use
  literal NUL-delimited path input; unborn unstage changes only the index.
  Conflict resolution stays external; staging is allowed but ordinary commit
  cannot substitute for recovery Continue/Abort actions in ticket 09.

## Verification in progress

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
