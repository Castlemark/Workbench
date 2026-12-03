# 02: Bring tool activity and subagent previews behind the transcript seam

**What to build:** Extend the shared event-to-row path to tool activity and delegated work. People should still see a tool when it starts, inspect grouped results, and open a read-only subagent preview without leaving main chat.

**Blocked by:** 01

**Status:** claimed

**Worktree:** `C:\Users\Marc\Git\workbench-transcript-02`

- [ ] Tool start and completion update the corresponding rows using runtime IDs. Existing summary ordering, counts, and independently expandable results are preserved.
- [ ] Delegated events appear under the correct subagent. Its launch row, activity, outcome, and read-only preview behave as before in live chat and replay.
- [ ] The transcript module owns tool-row and subagent preview presentation state. Chat retains session and workflow controls. Preview surfaces gain no new capabilities.
- [ ] Verify observable tool and subagent behavior with the existing chat and completion renderer journeys. Existing request behavior stays intact while request summaries still use the old path.
