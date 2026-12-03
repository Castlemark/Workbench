# Deepen the chat transcript module

Status: ready-for-agent

## Problem Statement

People rely on Workbench to show what the agent did, which requests they answered, and what delegated work produced. Today, the rules that turn agent events into transcript rows are split between chat and the transcript module. A presentation fix can require changes in both places, making it harder to preserve the same behavior in live chat, reopened history, and previews.

## Solution

Deepen the existing chat transcript module so the rules for presenting messages, tools, subagents, and resolved requests sit together. Users should see no change in appearance or behavior. Chat still owns the session, workflow controls, and handling of requests that need a live answer.

## User Stories

1. As a Workbench user, I want my messages and the agent's replies in their existing order, so that I can follow the conversation.
2. As a user reopening a chat, I want the transcript to retain its established order and grouping, so that I can pick up where I left off.
3. As a user watching an agent work, I want tool activity to appear as it starts, so that I can tell what the agent is doing.
4. As a user reviewing repeated tool actions, I want their existing summary groups to remain expandable, so that I can inspect individual results.
5. As a user reviewing a tool action, I want late permission decisions to associate with the correct action, so that I can tell what was approved.
6. As a user reviewing similar-looking requests, I want unrelated rows to stay separate, so that matching text doesn't imply a relationship.
7. As a user answering an agent request, I want it to remain in the main chat's request panel, so that I can answer without searching the transcript.
8. As a user paging through pending requests, I want unfinished inputs to survive paging, so that I don't lose my work.
9. As a user reviewing a resolved request, I want its summary to retain its original transcript position, so that I can understand what led to it.
10. As a user following delegated work, I want to preview a subagent's activity without leaving the main chat, so that I can see the details in context.
11. As a user asked to approve a delegated action, I want to answer in the main chat, so that read-only previews never become a second place to respond.
12. As a user finishing a workflow, I want its completion preview to render the existing transcript content without exposing chat controls, so that I can follow the summary.
13. As a user watching live replies and reasoning, I want updates batched as they are today, so that streaming remains responsive.
14. As a user reading replayed history or an auxiliary transcript, I want rows rendered synchronously as they are today, so that I don't have to wait for a live rendering frame.
15. As a user following the latest reply, I want the transcript to keep following the bottom, so that I can read new text as it arrives.
16. As a user reading earlier rows, I want streaming replies to leave my scroll position alone, so that I don't lose my place.
17. As a user with reduced motion enabled, I want the same transcript content and controls without nonessential motion, so that I can use chat comfortably.
18. As a Workbench maintainer, I want one place to change event-to-row rules, so that I can fix presentation without duplicating decisions across views.

## Implementation Decisions

- Deepen the existing transcript seam; do not add a forwarding module or a new event transport. Share event-to-row rules across main chat, read-only subagent previews, and the workflow completion preview where those events are already supported. Sharing rules does not mean adding capabilities to a preview.
- Use normalized events with only the presentation context needed. Keep row identities and associations, grouping, and preview presentation state behind the transcript seam. Exact method names and payload shape are left to implementation.
- Keep session lifecycle and recovery, send acknowledgments, workflow controls, and interactive request handling in chat. Keep the existing pending-request paging interface. The transcript places resolved summaries; it does not dispatch answers or authorize requests.
- Preserve runtime-ID associations, including late permission decisions and delegated tool activity. Do not infer request-to-tool relationships from visible text. Preserve existing ordering and grouping rules, including placement of resolved summaries at their original positions.
- Preserve animation-frame batching for live replies and reasoning in main chat, including final-event flushes and discarding queued renders on teardown or rebuild. Keep history replay and auxiliary rendering synchronous. Preserve scroll-follow and reduced-motion behavior.

## Testing Decisions

- Use the existing renderer journeys as the primary seam. Drive live and replayed events through the existing fixtures and assert visible rows, order, disclosure behavior, request controls, and scroll position. Do not assert on private row maps or helper call order.
- Start with the chat and completion journeys; use the Freestyle journey to check that shared transcript behavior did not change. Run the existing media checks if attachment rendering is touched.
- Cover live/replay order and grouping, late and delegated permission associations, unrelated requests with similar text, the original placement of resolved requests, and the main chat remaining the only place to answer delegated requests. Check read-only subagent and completion previews and pinned versus unpinned scrolling during batched updates.
- Reuse existing scenarios where they already cover an outcome. Add a focused renderer scenario only where an agreed guarantee is otherwise unguarded. Use the existing transcript grouping, request-card, preview, and streaming checks as prior art.

## Out of Scope

- Visual redesign, new row types, and new interactions.
- Changes to event transport, normalization, saved history, session recovery, or send acknowledgments.
- Changes to workflow controls, request permissions or dispatch, and pending-request paging behavior.
- Reopening the Freestyle lifecycle consolidation or refactoring unrelated chat responsibilities.

## Further Notes

The existing [architecture guidance](../../architecture.md#grouping-and-replay) describes transcript behavior to preserve. This is a behavior-preserving refactor; the target is better locality and leverage at the existing seam, not fewer files or lines by themselves.
