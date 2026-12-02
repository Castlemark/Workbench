# 03: Authorize and pin Workbench's real asset source

**What to build:** Establish a Workbench-managed download path for the real plugin. Track eligibility separately for each target. Bundling is deferred.

**Blocked by:** None (authorization can proceed alongside fixture work)

**Status:** needs-info

- [ ] Document authorization from the rights holder or applicable terms for the exact route and target. Public availability or first-party use alone is not authorization.
- [ ] Record compatible SDK, runtime, and plugin versions, trusted source, per-target digests, expected publisher signing identity, and update and rollback behavior.
- [ ] Do not fetch or bundle any real plugin before authorization applies to that route and target. Any later download requires explicit user consent.
- [ ] Keep unauthorized or unverified targets unavailable. Workbench-managed saved application grants are out of scope.

Parent: [Revised spec](../spec.md)
