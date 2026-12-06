# 04: Resolve independent decisions in parallel

**What to build:** Let a user choose a parallel path that works a batch of independent ready decisions while preserving the shared map and the user's role in human decisions.

**Blocked by:** 02

**Status:** claimed

**Worktree:** C:\Users\Marc\Git\workbench-wayfinder-04

- [ ] After charting or a confirmed decision run, the user can choose the parallel path, and can repeat it or switch between single and parallel paths after confirming a run.
- [ ] Only independent ready, unclaimed tickets are dispatched; each is safely claimed before work starts and unresolved dependencies wait.
- [ ] Agents coordinate cooperating concurrent ticket and map updates without duplicate claims or silent lost updates. Detect external changes where possible and warn users not to edit the same tracker files externally during a save; non-cooperating edits between checks and replacement cannot be guaranteed safe. Failed claims, conflicting results, and interrupted work are reported and affected tickets remain unresolved.
- [ ] Human-in-the-loop tickets require the user's actual answers, even when other tickets run in parallel. A failed or incomplete batch is not reported as complete.
- [ ] Reuse the existing ticket graph and subagent activity display to show dependencies, concurrent work, statuses, and failures.
- [ ] Exercise parallel dispatch, competing claims, overlapping updates, external edits, failures, human input, and switching paths through the agreed test seams.
