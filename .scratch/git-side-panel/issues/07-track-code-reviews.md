# 07: Track code reviews

Status: ready-for-agent
Blocked by: 06

**What to build:** A user tracks which files in a commit or comparison they have reviewed and returns to that review later.

- [ ] Start, resume and end reviews for a commit or a two-commit comparison. Mark files needing review and mark a file reviewed when its diff is viewed or it is opened; preserve the last viewed file.
- [ ] Persist review progress across Workbench sessions, scoped to repository and immutable comparison identities. Support ending a specific review and all reviews; do not modify repository working files.
- [ ] Keep review state distinct across linked repositories and comparison targets, and do not offer reviews for mutable uncommitted changes. Follow the pinned reference's 90-day inactivity closure behavior.
- [ ] Verify persistence, review lifecycle and isolation through the authenticated interface and renderer journeys described in the [approved spec](../spec.md).
