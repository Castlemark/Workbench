# 02: Reopen Freestyle conversations

Status: resolved

**What to build:** Return to a Freestyle item from the Work queue and pick up the same inline conversation. If the saved session is unavailable, see an error rather than a replacement conversation.

Blocked by: 01

- [ ] Switching away and back restores the original transcript and allows a follow-up in the same conversation. Reloading or restarting Workbench and selecting the item does the same.
- [ ] Reopening a durable item that has never sent a message shows an empty composer without starting an agent session.
- [ ] If a saved session cannot be resumed, chat surfaces the failure and preserves the original session link. Reopening or retrying never silently starts a replacement conversation.
- [ ] Use the existing authenticated HTTP integration seam with a fake agent to verify cold recovery, unsent reopen, and missing-session behavior.
- [ ] Smoke-check the full create, chat, switch, and reopen path in desktop and VS Code, in development and packaged builds. The queue stays visible and Freestyle shows no step or Finish controls; selecting a guided item still shows its usual progress and controls.

## Comments

The authenticated HTTP tests and both renderer fixture configurations passed on
`feature/freestyle`. The Windows development and unsigned packaged hosts passed
unsent create-and-reopen checks through the desktop UI and side-tab HTTP. The
isolated VS Code preview timed out; the live VS Code journey and live Copilot
turns were not verified. The user approved resolving the ticket with this gap
documented.
