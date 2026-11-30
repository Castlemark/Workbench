# 07: Restore .NET projects without silent downloads

**What to build:** Let the .NET language adapter restore a project when analysis needs it, without allowing the session permission mode to grant consent for package downloads.

**Blocked by:** 06: Approve and verify missing prerequisites in chat.

**Status:** resolved

- [ ] Needed restore follows the session permission mode and uses local packages when sufficient. External package downloads wait for separate approval in the requesting chat, including in Allow all.
- [ ] The original request resumes after successful restore and any needed reload, without running a build.
- [ ] If restore is denied, cancelled, or fails, results report the affected analysis as unavailable or identify the omitted scope if other analysis can still run. Other session capabilities remain usable.
- [ ] Tool/session tests simulate a local-only restore and both authorized and blocked package downloads without contacting real feeds.

## Comments

Implemented in `2d011a5`; verification and reuse of validated local package assets improved in `77305e3`. Tests use real project fixtures and simulated feeds.
