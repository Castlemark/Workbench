# Which transcript actions should group?

**Recommendation:** Group shell follow-ups first, then subagent follow-ups.
Keep existing permission/action and repeated-action summaries. Don't infer
that one tool used another tool's result just because they ran close together.
Workbench now folds consecutive identified PowerShell output reads under the
command when possible. It also counts adjacent successful local lookups in
mixed summaries, without claiming a causal link between them.

## Scope and evidence

This covers the action families Workbench renders and the relationships exposed
by the installed Copilot SDK's generated event schema (`session-events.d.ts`,
SDK 1.0.34). `toolName` is an open string: MCP servers, extensions and custom
tools can add names, so the inventory is by family and linkage, not an
exhaustive list of names. See the
[event normalizer](../src/agent-events.mjs#L101) for the allow-listed payloads
and the [renderer](../src/chat-transcript.mjs#L50) for presentation categories.

## Combination matrix

| Combination | What actually links the rows | Recommendation |
| --- | --- | --- |
| Adjacent completed rows of the same kind, title and outcome | Same display key; no claim of causality | **Keep.** Existing repeated-action counts. [Renderer](../src/chat-transcript.mjs#L1369) |
| Permission decision(s) + authorized tool; adjacent repeats of that pair | Matching `toolCallId`; repeated pairs use the same presentation key | **Keep.** This includes shell, file, URL, MCP and other permission kinds when the ID is present. A permission shared across several calls stays separate. [Renderer](../src/chat-transcript.mjs#L1482), [permission matching](../src/chat-transcript.mjs#L1532) |
| Ask-user call + its question card | Explicit call ID carried by the request | **Keep** the existing merge. [Renderer](../src/chat-transcript.mjs#L615) |
| Edit + its changed files, or tool + its output/media | Data arrives on that call's result | **Keep** as details of the same action. Not a reason to merge subsequent reads or edits. [Result normalization](../src/agent-events.mjs#L125), [media handling](../src/agent-events.mjs#L294) |
| Shell start + output polling, sending input, or stopping | A shared `shellId` where supplied; Workbench already uses it for `read_powershell` previews | **Do first.** Start with output reads; include input/stop when their payloads identify the same execution. Never absorb `list_powershell` into a single command. [Normalizer](../src/agent-events.mjs#L260), [shell preview test](../test/agent-hub.test.mjs#L4581) |
| Subagent dispatch + lifecycle notifications | `subagent.started.toolCallId` identifies the spawning call | **Keep.** Work within the existing dispatch/child transcript structure. [Renderer](../src/chat-transcript.mjs#L864) |
| Subagent dispatch + reading from or writing to that subagent | `read_agent` / `write_agent` `agent_id`, normalized as `targetAgentId` | **Do next.** Associate the follow-ups with the agent, without mixing the child transcript into the parent or obscuring the difference between resumed turns. Keep list calls separate. [Normalizer](../src/agent-events.mjs#L108), [agent result handling](../src/chat-transcript.mjs#L833) |
| Find/search/list + view; web search + fetch; LSP results + file read | No forwarded link says the second call used the first result. A matching path or URL is not proof. | **Don't link causally.** Local lookups can share display-only counts; keep each original row. Don't infer links for search → edit, edit → verify/test, or separate runs of identical commands. [Normalized start and result fields](../src/agent-events.mjs#L108) |
| Browser navigation + click/read/screenshot; desktop computer-use sequences | No supported operation-level link in the renderer. A shared page or application can host unrelated actions. | **Keep separate.** Preserve access to screenshots and approvals. [Event policy](../src/agent-events.mjs#L160) |
| Workflow run + calls, plan + calls, or intent/status + nearby calls | Workflow `runId` doesn't join to tool calls in the SDK schema; proximity isn't an association. The normalizer drops assistant `toolRequests[]`. | **Keep separate today.** Revisit explicit assistant-message-to-call relationships separately; they identify membership, not a dependency between sibling calls. [Message normalization](../src/agent-events.mjs#L101), [event policy](../src/agent-events.mjs#L160) |
| Program or hook + child calls; extension/MCP/custom tool + follow-up call | The SDK declares experimental `programToolCallId` and hook parent metadata, but Workbench doesn't surface those relationships as groups. Other capabilities expose no common operation ID. | **Defer** program/hook groups until the relationship is supported end to end. For extensions/MCP/custom tools, keep the existing permission pairing and require an explicit relationship before adding any other grouping. [Start normalization](../src/agent-events.mjs#L108), [event policy](../src/agent-events.mjs#L160) |
| Memory, skills, SQL, task lists and other unclassified actions | No general relationship in the normalized events | **Keep separate**, except for existing repeated-action grouping or explicit permission links. [Tool classification](../src/chat-transcript.mjs#L50) |

## Design and verification before implementation

- **Scope shell identity.** Workbench currently uses the bare `shellId` to
  recover command previews. Verify its lifetime across live events and replay;
  don't assume uniqueness across sessions or delegated agents. The ID may
  first arrive in the start call's result. The preview test establishes the
  observed payload shape, not a public contract for every shell tool.
  Forward a bounded identifier if needed; don't forward raw tool arguments.
- **Preserve chronology.** Link by ID, not completion order. Combine rows
  within an uninterrupted transcript stack. If a reply, user turn or unrelated
  action intervenes, prefer a labeled follow-up over silently moving history.
  Test two interleaved shells and two subagents targeting different operations.
- **Preserve status and details.** A successful start or poll isn't proof
  that the command exited successfully. Keep errors and stops visible in the
  collapsed summary, and keep each constituent action available on expansion.
  Keep the current repeated groups separated by outcome. Verify missing IDs,
  denied/cancelled permissions, late completions, and interrupted sessions.
- **Require replay parity.** Compare live, buffered and reopened transcripts.
  Don't make durable grouping depend on live-only `tool.shell_output`,
  progress events, or timing. The SDK's `causalDependencies` describes
  assistant-message provenance, not a tool-to-tool dependency; historical
  `permission.carriedForward` is not a new decision.
  [Replay policy](../src/agent-events.mjs#L254)

For the first change, use a single `Run command` summary for a command and its
identified output reads. Keep the command preview, status and individual
reads available. Leave the existing permission/action summaries unchanged.
