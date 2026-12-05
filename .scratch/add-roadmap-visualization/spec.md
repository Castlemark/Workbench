# Add roadmap visualization

Status: ready-for-agent

## Problem Statement

When I start a workflow from my project's roadmap, I have to copy its name and context into Workbench and then remove the item separately. Those two steps can get out of sync: I can leave already-started work on the roadmap or remove an item before its workflow exists.

## Solution

Show the active project's roadmap in the existing **Start a work item** dialog. Selecting a roadmap item previews its Markdown and fills the workflow name and context, which I can edit. **Create and remove from roadmap** creates a guided workflow and commits the new work item and roadmap removal together on the currently checked-out branch. Browsing, selecting, and cancelling do not change the project.

## User Stories

1. As a Workbench user, I want to browse my project's roadmap where I start a work item, so that I don't have to open a separate view.
2. As a Workbench user, I want the picker to reflect the active project, so that I don't start work from another project's roadmap.
3. As a Workbench user, I want roadmap items in file order, so that I can see them in the order the project maintains.
4. As a Workbench user, I want a rendered Markdown preview, so that I can read the details before choosing what to start.
5. As a Workbench user, I want the selected item to fill the name and context, so that I don't have to copy them by hand.
6. As a Workbench user, I want to choose the guided workflow type and edit the prefilled fields, so that I can adapt the work without changing which roadmap item I selected.
7. As a Workbench user, I want to clear the roadmap selection without losing my draft, so that I can create a work item without touching the roadmap.
8. As a Workbench user, I want to cancel without changing either the roadmap or the Work queue, so that I can explore without committing to work.
9. As a Workbench user, I want manual creation to keep working when the roadmap is missing or empty, so that a roadmap is never a prerequisite.
10. As a Workbench user, I want Workbench to retain the selection if I switch to Freestyle and explain why I can't submit, so that I don't silently lose the roadmap item's context.
11. As a Freestyle user, I want to be able to clear the selection and submit a manual work item, so that I can still start a title-only conversation.
12. As a Workbench user, I want the submit action to say that it removes the item, so that I know exactly what will change.
13. As a roadmap maintainer, I want only the selected section removed, even if multiple items share a heading, so that other work stays intact.
14. As a roadmap maintainer, I want a changed roadmap to require a refresh and reselection, so that Workbench never guesses which version to remove.
15. As a Workbench user, I want the removal and the new work item in one local commit on the branch I'm using, so that Git records the whole change together.
16. As a Workbench user, I want workflow branch creation to happen at the usual first step, so that starting from the roadmap doesn't change my delivery process.
17. As a Workbench user, I want a clear error if either target file already has local changes, so that they aren't accidentally included in the creation commit.
18. As a Workbench user, I want unrelated edits and staged changes preserved, so that I can keep working without reorganizing my worktree.
19. As a Workbench user, I want a failed write or commit to leave neither change applied, so that I can retry without losing an item or creating a duplicate.
20. As a Workbench user without a usable named branch, I want to read the roadmap and understand why I can't create from it, so that I can still start work manually.
21. As a Workbench user, I want the same behavior in the desktop window and VS Code side tab, so that changing surfaces doesn't change what the action does.

## Implementation Decisions

- The only roadmap source is the active project's root `ROADMAP.md`. Each actual level-two Markdown heading starts an item; its section ends at the next level-two heading or end of file. The heading names the item and the body supplies Markdown context. Nested headings remain in the body, and heading-like text in fenced code does not split sections. Remove the selected section without rewriting neighboring content or deleting the roadmap file.
- Extend the existing creation dialog and reuse the existing Markdown renderer. Show the optional picker in source order. Choosing an item previews it and fills the draft in one action when creation is available; if creation is restricted, browsing remains read-only. Keep the selection separate from the editable draft so changing the name or context does not retarget removal. Selecting or inspecting an item performs no write. Clearing preserves the draft.
- Normal validation still applies to the edited values. Roadmap-backed creation is guided-only; enforce that in the creation interface as well as in the dialog. Switching to Freestyle with a selection retains the selection and blocks submission until the user switches back or clears it. This supersedes automatic clearing.
- Extend the existing Workbench store and shared server path for reading roadmap items and submitting the optional selection with workflow creation. Within the store, validate the selection against the current roadmap and distinguish repeated headings without using the title alone. Reject a stale selection with instructions to refresh and reselect. Keep selection tokens out of persisted dashboard state.
- Use the existing dashboard revision and mutation protections. Before writing, require a usable named checked-out branch and no local changes in either target file. Extend the path-scoped Git commit helper to commit only the roadmap removal and dashboard update together on that branch. Keep roadmap parsing and creation recovery separate from workflow completion; preserve unrelated working-tree and index changes.
- Report success only after the commit succeeds. On a write or commit failure, recover both target files without overwriting changes made by someone else. Surface failures and any recovery blocker explicitly. A readable roadmap remains available for reference when Workbench cannot commit on a named branch; manual creation retains its existing behavior.
- **Decision during implementation:** The no-overwrite guarantee above is limited to cooperating Workbench dashboard writers and detected external changes. External editors and Git do not share the lock, so their changes in the check-to-write or commit window can be overwritten or included in the commit. Clearly warn users not to edit either target or run Git operations during creation; this supersedes the unconditional concurrent-edit guarantee.
- Use the shared renderer and server behavior across desktop and the VS Code side tab. Follow the project's UI motion guidance for any new reveal controls.

## Testing Decisions

- Use the existing Workbench store interface as the primary automated seam. Exercise discovery and workflow creation with actual Markdown, persisted dashboard state, and temporary Git repositories. Assert observable results (returned items, errors, file contents, work queue state, branch, commit contents, and staging), not parser tokens, internal calls, or command order.
- Cover file order, missing or empty roadmaps, fenced code, nested headings, duplicate headings, stale selection, the exact removal of one section, edited prefilled values, unchanged manual creation, and server-side rejection of roadmap-backed Freestyle creation.
- On success, verify one commit on the checked-out branch with exactly the two intended files and no workflow branch creation. Cover pre-existing staged and unstaged changes to each target, unrelated staged and unstaged edits, a readable roadmap without a named branch, and write or commit failures. Verify that failures leave no new work item, preserve the roadmap, and don't advance Git history.
- Verify behavior through the actual dialog on desktop and in the VS Code side tab: browse and preview, prefill and edit, clear and keep the draft, cancel without persistence, switch to and from Freestyle with a selection, handle unavailable Git and stale selections, and see the selected item disappear after successful creation.
- Prior art: existing Workbench store tests use real dashboard revisions, verify rollback on failed tracker updates, and use temporary Git repositories to assert path-scoped commits and preservation of unrelated staging. Prefer those patterns over introducing separate public parser and Git test seams.

## Out of Scope

- A separate roadmap screen, roadmap editing or reordering, alternate source files or formats, or a roadmap list stored in dashboard state.
- Adding a context field to Freestyle.
- Changing workflow branch creation, delivery, or completion; pushing, publishing, or opening a pull request from roadmap-backed creation.

## Further Notes

- Follow the [Workbench glossary](../../GLOSSARY.md) and [architecture guidance](../../architecture.md), including external reuse research before substantial implementation.
- Exact selection-token and recovery mechanics are implementation choices. The requirements are stable selection, no silent partial success, and preservation of unrelated user changes.
