# 01: Share message rendering across chat and previews

**What to build:** Put the rules for turning normalized message and reasoning events into rows behind the existing transcript seam. Keep the main chat, history replay, read-only subagent previews, and the workflow completion preview looking and behaving as they do now. Bring callers over for this event slice without waiting for tool or request changes.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Main chat, subagent previews, and the workflow completion preview share message presentation rules for the events they already support. Messages, reasoning, and existing disclosures retain their order and appearance.
- [x] Main live reply and reasoning updates remain batched, flush on final events or turn end, and discard queued work on teardown or rebuild. History replay and auxiliary rendering remain synchronous.
- [x] Streaming follows the bottom for a pinned reader and leaves an unpinned reader in place. Reduced motion preserves the same content and controls.
- [x] Chat still owns send acknowledgments, session lifecycle, and workflow controls. No event transport or saved history changes.
- [x] Verify visible behavior in the existing chat and completion renderer journeys; run existing media checks if attachment rendering is touched.

## Answer

Landed in `b14c14f2`. The chat and completion renderer journeys and transcript media test passed on the workflow branch.
