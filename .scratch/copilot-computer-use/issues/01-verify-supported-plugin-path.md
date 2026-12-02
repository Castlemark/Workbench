# 01: Verify the supported plugin path

**What to build:** Produce an evidence-backed go/no-go for integrating GitHub's desktop computer-use plugin into local Workbench on Windows x64 and macOS arm64. Keep the existing desktop tools unchanged during feasibility work.

**Blocked by:** None (can start immediately)

**Status:** claimed

**Worktree:** `C:\Users\Marc\Git\workbench-computer-use-ticket-01`

- [ ] Record exact SDK, runtime, and plugin versions and evidence for supported activation and tool exposure, application identification and scope enforcement, Workbench-only saved application grants and revocation, managed policy, protected targets, and cancellation.
- [ ] Establish an authorized path to obtain pinned and verified assets on both targets and document the proposed update and rollback behavior. First-party VS Code usage and successful Windows registration are precedents, not proof.
- [ ] Use isolated profiles and disposable fixtures for any live checks. Distinguish documented contracts, observed behavior, and unverified assumptions.
- [ ] Unblock implementation only with a documented go on both targets. If any requirement cannot be established, record the blocker and keep downstream work gated; do not substitute private RPCs, direct helper invocation, or a partial rollout.

Parent: [Approved spec](../spec.md)

## Comments

**2026-12-02 — NO-GO (Windows x64 and macOS arm64).** [Research report](../supported-plugin-path.md). Public SDK registration and matching first-party release pins do not establish the required Workbench consent, policy, and cancellation contract or authorization to obtain and use the exact signed assets. Ticket remains claimed; downstream implementation and legacy tool retirement stay gated.
