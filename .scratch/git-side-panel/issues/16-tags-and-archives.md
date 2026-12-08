# 16: Manage tags and archives

Status: ready-for-agent
Blocked by: 04, 13

**What to build:** A user manages tags and exports a selected branch or tag as an archive.

- [ ] Create lightweight or annotated tags on a selected commit, with message/signing as configured and optional explicit push to selected remotes. Inspect annotation details; delete local tags and optionally selected remote tags; push tags to selected remote(s).
- [ ] Confirm deletion, replacement or force operations with the exact repository, ref, destination and consequences; any forced push must use an explicitly checked lease rather than unrestricted force. Revalidate targets and use shared network/uncertain-outcome handling.
- [ ] Create an archive from a selected local or remote branch or tag, choose its destination explicitly and report errors without modifying the checkout. Do not silently overwrite an existing destination.
- [ ] Verify signed/annotated and lightweight tag behavior, remote deletion/push, stale refs, overwrite protection and actual archive contents using temporary repositories and renderer journeys per the [approved spec](../spec.md).
