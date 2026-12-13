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

## Verify prepared Git action plans with action-specific evidence

**Survey recommendation:** Worth exploring. **Dependencies:** Local Git
fixtures can stand in for remote repositories.

**Files:** `src\repository-control.mjs:602-843`, `src\repository-remotes.mjs`,
`src\repository-push.mjs`, and `test\repository-control.test.mjs:285,498,561`.

**Shipped:** Repository control owns terminal record updates and lease
cleanup, and uses the same planner for preparation and revalidation.

Remote fetch now compares the configuration fingerprint and ordered remote
names explicitly. For other action families, keep whole-plan comparison
until their own freshness evidence is covered. Preserve distinct outcomes
and reconciliation rules.

**Deletion test:** Removing the action runners would push real Git behavior
into dispatch. Removing repeated settlement plumbing makes dispatch simpler
without moving that behavior. This improves lease locality and gives each
caller leverage from consistent operation record behavior.

**Verification and limits:** Test through repository control using existing
local Git fixtures. Retain linked-worktree lease coverage, push partial
success, stale remote configuration, and branch conflict recovery. Do not
add another Git adapter, redesign action planning, or change freshness,
confirmation, or archive policy.

## Route Improve architecture findings through the roadmap

After presenting the architecture report, ask the user which findings, if
any, to add to the project's roadmap. Record only the selected findings and
create `ROADMAP.md` if the project does not already have a roadmap.

Keep Improve architecture focused on surveying and shaping the design.
Defer implementation of the findings to separate feature workflows started
from the roadmap.
