# 05: Verify packaged experimental opt-in

**What to build:** Verify the opted-in experience in a clean packaged install for each independently authorized and tested target.

**Blocked by:** None (out of scope)

**Status:** wontfix

The maintainer moved the remaining packaged qualification out of scope for this feature. The Windows smoke-test result below stands; the unchecked qualification criteria are deferred, not passed.

- [ ] Record exact SDK, runtime, plugin, platform, and build versions. Verify authorized acquisition without VS Code's cache and visible failure for missing, invalid, or incompatible assets.
- [ ] Verify development and packaged behavior in both the Workbench desktop window and local VS Code side tab. An unverified target stays unavailable.
- [ ] Verify users see the limitations before activation and that legacy accessibility, selected-window capture, and browser isolation still work unchanged.
- [ ] Keep results scoped to the experiment; do not advertise production or two-platform parity.

Parent: [Revised spec](../spec.md)

## Comments

**2026-12-02 — Windows verification reported by the maintainer.**

- [x] Verify the experimental opt-in in a clean packaged Windows install in both the Workbench desktop window and the local VS Code side tab.

This confirmation covers the packaged Windows experience. Exact build details, asset failure cases, and legacy-tool regression checks were not included in the report. macOS arm64 acquisition is now available through explicit consent and a pinned SHA-256, but its live-use and packaged behavior have not been qualified; Workbench does not verify native signature or notarization.
