# 01: Graph renderer feasibility

Status: resolved
Blocked by: None (can start immediately)

**What to build:** Establish a proven, distributable approach for the Git panel's interactive commit graph before graph-dependent implementation begins.

- [x] Compare an independently implemented native lane renderer with at least one maintained, license-compatible library. Check current maintenance, Workbench compatibility and license terms; do not copy Git Graph's implementation or restricted assets.
- [x] Exercise merge and branch topology across pagination, lane stability, commit selection and accessible row interaction in a bounded proof of feasibility.
- [x] Define and measure a reproducible large-history fixture and acceptance thresholds for responsiveness and resource use; record results, environment and limitations rather than claiming unmeasured performance.
- [x] Record the selected approach and evidence in this ticket. If neither candidate meets the criteria, document the blocker and do not claim the graph gate is complete.
- [x] Respect the [approved spec](../spec.md), including runtime parity and external reuse guidance. The proof is not a production feature or permission to expand scope.

## Answer

### Selected approach

Use an independently implemented incremental commit-lane layout with SVG edges and a bounded viewport of accessible DOM rows. Keep lane reservations for unseen parents across append-only pages instead of recomputing a whole-graph layout. Rebuild on history invalidation in the production graph ticket. The proof is isolated from production; it does not add a panel, repository service or Git commands.

The user approved this test seam and comparison, requested broader MIT-library research first, and then explicitly chose native lanes versus Dagre after seeing the alternatives. No upstream Git Graph code or assets were used.

The native proof remains reproducible with `npm run test:renderer -- git-graph`. After the comparison was resolved, the user requested removing Dagre and its comparison harness. The original comparison is preserved in commit `f156f29`; its results are recorded below.

Ticket [04](04-browse-commit-graph.md) promotes the native renderer into the shared production module `src/git-history-graph.mjs`. The same journey now exercises that production module and styles, rather than a separate fixture implementation. Historical measurements below still describe this ticket's original proof.

### Scope and thresholds, declared before measurement

- A worked four-commit diamond, a separate octopus/disconnected component and parents arriving in later pages must retain topology and earlier vertex positions.
- Selection and focus must survive appending history; named options and keyboard selection must work across virtualized row boundaries.
- Deterministic generated history: 2,500 sequential diamonds, each comprising merge, main-side, topic-side and base commits; 10,000 commits total, 250 per page. This is a controlled topology fixture, not repository discovery or a random graph benchmark.
- Native cumulative page processing, including rendering calls, below 1,000 ms; each append and a 20-step keyboard-navigation sequence below 200 ms; renderer JS heap growth below 128 MiB; no more than 80 mounted commit rows. Reach the final row without a history cutoff.
- The Dagre comparison ran in a renderer worker with a 5,000 ms total deadline; failure or timeout was reported explicitly, not treated as a successful layout.

### Observed evidence

Windows x64, Electron 45.6.1, Chromium 156.0.8078.129, bundled Node 24.23.0. One measured run:

| Measurement | Native proof | Dagre 3.1.4 |
| --- | --- | --- |
| First 250 rows | 0.6 ms | 37.3 ms layout only |
| Next layout / remaining pages | 19.3 ms for all remaining native pages | 64.9 ms for 500-node layout |
| Largest native append | 0.8 ms | Not applicable |
| Earlier nodes moved between 250 and 500 | Zero by append construction, with renderer assertions on worked fixtures | Zero on generated fixture |
| Full 10,000 commits | Passed thresholds; 24 mounted rows at top | Failed: RangeError, maximum call stack size exceeded |
| JS heap growth | About 2.4 MiB | Not claimed |
| 20 keyboard steps | 13.3 ms | Not implemented |

These are local feasibility results, not cross-machine performance guarantees. The retained journey enforces the declared thresholds and prints fresh measurements on every run. Heap measurement uses Chromium's precise-memory flag and is not total RSS or GPU memory. Timing covers synchronous layout/DOM work, not a fully painted frame. Keyboard tests exercise DOM events and focus, not OS-level input or a screen reader.

