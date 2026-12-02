# Freestyle workflow

Status: ready-for-agent

## Problem Statement

I want to work with an agent in a project without committing to a guided process. Workbench's guided workflows require me to follow a progress graph and trigger prescribed steps even when all I need is an ongoing conversation. I still want to find that conversation in the Work queue and pick it up later.

## Solution

Add **Freestyle** to the workflow picker. Creating a Freestyle workflow takes only a title and opens an empty inline chat beside the Work queue. The first message starts the item's only agent conversation. Selecting the item again restores that conversation instead of displaying a progress graph. Workbench continues to enforce its normal setup and chat permissions without managing Git branches for Freestyle.

## User Stories

1. As a Workbench user, I want Freestyle in the workflow picker, so that I can choose a conversation instead of a guided process.
2. As a Workbench user, I want to enter only a title, so that I can name a conversation without writing a separate brief.
3. As a Workbench user, I want creation to open an empty composer immediately, so that I can start typing without another action.
4. As a Workbench user, I want nothing sent until I send my first message, so that opening a chat does not start agent work.
5. As a Workbench user, I want the first agent turn to respond to my message instead of a generated workflow prompt, so that I set the agenda.
6. As a Workbench user, I want the Work queue to stay visible beside chat, so that I can switch between Freestyle and guided work.
7. As a Workbench user, I want chat instead of a progress graph or confirmation controls, so that I can proceed without prescribed steps.
8. As a Workbench user, I want an unsent Freestyle item to reopen with an empty conversation after reload, so that I can name work before starting it.
9. As a Workbench user, I want to resume the same conversation after selecting another item or restarting Workbench, so that I do not have to repeat my context.
10. As a Workbench user, I want a clear error if the saved session is unavailable, so that I do not mistake a new conversation for the original.
11. As a Workbench user, I want normal model, mode, and attachment controls, so that I can work the same way I do in other chats.
12. As a Workbench user, I want the same chat defaults and permission checks, so that switching workflow types does not change what the agent is allowed to do.
13. As a Workbench user, I want to stop a turn without finishing the item, so that I can follow up later.
14. As a Workbench user, I want Freestyle creation and chat to leave Git branch selection alone, so that I can ask questions or work on the branch I chose.
15. As a Workbench user, I want Freestyle to respect the project's existing setup gate, so that workflow availability is consistent.
16. As a Workbench user, I want guided items to retain their existing progress and controls, so that adding Freestyle does not disrupt ongoing work.
17. As a Workbench user, I want the same Freestyle behavior in the desktop app and VS Code, so that the host does not change how my work is saved or resumed.

## Implementation Decisions

- Treat a Freestyle workflow as a distinct, project-scoped Work queue item. It has no starting or current step, graph, step transitions, or completion actions. Do not model it as a fake step or reuse a repository setup session.
- Use the existing workflow picker, title validation, and queue selection. Persist creation before opening the composer. Creating and reopening a not-yet-started item does not create an agent session or deliver a message.
- Reuse the shared chat panel and the inline presentation used by repository setup. Do not carry over setup's prompt, Finish action, or queue-hiding behavior. Use existing chat settings, permission checks, attachments, transcript, and turn controls.
- Start the item session through the shared agent lifecycle on the first explicit send; later sends and cold reopen use the saved session identity. The first-send flow must not permit concurrent sends or retries to split the item across conversations. Distinguish an item that has never started from an item whose saved session fails to resume; preserve the saved link and surface the latter failure.
- Keep the existing repository setup gate for workflow creation, including server enforcement. Use existing project and chat authorization boundaries. Freestyle introduces no branch creation, checkout, or branch guard; it does not prevent deliberate Git actions initiated in the conversation under normal permissions.
- Preserve guided-workflow behavior and existing saved items. Share server and renderer behavior across desktop and VS Code, in development and packaged builds.

## Testing Decisions

- Use the existing authenticated HTTP integration seam with a test project and fake agent as the primary automated seam. Follow the project setup route tests, dashboard/workflow behavior tests, and Agent Hub's fake-session tests. Prefer assertions on externally observable responses, queue state, agent requests, transcript recovery, and Git branch state over internal fields or call ordering.
- Verify that creation is durable, sends nothing, and leaves Git unchanged. Verify that the first explicit send starts the conversation, repeated sends cannot start a second one for the same item, and reopening after reload restores chat from the same session. Cover reopening an unsent item separately from failure to resume a saved session.
- Verify standard permission handling and Stop behavior, setup gating, and guided workflow regression behavior. Use focused tests at existing lower seams only when the primary seam cannot observe the behavior directly.
- Smoke-check the picker, title-only creation, inline composer beside the queue, switch-away-and-back behavior, and absence of step or Finish controls in desktop and VS Code. Verify development and packaged parity without introducing a new UI harness.

## Out of Scope

- Finish, archive, delete, automatic completion, or other queue cleanup for Freestyle.
- Session replacement after loss, multiple conversations per item, or conversion between Freestyle and guided workflows.
- Repository setup bypass, automatic branching, Freestyle-specific chat defaults, and changes to existing guided workflows.

## Further Notes

Exact storage representation, migration needs, and HTTP contracts are left to implementation; they must preserve the agreed behavior and existing saved guided items. Complete the project's external reuse check before substantial implementation.
