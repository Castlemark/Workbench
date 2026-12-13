# Workbench roadmap

## Virtualize long chat transcripts

Keep only the visible rows and a buffer above and below them mounted. Unmount
rows as they move far offscreen and restore them as the reader scrolls back,
without jumping the scroll position or losing expanded summaries.

[History pagination](architecture.md#chat) already fetches older pages ahead of
the reader, but keeps fetched rows mounted. Virtualization would limit renderer
work and DOM memory as the transcript grows. It would not change how much
history the server retains or how much the Copilot SDK reads on resume.

As a smaller first step, evaluate skipping layout for offscreen rows while
keeping them mounted. In a redacted desktop replay with about 1,470 summaries,
a CSS containment trial reduced summary unfold layout from roughly 100-170 ms
to 14-21 ms. Verify scroll anchoring, keyboard focus, and history paging before
shipping it.

## Split dashboard state into multiple files

Separate the dashboard's `state.json` into smaller files organized by concern.

## Refactor attachment previews

Refactor attachment previews in both the chat transcript and the chat
composer. Let users open a preview without leaving chat.

## Recall sent messages in the chat composer

Let users press Up and Down in the chat composer to browse previously sent
messages and bring one back into the composer to edit or resend.

## Queue messages instead of steering an active turn

Offer a Wait to send option while the agent is working. Hold the message
until the current turn ends instead of sending it as a steering message.

## Render Markdown in the chat composer

Add Markdown rendering to the chat composer and verify whether Mermaid
diagrams render correctly in the chat transcript.

## Check for dependency updates

Let Workbench check for newer versions of its dependencies, including the
Copilot SDK and Matt Pocock skills, and report available updates.

## Migrate the language adapter to TypeScript 7+

Replace the JavaScript language-service API integration with a supported
TypeScript 7+ integration. Preserve saved-file diagnostics, definitions,
references, symbol inspection, file symbols, and result pagination in both
desktop and side-tab runtimes.

Verify the adapter against real JavaScript and TypeScript projects before
removing the Dependabot hold on TypeScript 7 and later.

## Add a session control side panel

Let users browse, manage, and delete older sessions from a side panel.

## Notify users about work updates

Use native OS notifications and an app icon status indicator to show when
agent work finishes or needs attention, even when Workbench is not in focus.

## Add a bugfixing workflow

Add a guided workflow for reproducing a reported bug, diagnosing its cause,
and verifying the fix with a regression test where practical.

## Offer an optional retrospective before workflow completion

Let users run the retro skill as a final step before completing a workflow.
Users can skip the retrospective and complete the workflow as usual.

## Custom workflows

Let users define workflows alongside the built-in ones: choose the steps,
assign a skill to each step, and define transitions, including branches and
loops.

As a first step, move Workbench-generated skill requests and completion
summary prompts into editable templates. Keep dynamic values such as the
workflow branch, work item context, and prior outcomes available to the
templates. This lets users change what Workbench asks the agent to do without
editing JavaScript or changing which steps run.

Keep tracker conventions and delivery rules unchanged in the first version.
Making those configurable would be a separate decision because they affect
how Workbench tracks progress and delivers completed work.

## Deepen repository action execution

**Survey recommendation:** Worth exploring. **Dependencies:** Local Git
fixtures can stand in for remote repositories.

**Files:** `src\repository-control.mjs:602-843`, `src\repository-remotes.mjs`,
`src\repository-push.mjs`, and `test\repository-control.test.mjs:285,498,561`.

**Before:** Prepared action dispatch branches into branch network, remote
fetch, push, and general execution. Each promise chain owns terminal record
updates and lease cleanup.

**After:** Keep the existing repository-control seam. Give the operation
lifetime one owner within repository control: publish the running record,
hold the lease through verification, and settle once with action-specific
evidence. Start with the three network paths; preserve each path's distinct
outcome and reconciliation rules.

**Deletion test:** Removing the action runners would push real Git behavior
into dispatch. Removing repeated settlement plumbing makes dispatch simpler
without moving that behavior. This improves lease locality and gives each
caller leverage from consistent operation record behavior.

**Verification and limits:** Test through repository control using existing
local Git fixtures. Retain linked-worktree lease coverage, push partial
success, stale remote configuration, and branch conflict recovery. Do not
add another Git adapter, redesign action planning, or change freshness,
confirmation, or archive policy.

## Deepen saved chat turn replay

**Survey recommendation:** Worth exploring. **Dependencies:** In-process
event replay.

**Files:** `src\agent-hub.mjs:44-60,739-740,2007-2009` and
`test\agent-hub.test.mjs:4244`.

**Before:** Reconnect and saved activity lookup both drive the shared fold
over saved turn events. Reconnect also tracks the previous status for each
applied event, while saved activity lookup needs the final status.

**After:** Consolidate interpretation of ordered saved turn events: track
turn identity and delegate cancellation, and derive consistent transitions
and final activity. Keep reconnect deduplication and transcript presentation
separate from turn-status policy.

**Deletion test:** Removing the shared fold would duplicate transition rules,
so it earns its keep. Deepen it only if callers can stop driving the same
replay bookkeeping; do not extract the fold merely to test it. This improves
transition locality and gives both callers leverage from one interpretation.

**Verification and limits:** Test saved behavior through Agent Hub's
reconnect recovery and saved activity paths. Check that shutdown followed by
delegate cancellation does not corrupt saved status and that the next turn
resets prior-turn flags. Do not change permission, live-session, or delivery
semantics.

## Deepen language result paging

**Survey recommendation:** Worth exploring. **Dependencies:** The existing
Roslyn and TypeScript language adapters.

**Files:** `src\language-tool.mjs:12-29,71-108,139-164`,
`src\roslyn-diagnostics.mjs:162-174,230-265`,
`src\typescript-diagnostics.mjs`, and `test\agent-hub.test.mjs:2647,3005-3045`.

**Before:** Roslyn pages selected lists at the host; TypeScript returns lists
that the language tool slices. The language tool passes Roslyn its offsets and
knows which Roslyn lists are already paged, so changing a pageable result
requires understanding both conventions.

**After:** Keep the existing language analysis seam and Roslyn's bounded host
output. Give each adapter locality over which lists it already paged while
retaining shared outcomes: distinguish omissions from truncation, and let
callers continue within the same analysis scope.

**Deletion test:** Removing shared result shaping would duplicate what
partial and truncated mean. Move Roslyn-specific paging knowledge out of
shared shaping without sacrificing the leverage of shared continuation.

**Verification and limits:** Test through the language tool. Continued pages
must not repeat findings, omissions must not imply truncation, and denial of a
larger page must retain normal sizing. Preserve
[editor-independent language analysis](docs/adr/0001-editor-independent-language-analysis.md),
including saved-source analysis and separate restore, build, and download
approvals. This is separate from the TypeScript 7 migration.

## Route Improve architecture findings through the roadmap

After presenting the architecture report, ask the user which findings, if
any, to add to the project's roadmap. Record only the selected findings and
create `ROADMAP.md` if the project does not already have a roadmap.

Keep Improve architecture focused on surveying and shaping the design.
Defer implementation of the findings to separate feature workflows started
from the roadmap.
