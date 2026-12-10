# I2: Git History loading lifecycle

## Delivered

- **Branch:** `improve-2`, through `26a6633`. [Ticket 01](01-localize-history-loading-lifecycle.md) is resolved under the [approved spec](../spec.md).
- **Loading:** Consolidated scoped pagination, stale-reply invalidation, queued refreshes, and selection-retention decisions within History. Presentation still owns graph rendering, scrolling, focus, and navigation; repository-wide refresh and operation polling were unchanged.
- **Follow-up:** Shared the synthetic renderer fixture and replaced the fixed toolbar width allowance with the measured action-group width. Motion was unchanged.

## Verification

- **History renderer:** Passed in desktop and VS Code side-tab modes. Coverage includes scoped pagination, stale replies, queued forced retry, selection after reload, and older-page navigation. The review fix added checks that HEAD and stash targets are absent before navigation and selected and focused after loading.
- **Other checks:** During implementation, repository History protocol tests passed (9/9) and panel-refresh tests passed (4/4). Panel-refresh checks also passed after the simplification, and the standalone 10,000-commit graph renderer proof passed.
- **Re-review:** No blocking findings at `26a6633`.

## Caveat

- **Broader Git panel suite:** The run stalled after the desktop persistence/lifecycle and Files/preview scenarios passed. It was stopped and not rerun during re-review.
