# 05: Verify packaged experimental opt-in

**What to build:** Verify the opted-in experience in a clean packaged install for each independently authorized and tested target.

**Blocked by:** 04 (for the target under test)

**Status:** ready-for-agent

- [ ] Record exact SDK, runtime, plugin, platform, and build versions. Verify authorized acquisition without VS Code's cache and visible failure for missing, invalid, or incompatible assets.
- [ ] Verify development and packaged behavior in both the Workbench desktop window and local VS Code side tab. An unverified target stays unavailable.
- [ ] Verify users see the limitations before activation and that legacy accessibility, selected-window capture, and browser isolation still work unchanged.
- [ ] Keep results scoped to the experiment; do not advertise production or two-platform parity.

Parent: [Revised spec](../spec.md)
