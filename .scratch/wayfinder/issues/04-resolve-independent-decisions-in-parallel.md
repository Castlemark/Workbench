# 04: Resolve independent decisions in parallel

**What to build:** Let a user choose a parallel path that works a batch of independent ready decisions while preserving the shared map and the user's role in human decisions.

**Blocked by:** 02

**Status:** resolved

- [x] After charting or a confirmed decision run, the user can choose the parallel path, and can repeat it or switch between single and parallel paths after confirming a run.
- [x] Only independent ready, unclaimed tickets are dispatched; each is safely claimed before work starts and unresolved dependencies wait.
- [x] Agents coordinate cooperating concurrent ticket and map updates without duplicate claims or silent lost updates. Detect external changes where possible and warn users not to edit the same tracker files externally during a save; non-cooperating edits between checks and replacement cannot be guaranteed safe. Failed claims, conflicting results, and interrupted work are reported and affected tickets remain unresolved.
- [x] Complete step approves proposed human-in-the-loop decisions in the parallel batch, even without separate answers in chat, superseding the earlier requirement for such answers. A failed or incomplete batch is not reported as complete.
- [x] Reuse the existing ticket graph and subagent activity display to show dependencies, concurrent work, statuses, and failures.
- [x] Exercise parallel dispatch, competing claims, overlapping updates, external edits, failures, human input, and switching paths through the agreed test seams.

## Result

Implemented through `debbd11`. Focused Wayfinder tests passed on the integration branch. The parallel renderer journey passed on retry after an initial timeout; the implementer also reported the full suite passing.
