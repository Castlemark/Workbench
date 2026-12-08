# 03: Stage and commit changes

Status: ready-for-agent
Blocked by: 02

**What to build:** A user reviews pending changes, stages whole files and commits exactly the index, without accidentally including newer unstaged edits.

- [ ] Show staged, unstaged, untracked and conflicted states, including files with changes in both index and worktree. Stage/unstage individual whole files and all eligible files; preserve unrelated changes and handle unborn HEAD, renames, deletes and unusual filenames.
- [ ] Commit only staged content with a nonempty message. Keep Commit separate from Push, preserve unstaged content and retain the draft on failure. Honor identity, hooks and signing; explain missing identity or failure without bypassing them. Do not offer hunk staging, amend or empty commits.
- [ ] Introduce typed action preparation/execution, freshness validation, checkout-scoped mutation serialization and shared-repository coordination where applicable. Reject stale targets and block conflicting known Workbench operations; do not claim to lock out external processes.
- [ ] Track running, successful, failed and uncertain outcomes independently of the view. Closing the panel does not cancel work; reopening shows its outcome and project switches cannot leak results. Surface progress and actionable errors.
- [ ] Use structured arguments, literal paths, validated inputs and bounded output; prevent traversal and untrusted client roots. Apply the [approved spec](../spec.md) safety and runtime parity rules to this and later mutations.
- [ ] Verify via authenticated server tests using temporary real repos/worktrees and renderer journeys, including mixed staged/unstaged files, failed hooks/signing, stale state, concurrent operations and panel/project lifecycle.
