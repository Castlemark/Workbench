# 01: Group traceable desktop release notes

**What to build:** Generate a more useful desktop release changelog from conventional commit subjects while preserving legacy messages and traceability. Investigate external reuse options and follow the repository's reuse guidance before implementation.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Group `feat`, `fix`, and `perf` commits under Features, Fixes, and Performance. Omit recognized routine types `docs`, `test`, `refactor`, `build`, `ci`, `chore`, and `style`, except when marked as breaking.
- [ ] Place unrecognized subjects and `revert` commits under Other changes. Until ticket 02 provides the dedicated section, retain all header- or footer-marked breaking commits under Other changes, including their footer explanation where present, rather than hiding or duplicating them.
- [ ] Show each included commit once, with its human-readable subject, optional scope, and short hash. Omit the conventional type prefix; preserve unrecognized subjects.
- [ ] Explicitly indicate when there are no user-facing changes.
- [ ] Preserve the existing non-merge history range: since the latest stable version tag, or all history when there is no such tag. Keep manual version selection and the existing publishing flow.
- [ ] Exercise the release workflow's generator against temporary Git repositories, covering categories, scopes, hashes, legacy and revert fallback, breaking preservation, excluded types, empty results, tags, direct commits, and merge exclusion, without publishing a release.
