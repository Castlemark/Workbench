# 02: Highlight breaking changes

**What to build:** Give users a dedicated, informative view of breaking changes in generated desktop release notes.

**Blocked by:** 01: Group traceable desktop release notes.

**Status:** ready-for-agent

- [ ] Place commits marked breaking by a header `!` or a `BREAKING CHANGE:` footer in a dedicated Breaking changes section, including otherwise omitted internal types.
- [ ] Include the footer explanation and migration guidance when present. A header marker without a footer remains visible.
- [ ] Render each breaking commit only once, not also under its ordinary category or Other changes, while retaining its scope and short hash.
- [ ] Exercise both markers, their combination, footer explanations, omitted types, and single placement through the release-note generator against temporary Git history.
