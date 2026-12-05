# 02: Create a guided workflow from a roadmap item

**What to build:** Turn a selected roadmap item into an editable guided workflow draft. The explicit **Create and remove from roadmap** action saves the work item and removes the selected section together in one local commit. If Workbench cannot safely make that commit, it explains why without reporting success.

**Blocked by:** [01: Browse and preview roadmap items](01-browse-and-preview-roadmap-items.md).

**Status:** resolved

- [ ] Selection fills the name and context. Both remain editable under normal validation, and changing them does not change which section will be removed. Clearing keeps the draft and restores manual creation. Selecting or cancelling does not persist changes.
- [ ] Switching to Freestyle retains the selection but blocks submission with an explanation until the user switches back or clears it. The creation interface also rejects roadmap-backed Freestyle requests.
- [ ] On submission, reject a stale selection and tell the user to refresh and reselect. Distinguish duplicate headings and remove only the selected section without rewriting neighboring content or deleting the roadmap file.
- [ ] Commit exactly the roadmap removal and dashboard state update on the named branch checked out at creation. Do not create the workflow branch early or publish anything. Preserve unrelated worktree edits and staging, and reject staged or unstaged changes to either target file before writing.
- [ ] If Workbench cannot commit on a named branch, keep the readable roadmap available for reference, explain the restriction, and allow manual creation. On a write or commit failure, recover both target files without overwriting concurrent edits; explain any recovery blocker and do not report success.
- [ ] Cover success, stale selections, dirty target files, unrelated staging, and failed writes or commits through the Workbench store interface with temporary Git repositories. Verify prefill, clearing, cancellation, the Freestyle guard, error handling, and the successful removal in both the desktop dialog and VS Code side tab.

## Answer

Implemented in commit `7328103914996e34db65a1ae076e1cb708172209`. Focused roadmap store tests and the automated Electron roadmap journey passed. Actual VS Code side-tab verification remains outstanding.

The user accepted a limitation to the original concurrent-edit guarantee: external edits or Git operations during creation can race the checks and be overwritten or included in the commit. The dialog warns users and the spec records the superseding decision.
