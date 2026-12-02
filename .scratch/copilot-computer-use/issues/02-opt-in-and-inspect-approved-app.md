# 02: Opt in and inspect one approved app

**What to build:** In an unreleased local Workbench session, let a user explicitly enable desktop computer use, grant one application access for the current session, and inspect its visible controls and text.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Default to off. Remember activation across Workbench restarts separately from grants. Keep plugin tools unavailable on unsupported hosts, under managed denial, or when the plugin is unavailable or unverified; make asset failures visible.
- [ ] Reuse the shared permission flow where supported. Identify the target app and explain application scope; deny or dismiss without exposing desktop content. A general chat permission mode is not an application grant. Policy and protected-target restrictions take precedence.
- [ ] Inspect only the granted application. No temporary access carries over to another or resumed session after release; denied, cancelled, and policy-blocked requests never fall back to legacy tools.
- [ ] Wire Stop, session release, and feature disablement through the shared lifecycle. Invalidate pending approvals and prevent further desktop actions after acknowledgement. Disabling hides the tools and does not erase saved grants when those are added.
- [ ] Cover Workbench-visible behavior through the Agent Hub fake-client seam and demonstrate the read flow with a disposable app. Keep legacy tools and do not ship this intermediate slice.

Parent: [Approved spec](../spec.md)
