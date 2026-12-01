# 02: Prove macOS self-update feasibility

Status: claimed
Worktree: C:\Users\Marc\Git\workbench-update-02
Type: research

**What to build:** Establish whether an Apple Silicon Workbench user can self-update under current ad-hoc signing and normal Gatekeeper behavior. Record the evidence and recommendation for the conditional macOS path in the [approved spec](../spec.md).

**Blocked by:** None (can start immediately).

- [ ] Research public examples and primary platform/updater documentation. Identify candidate mechanisms, required release artifacts, and signing or installation constraints.
- [ ] To recommend enabling self-update, demonstrate a reproducible upgrade between representative ad-hoc-signed Workbench packages on Apple Silicon under normal Gatekeeper enforcement. A source build or an upgrade that requires bypassing OS trust checks is not sufficient.
- [ ] Record the tested environment, artifacts, results, limitations, and a clear viable/not-proven recommendation. If evidence or test access is insufficient, record what is missing and keep the manual fallback.
- [ ] Do not enable a production updater in this ticket. Its outcome does not gate the manual fallback or Windows/Linux delivery.
