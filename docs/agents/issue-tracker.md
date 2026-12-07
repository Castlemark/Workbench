# Issue tracker: Local Markdown

## Publish and fetch

- Keep each feature under `.scratch/<feature-slug>/`. Create the directory when publishing the first file.
- Publish the spec as `spec.md` and each ticket as `issues/<NN>-<slug>.md`, numbered from `01`.
- Fetch a spec or ticket by its path, or use the ticket number within the relevant feature directory.
- Record triage in a `Status:` line near the top of each ticket. Use the values in `triage-labels.md`.
- Append comments under `## Comments` at the bottom of the ticket.

## Wayfinding

- Store Notes, Decisions-so-far, and Fog in `.scratch/<effort>/map.md`.
- Store each child ticket in `issues/<NN>-<slug>.md`, numbered from `01`. Put the question in the body and record `Type:` as `research`, `prototype`, `grilling`, or `task`.
- For Workbench discovery, include `Workflow: wayfinder` and a `Status:` line in the map header.
- Include exactly one each of `Destination`, `Notes`, `Decisions so far`, `Fog`, and `Out of scope` as level-two map sections. Duplicate section headings prevent completion.
- List dependencies on one `Blocked by: NN, NN` line. Inline ticket links such as `[01: Base](01-base.md)` also work when the link label starts with the ticket number. Multiple `Blocked by:` lines are invalid. A child is unblocked when every listed ticket has `Status: resolved`.
- Select the lowest-numbered open, unblocked, unclaimed child. Save `Status: claimed` before starting work.
- To resolve a child, append the result under `## Answer`, set `Status: resolved`, and add a summary and link to Decisions-so-far in `map.md`.
