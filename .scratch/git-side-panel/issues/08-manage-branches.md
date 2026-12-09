# 08: Manage local and remote branches

Status: claimed
Blocked by: 03, 04

**What to build:** A user creates, checks out, renames and deletes branches or checks out a commit from the Git panel.

- [ ] Create a branch from a selected commit with optional checkout and supported replacement/force behavior; checkout local branches, commits and remote branches, and rename local branches. Represent detached HEAD and worktree checkout restrictions accurately.
- [ ] Delete local and remote branches, including a deliberate force-delete option and selected remote deletions. Require target-specific confirmation for deletion or replacement; revalidate before execution and preserve unrelated changes.
- [ ] Surface branch/ref names, targets, current checkout and results; respect existing Git protections, never automatically stash or overwrite local work, and do not allow unprompted network actions.
- [ ] Remote deletion uses existing Git credentials and visible OS helpers without storing credentials or waiting on invisible prompts; show progress, redact diagnostics and reconcile uncertain or partial outcomes before retry.
- [ ] Reuse typed action preparation, per-checkout/shared-ref coordination, operation lifetime and uncertain-result handling established by ticket 03. Cover actual outcomes, stale targets, linked-worktree conflicts and failures through the approved server and renderer seams.
- [ ] Follow the [approved spec](../spec.md). Merge/rebase/reset, push, fetch and pull belong to their respective tickets; optional checkout-and-pull is delivered with ticket 15.

## Work in progress

The native **Manage branches** dialog and shared action handlers are implemented. Branch checkout protects ignored local files as well as ordinary changes. Remote deletion is limited to one explicitly selected tracking ref, uses a lease bound to its last observed tip, and attempts read-only reconciliation as part of the confirmed action if the fetch and push destinations match.

Keep this ticket claimed. Local deletion and forced replacement recheck the snapshot under the Workbench operation lease and use native Git worktree safeguards, but do not atomically bind the command to the confirmed tip against a concurrent external Git writer. The spec review also identified possible parity scope for deleting a local branch alongside multiple selected remote branches; the current dialog handles one ref at a time. An outcome that cannot be reconciled is reported as uncertain and does not automatically retry.
