# Add a Wayfinder workflow

Status: ready-for-agent

## Problem Statement

When I have a goal but cannot yet see what must be decided to reach it, Workbench offers delivery-oriented workflows but no guided way to discover the route. I need to investigate uncertainties, retain decisions, and see what is ready to tackle next without confusing planning with implementing the goal.

## Solution

Offer a Wayfinder workflow in the workflow catalog. I define the destination, chart the decisions and uncertainties on a shared map, and work through ready decisions until the route is clear. I can resolve one decision at a time or work on independent decisions in parallel. Workbench keeps the map and supporting research local, shows progress in the existing ticket display, and lets me resume later. When the destination requires no further decisions, I receive a handoff rather than automatic implementation.

## User Stories

1. As a Workbench user, I want to select Wayfinder from the workflow catalog, so that I can start planning a route to a goal.
2. As a Workbench user, I want to supply my goal and context when starting Wayfinder, so that the workflow starts from my actual problem.
3. As a Workbench user, I want to agree on a destination for each effort, so that its scope and finish line are clear.
4. As a Workbench user, I want a destination that can be a plan, a specification, or a decision, so that Wayfinder fits different goals.
5. As a Workbench user, I want charting to discover decisions and their dependencies, so that I can see what must be settled first.
6. As a Workbench user, I want unresolved but not yet specifiable questions recorded as fog, so that future work is not mistaken for completed planning.
7. As a Workbench user, I want work beyond the destination identified as out of scope, so that it does not prevent completion.
8. As a Workbench user, I want charting to finish without creating a map when the route is already clear, so that a small problem does not require unnecessary artifacts.
9. As a Workbench user, I want a local map and decision tickets when the route needs investigation, so that decisions survive the conversation.
10. As a Workbench user, I want research identified during charting to start automatically, so that factual investigation can proceed while the map is being charted.
11. As a Workbench user, I want research findings saved locally and linked from the relevant ticket, so that I can inspect the evidence later.
12. As a Workbench user, I want finished research reflected in the map, so that subsequent decisions can use its findings.
13. As a Workbench user, I want failed or unfinished research to remain unresolved and visible, so that missing evidence is not mistaken for an answer.
14. As a Workbench user, I want research to stay local without automatic branch pushes, so that charting does not publish my work.
15. As a Workbench user, I want to confirm charting before advancing, so that I control the workflow transition.
16. As a Workbench user, I want to choose between resolving one decision and resolving independent decisions in parallel, so that I can choose a suitable pace.
17. As a Workbench user, I want the single-decision path to select the lowest-numbered ready, unclaimed ticket by default, so that the next step is predictable.
18. As a Workbench user, I want to request another ready, unclaimed ticket, so that I can prioritize a different decision.
19. As a Workbench user, I want blocked or already-claimed tickets excluded from selection, so that work does not start prematurely or twice.
20. As a Workbench user, I want the parallel path to dispatch independent ready tickets as a batch, so that unrelated decisions can progress together.
21. As a Workbench user, I want tickets claimed before work starts, so that concurrent agents do not work the same ticket.
22. As a Workbench user, I want parallel agents to coordinate their map and ticket updates, so that concurrent work does not silently overwrite decisions.
23. As a Workbench user, I want conflicts and failed claims reported and affected work left open, so that I can recover without trusting a false resolution.
24. As a Workbench user, I want to approve human-in-the-loop decisions, so that an agent never invents my preferences.
25. As a Workbench user, I want research, prototype, grilling, and prerequisite-task tickets handled according to their type, so that each question gets the appropriate method.
26. As a Workbench user, I want each answer recorded and indexed on the map, so that I can trace decisions to their context.
27. As a Workbench user, I want newly clarified questions turned into tickets and their dependencies recorded, so that the frontier advances as I learn.
28. As a Workbench user, I want resolved fog removed from the fog list when it becomes actionable, so that the map does not show the same question twice.
29. As a Workbench user, I want invalidated or out-of-scope tickets handled explicitly, so that they do not remain misleadingly actionable.
30. As a Workbench user, I want to repeat either decision path or switch between them after confirming a run, so that I can adapt as the frontier changes.
31. As a Workbench user, I want the existing ticket graph to show decision dependencies and live activity, so that parallel work is understandable.
32. As a Workbench user, I want blocked, claimed, failed, and finished work distinguishable, so that I know what can happen next.
33. As a Workbench user, I want an effort with unresolved in-scope decisions or fog to remain unfinished, so that a blocked route is not presented as complete.
34. As a Workbench user, I want to explicitly abandon an unfinished effort without claiming success, so that I can stop work honestly.
35. As a Workbench user, I want a concise handoff linking the map, decisions, and research when the route is clear, so that I can decide what to do next.
36. As a Workbench user, I want Wayfinder to stop at the agreed destination rather than automatically deliver it, so that planning does not silently become implementation.
37. As a Workbench user, I want my saved Wayfinder plan to reopen as Wayfinder after restarting Workbench, so that I can continue where I left off.
38. As a Workbench user, I want incomplete or uncertain saved progress to remain distinguishable from confirmed progress, so that reopening does not invent completed steps.
39. As a Workbench user, I want the same Wayfinder behavior in desktop and the VS Code side tab, so that my workflow does not depend on the surface.
40. As a user of existing workflows, I want their selection, progress, and tracker behavior preserved, so that adding Wayfinder does not disrupt ongoing work.

