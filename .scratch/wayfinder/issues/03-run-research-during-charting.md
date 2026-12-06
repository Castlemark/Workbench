# 03: Run research during charting

**What to build:** Automatically investigate research questions discovered during charting and retain their findings locally for later decisions.

**Blocked by:** 01, 02

**Status:** resolved

**Worktree:** C:\Users\Marc\Git\workbench-wayfinder-03

- [x] Charting automatically launches research identified in the map, using the existing claim and safe-update behavior.
- [x] Completed findings are saved locally, linked from their tickets, and reflected in the map; the ticket is resolved only after its result is safely recorded.
- [x] Pending, failed, or interrupted research remains unresolved and visible, with errors reported rather than treated as answers.
- [x] Research activity and ticket statuses appear in the existing ticket display. Charting does not automatically push research branches, publish findings, or open a pull request.
- [x] Exercise successful and failed research, linked local artifacts, overlapping tracker changes, live activity, and absence of automatic publication through the agreed test seams.

## Result

Implemented through `8cf7c49`. Focused tests and the research renderer journeys on desktop and side tab, plus the parallel renderer journey, passed on the integration branch.
