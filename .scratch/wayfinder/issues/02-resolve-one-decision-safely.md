# 02: Resolve one decision safely

**What to build:** Let a user resolve one ready Wayfinder decision at a time, retaining its answer and updating the map without losing concurrent changes.

**Blocked by:** 01

**Status:** resolved

- [x] After charting is confirmed, the user can choose the single-decision path. The default is the lowest-numbered ready, unclaimed ticket; the user may request another eligible ticket.
- [x] A blocked, already-claimed, closed, or out-of-scope ticket cannot be started, and a dependency is satisfied only when resolved.
- [x] Claim a ticket before work begins and prevent competing sessions from claiming it twice. Handle research, prototype, grilling, and prerequisite-task tickets according to their type; Complete step may approve a proposed human decision without a separate answer in chat, superseding the earlier requirement for such an answer.
- [x] Record the answer in its ticket and index it on the map. Add newly specifiable questions and their dependencies, remove graduated fog, and explicitly handle invalidated or out-of-scope tickets.
- [x] Coordinate cooperating Workbench claims and tracker updates so changes are not silently lost. Detect external edits where possible, report conflicts or failures, and leave affected work unresolved when it cannot be integrated safely. Warn users not to edit the same tracker files externally during a save; non-cooperating edits between checks and replacement cannot be guaranteed safe.
- [x] Show decision tickets, dependencies, and accurate statuses in the existing ticket display. After a run, the user confirms the outcome before repeating the path.
- [x] Exercise eligible selection and overrides, human involvement, fog and dependency updates, competing claims, concurrent edits, failures, and displayed progress through the agreed test seams.

## Result

Implemented through `461d6b7`. Focused Wayfinder tests and the chat and dashboard renderer journeys passed on the integration branch. Interrupted or rejected claims require the recovery described to the user.