## Implementation Decisions

- Extend the existing guided workflow catalog, shared workflow state, and workflow presentation with Wayfinder. Its charting state branches to alternative single-decision and parallel-decision states; after either, the user confirms the outcome and may repeat or switch modes, or finish once the route is clear. Charting also permits confirmed completion without a map when the route is already clear. Do not advance or complete on an agent's assertion alone.
- The destination is agreed per effort and bounds the map. Planning is the default: Wayfinder resolves decisions and hands them off, rather than automatically producing a specification, implementing the goal, or launching another workflow. A route is clear only when no in-scope decisions or fog remain. A blocked or abandoned effort must not appear successfully complete.
- Reuse the local Markdown wayfinding tracker: a map with notes, decisions so far, fog, destination, and out-of-scope work; numbered decision tickets with type, status, dependencies, and answers. Store decision detail in its ticket and index it from the map. A dependency is satisfied only when resolved. New questions become tickets when they can be specified; remove graduated fog and update invalidated or out-of-scope tickets.
- Automatically launch research identified during charting and persist its findings locally with links from the corresponding tickets. Reflect completed results in the map. Failed, interrupted, or pending research remains unresolved and is reported; research must not silently turn a failed investigation into a decision. Unlike the upstream skill, do not automatically push research branches or publish a pull request.
- Use the existing ticket types: research, prototype, grilling, and prerequisite task. Agents must not invent user preferences; users may discuss human-in-the-loop decisions in their decision chats, or approve proposed answers by confirming the step. Complete step approves each proposed decision in a parallel batch, even without a separate answer in chat. This supersedes the requirement for a separate actual answer before resolution. A single-decision run chooses the lowest-numbered ready, unclaimed ticket unless the user requests another eligible ticket. The parallel path works on independent ready tickets, not unresolved dependencies.
- Claim a ticket before starting it. Coordinate parallel claims and map and ticket updates across participating Workbench sessions so that a ticket is not concurrently claimed twice and their updates are not silently lost. Recheck current tracker state when integrating results; preserve detected external changes, report conflicts, and leave affected tickets unresolved if a safe claim or update cannot be made. Do not describe a failed or incomplete batch as complete. External editors do not participate in this coordination and can change files between a check and replacement: warn users not to edit the same tracker files externally while a decision is being saved. This limitation supersedes the unconditional external-writer guarantee.
- Reuse and extend the existing ticket graph, status and dependency presentation, and subagent activity previews for Wayfinder, including charting research and both decision paths. Present blocked, active, resolved, and unfinished work accurately; do not treat a closed or out-of-scope ticket as a resolved prerequisite.
- Preserve the Wayfinder identity when discovering saved maps and reopening dashboard work. Reconstruct only progress supported by saved evidence, retain the distinction between inferred and confirmed transitions, and do not infer completion solely from an empty ticket list or resolved tickets while fog remains. Preserve existing behavior for other workflow types and existing trackers.
- Use the shared renderer and server paths in development and packaged builds, desktop and VS Code. Follow existing motion, accessibility, and workflow confirmation conventions. Respect the existing branch and permission rules; do not push, publish, or open a pull request as an automatic result of charting or resolving decisions.

## Testing Decisions

- Prefer externally observable behavior over implementation details. Use the existing Workbench store and agent-dispatch interfaces as the primary automated seam, with local tracker files and simulated agent outcomes. Exercise the existing renderer journey for catalog selection, workflow paths, ticket graph, and live activity. Use the shared behavior for both desktop and VS Code, and verify surface-specific integration where necessary.
- Cover charting with a map and without one; user-confirmed branching; single and parallel runs; repeating and switching paths; valid overrides; blocked and claimed tickets; and completion, abandonment, and handoff. Verify that pending decisions or fog prevent successful completion.
- Cover automatic local research, linked findings, successful resolution, and failed or interrupted research. Check that no automatic push or publication occurs and that human-in-the-loop proposals are not resolved without user confirmation, including when there was no separate answer in chat.
- Exercise competing Workbench claims and overlapping map updates, detected external changes, and failed writes. Verify no duplicate work or lost cooperating updates, no success-shaped failures, and that unresolved work remains visible and recoverable.
- Close and reopen work with saved Wayfinder maps and dashboard state, including incomplete, blocked, completed, and no-map cases. Check workflow identity and confirmed versus inferred progress, alongside regression coverage for existing workflows.
- Prior art includes the Workbench store workflow traversal and tracker tests, atomic file conflict tests, and the renderer journey's workflow picker, ticket graph, and subagent activity checks. Use temporary local fixtures and simulated agents rather than requiring live remote services.

## Out of Scope

- Automatically implementing the destination, writing a specification, or launching a delivery workflow after Wayfinder finishes.
- Automatically pushing research branches, publishing research, or opening pull requests.
- Replacing the existing ticket display with a separate parallel-management interface or changing the behavior of unrelated workflows.

## Further Notes

- Follow the Workbench glossary, local issue tracker guidance, and runtime parity and external reuse guidance.
- The accepted parallel-decision path supersedes the earlier proposal to permit only one ordinary decision per step. The upstream Wayfinder skill remains a reference, but this spec's local research and parallel decision behavior takes precedence.
- Exact concurrency mechanics, batch size, and presentation details are implementation choices subject to the safety and behavior requirements above.
