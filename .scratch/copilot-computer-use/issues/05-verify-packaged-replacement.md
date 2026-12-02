# 05: Verify the packaged replacement on both platforms

**What to build:** Produce release evidence that desktop computer use works as specified in clean Windows x64 and macOS arm64 installs, without relying on VS Code's cache or private paths.

**Blocked by:** 03, 04

**Status:** ready-for-agent

- [ ] Use authorized, pinned, verified assets; document update and rollback behavior. Verify that missing, invalid, or incompatible assets fail visibly and leave plugin tools unavailable.
- [ ] Use real plugin runs in isolated profiles, record exact SDK, runtime, plugin, platform, and build versions, and verify parity between development and packaged builds and between the desktop window and local VS Code side tab.
- [ ] Verify explicit activation, disablement, policy and protected-target denial even with a grant, no action on decline or dismissal, session-grant lifetime, saved-grant reuse and revocation, and no inherited grants.
- [ ] With two windows of one app and a separate foreground app, verify app scope under focus, modal, and closed-target changes. Record pass/fail for supported interactions, legacy accessibility equivalents, and app-granted screenshots separately.
- [ ] Check Stop, session release, and feature disablement with pending approvals and controlled multi-action runs. Late answers must have no effect and no further action may occur after acknowledgement. Record Stop and release latency without imposing a fixed threshold.
- [ ] Retain and run browser consent, origin, and session-isolation regressions. Use the Agent Hub fake-client results for Workbench-visible behavior, not as evidence of plugin enforcement. Do not clear release or legacy removal gates without the required real-plugin evidence.

Parent: [Approved spec](../spec.md)
