# Deepen Git panel action submission

Status: ready-for-agent

## Problem Statement

Changes, History, and Fetch Remotes share Git action submission, but the
rules for freshness, execution, and feedback are spread across their modules.
This makes it hard to tell whether closing the Git panel stopped a prepared
action or only dismissed feedback for an action already sent for execution.
A lost response does not tell the user whether the repository accepted the
action.

## Solution

Give the Git panel one private submission module. Keep each action's
existing confirmation and feedback, but make dispatch the cutoff: closing
before execute prevents dispatch; closing after dispatch dismisses the old
feedback without cancelling or resending the request. When the same checkout
is visible again, use a fresh snapshot to reconcile the outcome without
reopening the old dialog.

## User Stories

1. As a Changes user, I want stage, unstage, and commit to keep their existing inline feedback, so that I can see what is busy without a new dialog.
2. As a Changes user, I want an unfinished or edited commit draft preserved, so that only a successful matching commit clears the submitted text.
3. As a History user, I want progress to begin after any required confirmation and follow the matching Git operation, so that an unrelated operation does not dismiss my progress dialog.
4. As a Fetch Remotes user, I want the existing progress and availability rules retained, so that the action feels unchanged.
5. As a Git panel user, I want existing action-specific confirmation rules retained, so that actions are neither executed without required consent nor given extra prompts.
6. As a Git panel user, I want closing the panel or dismissing a pending confirmation before dispatch to prevent execution, so that preparation alone does not change repository state.
7. As a Git panel user, I want a stale view, checkout, or repository version to invalidate preparation before dispatch, so that I do not act on an outdated target.
8. As a Git panel user, I want closing after dispatch to dismiss only the old feedback, so that an operation already underway is not cancelled or sent twice.
9. As a Git panel user, I want reopening the same checkout to show fresh repository state without reviving the old dialog or applying an older snapshot, so that I can trust what I see.
10. As a Git panel user, I want a lost execute response reconciled without assuming success or automatically retrying, so that I can decide what to do next.
11. As a Git panel user, I want a late reply from another checkout kept out of the current view, so that its progress or errors do not appear in the wrong place.
12. As a desktop or VS Code side-tab user, I want the same submission behavior in both runtimes, so that switching between them does not change what happens to my Git actions.

## Implementation Decisions

- Move the shared prepare, confirm, execute, and reconcile lifecycle out of Changes into a private Git panel module used by Changes, History, and Fetch Remotes. It owns submission busy state, freshness checks, and reconciliation. Do not copy the existing ordered callback chain; leave the private interface and state representation open.
- Dialogs retain action-specific authorization and wording. Changes retains commit drafts and inline indicators. History retains modal progress and existing error presentation.
- Before dispatch, require the originating view, checkout, and repository version to remain current. After dispatch, do not cancel or resend. If the same checkout is visible, reconcile from a fresh snapshot without restoring feedback from the dismissed view.
- A prepared or confirmed Git action is not a Git operation. A missing execute response does not prove acceptance or success. Use a matching operation identity when known; otherwise report only what repository evidence supports.
- Preserve server-side freshness and exact confirmation checks. Keep repository refresh responsible for read invalidation and operation polling; submission requests reconciliation through the existing refresh path.

## Testing Decisions

- Exercise the existing Git panel renderer seam through the Changes, branches, and reconciliation journeys. Assert visible feedback, commit drafts, dispatched requests, and resulting repository state rather than private methods or state.
- Add a pre-dispatch dismissal case: delay preparation, close or reopen the panel, then release the response and verify no execute request or stale feedback. Cover invalidation while confirmation is pending as well.
- Move the existing post-dispatch reconciliation journey's delay from preparation to execution. Verify one dispatch, no restored dialog, a fresh read on the same checkout, and rejection of an older reopen snapshot. Verify that late feedback does not reach a different checkout.
- Cover a lost execute response: use a fresh same-checkout snapshot, do not resend, and do not claim success without evidence. Retain the existing confirmation, progress, and draft coverage.

## Out of Scope

Repository execution and lease rules, server contracts, polling policy,
[History loading](../history-loading-lifecycle/spec.md), the separate ZIP
archive path, UI redesign, and changes to how the Improve architecture
workflow routes findings to the roadmap.

## Further Notes

The execute-dispatch cutoff supersedes the older reconciliation journey's
assumption that a preparation delayed across close and reopen may still
execute. See [Git action and Git operation](../../GLOSSARY.md#repository-control)
for the agreed domain terms. This spec does not implement the change.
