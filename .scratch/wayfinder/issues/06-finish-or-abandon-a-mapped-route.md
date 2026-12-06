# 06: Finish or abandon a mapped route

**What to build:** Let a user complete a clear Wayfinder route with a linked handoff or abandon an unfinished effort without presenting it as successful.

**Blocked by:** 02, 03, 04, 05

**Status:** resolved

- [x] After a confirmed single or parallel decision run, the user can finish only when no in-scope decisions or fog remain. An agent's assertion alone cannot complete the workflow.
- [x] Pending, failed, blocked, or claimed decisions and remaining fog prevent successful completion; closed or out-of-scope tickets do not satisfy unresolved dependencies.
- [x] A successful finish provides a concise handoff linking the map, decisions, and research without automatically writing a specification, implementing the goal, or starting another workflow.
- [x] A user can abandon an unfinished effort, which remains distinguishable from successful completion, including after reopening.
- [x] Existing completion, permission, and branch conventions remain intact; no automatic push, publication, or pull request is introduced.
- [x] Exercise both paths, clear and blocked maps, remaining fog, abandonment, the handoff, and reopening through the agreed store, dispatch, and renderer test seams.

## Result

Implemented in `f3356cc`. Focused Wayfinder tests and finish renderer journeys on desktop and side tab passed on the integration branch.
