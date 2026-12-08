# 01: Graph renderer feasibility

Status: ready-for-agent
Blocked by: None (can start immediately)

**What to build:** Establish a proven, distributable approach for the Git panel's interactive commit graph before graph-dependent implementation begins.

- [ ] Compare an independently implemented native lane renderer with at least one maintained, license-compatible library. Check current maintenance, Workbench compatibility and license terms; do not copy Git Graph's implementation or restricted assets.
- [ ] Exercise merge and branch topology across pagination, lane stability, commit selection and accessible row interaction in a bounded proof of feasibility.
- [ ] Define and measure a reproducible large-history fixture and acceptance thresholds for responsiveness and resource use; record results, environment and limitations rather than claiming unmeasured performance.
- [ ] Record the selected approach and evidence in this ticket. If neither candidate meets the criteria, document the blocker and do not claim the graph gate is complete.
- [ ] Respect the [approved spec](../spec.md), including runtime parity and external reuse guidance. The proof is not a production feature or permission to expand scope.
