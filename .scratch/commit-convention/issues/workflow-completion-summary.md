# Adopt a commit message convention

## Changes
- Adopted Conventional Commit guidance for contributors and agents.
- Added grouped desktop release-note generation for Features, Fixes, Performance, Breaking changes, and Other changes.
- Preserved scopes and commit hashes, legacy and revert entries, release tag ranges, and merge exclusion.
- Configured release-version and Dependabot commits to use `chore`.
- Added contributor and agent documentation.

## Verification
- Added and ran focused temporary-Git-repository tests for release-note grouping, breaking changes, legacy fallbacks, tags, merge exclusion, empty notes, and automation subjects.
- **Release-note tests:** 5 passing.
- **Node suite:** 369 passing; 2 skipped.
- **Code review:** No blocking findings; the prior revert-prefix issue was resolved.

## Caveats
- Commit guidance is not enforced by CI.
- No push or pull request was performed.
