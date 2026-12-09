# 08: Manage local and remote branches

Status: resolved
Blocked by: 03, 04

**What to build:** A user creates, checks out, renames and deletes branches or checks out a commit from the Git panel.

- [x] Create a branch from a selected commit with optional checkout and supported replacement/force behavior; checkout local branches, commits and remote branches, and rename local branches. Represent detached HEAD and worktree checkout restrictions accurately.
- [x] Delete one selected local or remote branch at a time, including a deliberate local force-delete option. Require target-specific confirmation for deletion or replacement; revalidate before execution and preserve unrelated changes.
- [x] Surface branch/ref names, targets, current checkout and results; respect existing Git protections, never automatically stash or overwrite local work, and do not allow unprompted network actions.
- [x] Remote deletion uses existing Git credentials and visible OS helpers without storing credentials or waiting on invisible prompts; show progress, redact diagnostics and attempt to reconcile uncertain outcomes before recommending a retry.
- [x] Reuse typed action preparation, per-checkout/shared-ref coordination, operation lifetime and uncertain-result handling established by ticket 03. Cover actual outcomes, stale targets, linked-worktree conflicts and failures through the approved server and renderer seams.
- [x] Follow the [approved spec](../spec.md). Merge/rebase/reset, push, fetch and pull belong to their respective tickets; optional checkout-and-pull is delivered with ticket 15.

## Answer

The native **Manage branches** dialog and shared action handlers are implemented. Branch checkout protects ignored local files as well as ordinary changes. Remote deletion is limited to one explicitly selected tracking ref, uses a lease bound to its last observed tip, and attempts read-only reconciliation as part of the confirmed action if the fetch and push destinations match.

On 2026-12-09 the user confirmed one-branch-at-a-time deletion and accepted the assumption that no external Git process mutates local refs during a Workbench branch action. Local deletion and forced replacement still recheck the snapshot under the Workbench lease and use native Git worktree safeguards. The lease does not exclude external Git writers. This decision does not weaken the remote expected-tip lease or remove stale-target checks. An outcome that cannot be reconciled is reported as uncertain and does not automatically retry.

Implementation: `02fb5a4`, hardened in `5c000de`. Four focused real-Git HTTP tests passed, and the Git panel and History renderer journeys passed on desktop and side tab. The decisions above close the two remaining spec review findings.
