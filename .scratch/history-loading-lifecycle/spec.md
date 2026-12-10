# Deepen the Git History loading lifecycle

Status: ready-for-agent

## Problem Statement

When users change the History scope, load older commits, or refresh after
repository changes, Git History must coordinate in-flight reads, pagination,
and selection. If those rules are spread across event handlers and
presentation behavior, maintainers have to reason across several transitions
to ensure that stale replies, queued refreshes, or a missing selected commit
do not produce confusing History behavior.

## Solution

Make History's loading lifecycle cohesive within the existing History module
seam. Keep its page and scope transitions, invalidation, queued refreshes, and
selection-retention decisions together, while preserving the existing
user-facing behavior and appearance.

## User Stories

1. As a Git panel user, I want History to load the initial page for the
   selected scope, so that the graph reflects the branch and filters I chose.
2. As a Git panel user, I want to load older pages without losing the already
   loaded history, so that I can browse further back.
3. As a Git panel user, I want changing the scope to discard results from the
   previous scope, so that stale commits do not appear in the new view.
4. As a Git panel user, I want refreshes during an active read to be handled
   consistently, so that the latest repository state is eventually reflected.
5. As a Git panel user, I want a forced retry requested during a read to remain
   queued, so that a transient failure can be retried without losing my action.
6. As a Git panel user, I want my selected commit and scroll position retained
   when that commit remains in refreshed history, so that refresh does not
   disrupt my place.
7. As a Git panel user, I want a clear existing indication when my selected
   commit is absent after a reload, so that I know I may need to load older
   history or choose another commit.
8. As a Git panel user, I want HEAD, parent, and stash navigation to load older
   pages when necessary, so that navigation can reach targets not yet loaded.
9. As a Git panel user, I want failed History reads to preserve the existing
   error and retry behavior, so that I can recover without ambiguity.
10. As a Git panel user, I want results from a prior checkout or a closed
    History view ignored, so that late replies cannot update an unrelated or
    inactive view.

## Implementation Decisions

- Deepen the existing History module; do not introduce a separately exposed
  loading module or a new adapter.
- Keep History's loading policy separate from the existing repository-refresh
  policy. History owns scoped page loading, queued refreshes, invalidation, and
  selection-retention decisions; the repository-refresh module continues to
  own repository-read invalidation and operation polling.
- Keep graph rendering, toolbar, details, and HEAD/parent/stash navigation in
  History presentation. The lifecycle coordinates loading needed by those
  behaviors.
- Preserve current user-visible behavior and appearance, scoped continuation
  tokens, selection retention, and synchronous graph updates.
- Keep private helper structure open to implementation; no public interface
  change is specified.
- Preserve runtime parity across desktop and VS Code side-tab use.

## Testing Decisions

- Test external behavior through the existing History renderer journey, not
  private helper state.
- Assert visible rows, selection, status, and navigation for scoped pagination,
  stale replies after scope or checkout changes and close, queued forced retry,
  retained or missing selection after reload, and navigation that needs older
  pages.
- Retain the existing repository-control tests for the scoped pagination
  protocol.
- Use the existing History renderer checks as prior art; they already cover
  queued retry and retained selection. The survey's initial claim that History
  had no direct renderer coverage was incomplete.

## Out of Scope

- Splitting graph lane construction from graph rendering.
- Adding another adapter or separately exposed loading module.
- Redesigning History's UI, messages, navigation, or error behavior.
- Changing repository-refresh policy or operation polling.
- Adding glossary terms or an ADR; no new domain concept or hard-to-reverse
  tradeoff was identified.

## Further Notes

- Architecture guidance for Git History behavior is in `architecture.md`; the
  relevant editor-independent language-analysis ADR does not apply.
- Survey report:
  `C:\Users\Marc\AppData\Local\Temp\architecture-review-20261210-173232303.html`.
