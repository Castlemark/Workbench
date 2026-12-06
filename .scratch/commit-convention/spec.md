# Commit convention and desktop release notes

Status: ready-for-agent

## Problem Statement

Workbench users need to understand what changed in a desktop release. The current changelog lists every non-merge commit subject verbatim, so user-facing improvements and fixes are mixed with internal work and inconsistent descriptions. Contributors and agents have no shared commit convention that makes those changes reliably distinguishable.

## Solution

Adopt Conventional Commits as contributor and agent guidance and use that convention to produce grouped, user-focused desktop release notes. Preserve unrecognized history rather than silently losing changes, and keep each entry traceable to its commit.

## User Stories

1. As a Workbench user, I want release notes to highlight new features, so that I can discover useful capabilities.
2. As a Workbench user, I want fixes grouped together, so that I can find resolved problems.
3. As a Workbench user, I want performance improvements grouped together, so that I can see relevant speed or efficiency changes.
4. As a Workbench user, I want breaking changes highlighted separately, so that I notice compatibility impacts before updating.
5. As a Workbench user, I want a breaking change's explanation and migration guidance included when provided, so that I can respond to it.
6. As a Workbench user, I want a breaking commit listed only once, so that I do not mistake it for multiple changes.
7. As a Workbench user, I want routine internal changes omitted from the main notes, so that user-visible changes are easier to find.
8. As a Workbench user, I want unrecognized commit subjects retained under Other changes, so that legacy or nonconforming changes are not silently lost.
9. As a Workbench user, I want reverts included under Other changes, so that a potentially user-visible reversal remains visible.
10. As a Workbench user, I want a clear message when a release has no user-facing changes, so that I know the notes were generated intentionally.
11. As a Workbench user, I want commit subjects without their type prefixes, so that the notes read naturally.
12. As a Workbench user, I want an optional commit scope retained, so that I can tell which area a change affects.
13. As a Workbench user, I want each entry to retain its short commit hash, so that I can trace it back to its source.
14. As a contributor, I want an established commit format with examples, so that I can write messages the generator understands.
15. As a contributor, I want to use an optional scope, so that I can identify the affected area.
16. As a contributor, I want to mark a breaking change in the header or footer, so that the release notes highlight its impact.
17. As a contributor, I want guidance to explain which types are included or omitted, so that I can choose a type matching the user-facing outcome.
18. As an agent, I want the same commit guidance as contributors, so that my commits produce useful notes.
19. As a maintainer, I want the convention to be guidance rather than a CI gate, so that existing contributors and bots are not blocked by nonconforming history.
20. As a maintainer, I want Workbench's release-version commits categorized as routine internal work, so that future notes are not cluttered by version bumps.
21. As a maintainer, I want Dependabot commits categorized as routine internal work, so that future notes are not cluttered by dependency bumps.
22. As a maintainer, I want notes to cover non-merge commits since the latest stable desktop version tag, so that the release includes direct pushes as well as pull-request commits.
23. As a maintainer, I want the first release to cover all non-merge history, so that it does not depend on a previous tag.
24. As a maintainer, I want existing manual release versioning and publishing preserved, so that the convention does not change release operations.
25. As a maintainer, I want malformed or legacy messages to remain visible, so that adoption does not require rewriting history.

## Implementation Decisions

- Use Conventional Commit headers such as `feat: add roadmap search` and `fix(chat): preserve reconnect`, with an optional scope. Document the convention and its release-note consequences for contributors and agents.
- Extend the existing desktop release-note generation used by the publishing workflow; do not introduce a separate release system.
- Group `feat`, `fix`, and `perf` entries as Features, Fixes, and Performance. Omit recognized routine types `docs`, `test`, `refactor`, `build`, `ci`, `chore`, and `style`, unless the commit is breaking.
- Group breaking commits separately when marked with `!` in the header or a `BREAKING CHANGE:` footer. Include the footer's explanation when present, and render each breaking commit only once in the breaking section.
- Put unrecognized subjects and `revert:` entries under Other changes. Do not silently drop nonconforming or historical commits.
- Render one entry per included commit, without its type prefix, retaining any scope and short hash. If no entries qualify, explicitly say there are no user-facing changes.
- Retain the current range: non-merge commits since the latest stable `vX.Y.Z` tag, or all non-merge commits when there is no such tag. Keep manual version selection and the existing publishing flow.
- Configure Workbench's release-version commit and Dependabot commit messages to use `chore`. Do not reject nonconforming commits or pull requests in CI.
- Before implementation, research external reuse options under the repository's reuse guidance; evaluate them against these behaviors and the existing release workflow.

## Testing Decisions

- Test observable release-note output, not parser internals or formatting implementation details. Use the highest practical seam: invoke the generator used by the desktop release workflow against temporary Git repositories without publishing a release.
- Cover categories, optional scopes, header and footer breaking markers and explanations, single placement of breaking commits, excluded internal types, unrecognized and revert fallback, individual hashes, and the empty-result message.
- Exercise actual tagged and untagged history, direct commits, merge exclusion, stable-tag selection, and commits before and after the selected tag. Verify the configured release-version and Dependabot messages follow the agreed convention.
- Use the existing Node test runner and temporary Git-repository patterns as prior art, including `test/agent-hub.test.mjs`. Avoid a live GitHub release or network dependency in automated tests.

## Out of Scope

- Rewriting existing commits, retroactively changing published release notes, or requiring every historical commit to conform.
- CI enforcement of commit-message formatting.
- Automatic version selection, changes to tagging or publishing policy, and a replacement release system.
- Combining multiple commits into a single release-note entry.

## Further Notes

This spec records the decisions confirmed during the shape step. The existing generator currently emits non-merge subjects verbatim; preserving unrecognized messages during adoption prevents silent loss of potentially user-visible changes. No implementation or external reuse selection has yet been approved.
