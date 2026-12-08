# 04: Browse the commit graph

Status: ready-for-agent
Blocked by: 01, 02

**What to build:** A user browses real repository history in an interactive, incrementally loaded commit graph.

- [ ] Apply the proven approach from ticket 01; display commit relationships, branch and merge topology, HEAD, local and remote refs, tags, stashes and pending changes in side and maximized layouts. Include accessible labels and selection.
- [ ] Load older history incrementally without a fixed cutoff. History pages carry parent identities and continuation information; preserve correct topology and stable lanes across page boundaries.
- [ ] Refresh automatically for local external changes and offer manual refresh/retry; preserve selection and scroll when possible, explain disappearing selections, and restart or explicitly invalidate pagination rather than silently skipping history after refs change.
- [ ] Choose and record page size and refresh cadence with measurable responsiveness and completeness criteria. Expose incomplete/error states rather than presenting partial results as complete; do not perform implicit network fetches.
- [ ] Exercise real merge histories, tags, stashes, changed refs, empty/detached repositories, worktree isolation and project switches through the authenticated interface and renderer journeys, including the feasibility ticket's large-history thresholds.
- [ ] Follow the [approved spec](../spec.md), its reuse and runtime parity rules, and do not copy upstream implementation or assets.
