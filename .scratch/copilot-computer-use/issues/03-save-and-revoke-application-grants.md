# 03: Save and revoke Workbench application grants

**What to build:** Let users explicitly save an application grant, use it in a later Workbench session, and revoke it for future sessions.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Offer deny, current-session access, and explicitly saved access. A saved grant is limited to the approved application and survives Workbench restarts and feature disablement.
- [ ] Never silently inherit CLI or other host grants. Managed policy and protected-target restrictions override both session and saved application grants.
- [ ] Let users see and revoke saved grants. A subsequent session must ask again after revocation. Explain that revocation does not stop a live run; users must use Stop for that.
- [ ] Exercise the save, reuse, isolation, and revoke flow through the Agent Hub seam and demonstrate it with a disposable approved application.

Parent: [Approved spec](../spec.md)
