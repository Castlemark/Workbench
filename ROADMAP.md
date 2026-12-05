# Workbench roadmap

## Virtualize long chat transcripts

Keep only the visible rows and a buffer above and below them mounted. Unmount
rows as they move far offscreen and restore them as the reader scrolls back,
without jumping the scroll position or losing expanded summaries.

[History pagination](architecture.md#chat) already fetches older pages ahead of
the reader, but keeps fetched rows mounted. Virtualization would limit renderer
work and DOM memory as the transcript grows. It would not change how much
history the server retains or how much the Copilot SDK reads on resume.

## Show the project roadmap in Workbench

Let users view the active project's roadmap in Workbench when the project
provides one.

## Move Pick your path to the header

Put the Pick your path entry point in the Workbench header and show its
workflow choices in a panel.

## Add a Wayfinder workflow

Offer Wayfinder as a workflow users can select in Workbench.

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

## Adopt a commit message convention

Define a commit message convention that makes generated release notes more
useful.

## Check for dependency updates

Let Workbench check for newer versions of its dependencies, including the
Copilot SDK and Matt Pocock skills, and report available updates.

## Add a session control side panel

Let users browse, manage, and delete older sessions from a side panel.

## Notify users about work updates

Use native OS notifications and an app icon status indicator to show when
agent work finishes or needs attention, even when Workbench is not in focus.

## Add a Git control side panel

Show the repository tree and pending changes, and let users commit and push
from the panel. Let users expand the panel to full screen.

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
