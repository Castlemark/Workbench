# 01: Create and chat in Freestyle

Status: claimed
Worktree: `C:\Users\Marc\Git\workbench-freestyle-01`

**What to build:** Pick Freestyle, give it a title, and start an ordinary agent conversation in the selected item's inline chat. The item stays in the Work queue and needs no workflow steps or branch setup.

Blocked by: None (can start immediately)

- [ ] In a configured project, Freestyle appears in the workflow picker. The existing title validation applies, and there is no Context field.
- [ ] Creating the item saves it to the Work queue and immediately opens the empty shared composer beside the visible queue. It shows no progress graph, step controls, generated prompt, or Finish action. Creating the item starts no agent session and sends nothing.
- [ ] The first explicit send starts the conversation with the user's message. Record the session identity durably; subsequent sends use it. Concurrent first sends and delivery retries cannot create a second conversation for the item.
- [ ] The shared chat provides the usual model, mode, permissions, attachments, transcript, and Stop behavior. Stopping a turn leaves the item available for a follow-up.
- [ ] Creation and chat do not create, switch, or enforce a Git branch. The existing repository setup gate still blocks creation at the server, and guided workflow creation and progress still work.
- [ ] Verify creation, session identity, normal permission handling, Stop, Git behavior, and setup gating through the existing authenticated HTTP integration seam with a fake agent wherever observable there. Verify the picker-to-chat flow in the shared UI.
