# 02: Exercise experimental opt-in and lifecycle with fixtures

**What to build:** Demonstrate the opt-in-to-inspection flow using a fake SDK client and fixture asset. Do not expose the real plugin.

**Blocked by:** 01

**Status:** claimed

**Worktree:** `C:\Users\Marc\Git\workbench-computer-use-opt-in`

- [ ] Default to off. Explain application-grant and cancellation limitations before opt-in. Honor known managed-policy denials and keep tools unavailable when Workbench cannot determine whether policy permits the experiment.
- [ ] Use supported SDK registration and lifecycle interfaces; test Workbench-visible behavior at the Agent Hub seam. Never treat general chat approval as an application grant.
- [ ] Verify Stop, release, and disablement request cancellation and invalidate Workbench-owned approvals; disablement prevents new use. Do not present an SDK acknowledgement as proof the native helper stopped.
- [ ] Keep existing browser isolation and legacy desktop behavior unchanged. Never route a denied, cancelled, or policy-blocked request through legacy tools.

Parent: [Revised spec](../spec.md)
