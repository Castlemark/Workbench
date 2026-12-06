# 01: Start and chart Wayfinder

**What to build:** Offer Wayfinder in the workflow catalog so a user can agree on a destination and chart a local map of decisions, dependencies, and fog, or confirm a clear route without a map.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] A user can select Wayfinder, provide a goal and context, and agree on a destination that bounds the effort.
- [x] Charting a foggy route produces a local map with destination, notes, decisions so far, fog, and out-of-scope work, plus numbered decision tickets with types and dependencies.
- [x] When the route is already clear, the user can confirm completion and receive a concise handoff without creating a map or automatically starting delivery work.
- [x] Charting does not advance merely because an agent asserts it is complete; the user confirms the outcome. A mapped route is not presented as successfully complete while decisions or fog remain.
- [x] Research questions remain visible and unresolved until research is handled; automatic research is delivered by ticket 03.
- [x] The shared behavior works in desktop and the VS Code side tab, and existing workflow behavior remains intact.
- [x] Exercise catalog selection, charting with and without a map, confirmation, and persistence through the agreed store, dispatch, and renderer test seams.

## Result

Implemented in `59bb41f`. The implementer reported the full Node test suite and renderer journey passing; targeted workflow and project tests also passed on the workflow branch.