The native timing includes appending/rendering whereas Dagre's timing is layout-only: these are not like-for-like speed measurements and establish no comparative speed ratio. Selection rests on meeting the native feasibility criteria and Dagre's explicit full-history failure, not on a claim that one implementation is faster.

The native lane proof preserves a row for each commit and exposes position/set-size labels while mounting only nearby rows; SVG paths crossing the viewport remain visible. Production work must still cover broader adversarial histories, horizontal overflow, filters/reordering, ref invalidation, reduced motion/themes, screen-reader verification and end-to-end Git/HTTP data. The proof is plain browser JavaScript without Electron/VS Code APIs; actual packaged desktop and side-tab integration remain ticket 04's responsibility.

### Alternatives and reuse research

- [Dagre](https://github.com/dagrejs/dagre), [MIT license](https://github.com/dagrejs/dagre/blob/master/LICENSE): current registry release 3.1.4, registry metadata modified 2026-11-24, active source and browser ESM bundle. A suitable maintained layout comparator with no UI framework requirement. Whole-graph layout does not provide the required commit-row UI or incremental lane contract; the measured full-history failure rules it out for this proof's selected approach. This does not claim Dagre cannot be adapted or used for other graph workloads.
- [Cytoscape.js](https://github.com/cytoscape/cytoscape.js), MIT, current source package 3.35.0: maintained general analysis/rendering library, but still requires custom commit-row ordering, lane placement and an accessible history list. Its generic graph UI does not remove this feature's difficult rules. Not benchmarked.
- [vis-network](https://github.com/visjs/vis-network), MIT or Apache-2.0: maintained general network renderer, but introduces a general canvas/network interaction model rather than Git's fixed-row incremental history. Not benchmarked.
- [Gitgraph.js](https://github.com/nicoespeon/gitgraph.js): MIT but explicitly archived and unmaintained since 2019, designed for illustrative diagrams rather than a real-history client. Rejected.
- [ELK.js](https://github.com/kieler/elkjs): general layered graph layout, but its source package declares EPL-2.0 or GPL-3.0-or-later, not the requested MIT alternative. Not selected.
- [neo-git-graph](https://github.com/asispts/neo-git-graph): active VS Code extension claiming MIT provenance from the original's last MIT commit, migrating its webview to Preact. Closer domain fit, but not a drop-in renderer; extraction and provenance assessment would be a different approach. The user explicitly chose to continue independent native/Dagre work rather than pursue that assessment. Its full provenance was not verified and no code was copied.
- Existing workflow-card graph rendering was inspected: card routing and workflow interaction do not supply commit-lane or append-only history rules. Reuse the established Electron renderer journey infrastructure rather than its layout algorithm.
- Current [Copilot SDK documentation](https://github.com/microsoft/copilot-sdk) concerns agent orchestration, not a deterministic commit-graph layout API; no SDK integration is needed for this proof.

### Verification

The renderer journey was developed red/green for initial rows, merge/pagination topology, accessible selection and bounded large-history rendering. Final verification and review results are recorded below before resolving this ticket.

- Full Node suite: 452 passed, 1 failed, 2 skipped. The failure is the existing preview activation test (`panel.matches is not a function`); it reproduces in isolation and both involved files are unchanged from the ticket's baseline. It is not fixed by this ticket.
- All 18 renderer journeys passed, including this proof. No repository-wide typecheck script is configured; JavaScript syntax checks passed for all three new modules.
- Two-axis review against approved baseline `5589d15`: Standards reported no findings. Spec review identified a missing first-page 200 ms assertion, now added, and non-equivalent timing scopes, now explicitly qualified above. No production implementation was added.
- Post-review focused journey passed with the explicit first-page bound: first append 0.4 ms, remaining pages 19.9 ms, max later append 0.8 ms, heap growth about 2.4 MiB, 20 keyboard steps 13.1 ms; Dagre again explicitly failed full-history layout with a stack overflow.
- Proof landed on `git-side-panel` in `f156f29`; review corrections and this resolution record follow on the same branch. No temporary worktrees were created. Remaining frontier: ticket 02 only; ticket 04 still depends on 02 as well as this resolved feasibility gate.
