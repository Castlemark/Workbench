# 02: Exercise experimental opt-in and lifecycle with fixtures

**What to build:** Demonstrate the opt-in-to-inspection flow using a fake SDK client and fixture asset. Do not expose the real plugin.

**Blocked by:** 01

**Status:** resolved

- [x] Default to off. Explain application-grant and cancellation limitations before opt-in. Honor known managed-policy denials and keep tools unavailable when Workbench cannot determine whether policy permits the experiment.
- [x] Use supported SDK registration and lifecycle interfaces; test Workbench-visible behavior at the Agent Hub seam. Never treat general chat approval as an application grant.
- [x] Verify Stop, release, and disablement request cancellation and invalidate Workbench-owned approvals; disablement prevents new use. Do not present an SDK acknowledgement as proof the native helper stopped.
- [x] Keep existing browser isolation and legacy desktop behavior unchanged. Never route a denied, cancelled, or policy-blocked request through legacy tools.

Parent: [Revised spec](../spec.md)

## Answer

Landed in `9383a4963a746ccc4e1df461853149b9164c61c4`. The Settings renderer journey passed in the ticket worktree, and all 130 acquisition, Agent Hub, and browser tests passed on the workflow branch. The results cover fixtures and Workbench behavior, not native helper behavior. No real plugin or production source was configured.
