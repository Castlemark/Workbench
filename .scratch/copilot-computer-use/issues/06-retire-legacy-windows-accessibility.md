# 06: Retire legacy Windows accessibility

**What to build:** Replace the legacy Windows selected-window accessibility path with the verified desktop computer-use plugin in the first plugin release.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] Confirm recorded replacement evidence for visible control reads, invoke, set-value, and vertical scroll under the agreed application-grant model, including the shared scope, consent, and cancellation gates.
- [ ] Remove the legacy accessibility registration, bridge, and only the obsolete accessibility-specific wiring, tests, and docs. Preserve screenshot paths until their own retirement and keep shared browser and chat behavior intact.
- [ ] Verify the old accessibility tool is no longer exposed, the replacement operates, and denial, policy blocks, and cancellation cannot invoke a legacy fallback.

Parent: [Approved spec](../spec.md)
