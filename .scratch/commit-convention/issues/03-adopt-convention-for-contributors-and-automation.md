# 03: Adopt the convention for contributors and automation

**What to build:** Help contributors and agents write commit messages that produce useful release notes, while keeping routine automated version and dependency bumps out of those notes.

**Blocked by:** 01: Group traceable desktop release notes; 02: Highlight breaking changes.

**Status:** ready-for-agent

- [ ] Document Conventional Commit headers, optional scopes, breaking markers and footer explanations with examples, and explain which types appear in the generated notes and how unrecognized messages and reverts are handled.
- [ ] Make the same guidance discoverable to contributors and agents; do not reject nonconforming commits or pull requests in CI.
- [ ] Configure the release-version commit and Dependabot commit messages to use `chore`, and verify their resulting subjects are treated as routine internal changes.
- [ ] Preserve existing release versioning and publishing behavior; do not rewrite history or alter published releases.
