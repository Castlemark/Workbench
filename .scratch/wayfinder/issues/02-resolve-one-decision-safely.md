# 02: Resolve one decision safely

**What to build:** Let a user resolve one ready Wayfinder decision at a time, retaining its answer and updating the map without losing concurrent changes.

**Blocked by:** 01

**Status:** claimed

**Worktree:** C:\Users\Marc\Git\workbench-wayfinder-02

- [ ] After charting is confirmed, the user can choose the single-decision path. The default is the lowest-numbered ready, unclaimed ticket; the user may request another eligible ticket.
- [ ] A blocked, already-claimed, closed, or out-of-scope ticket cannot be started, and a dependency is satisfied only when resolved.
- [ ] Claim a ticket before work begins and prevent competing sessions from claiming it twice. Handle research, prototype, grilling, and prerequisite-task tickets according to their type; human-in-the-loop work requires actual user input.
- [ ] Record the answer in its ticket and index it on the map. Add newly specifiable questions and their dependencies, remove graduated fog, and explicitly handle invalidated or out-of-scope tickets.
- [ ] Coordinate cooperating Workbench claims and tracker updates so changes are not silently lost. Detect external edits where possible, report conflicts or failures, and leave affected work unresolved when it cannot be integrated safely. Warn users not to edit the same tracker files externally during a save; non-cooperating edits between checks and replacement cannot be guaranteed safe.
- [ ] Show decision tickets, dependencies, and accurate statuses in the existing ticket display. After a run, the user confirms the outcome before repeating the path.
- [ ] Exercise eligible selection and overrides, human involvement, fog and dependency updates, competing claims, concurrent edits, failures, and displayed progress through the agreed test seams.
