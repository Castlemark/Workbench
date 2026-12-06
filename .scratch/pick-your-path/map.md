# Move Pick your path to the header

## Notes

- This feature has no earlier recorded decisions or artifact references; its dashboard history was empty and no feature tracker existed.
- The current dashboard renders the catalog in `src/index.html`. `src/client.mjs` builds cards from the live workflow catalog; selecting a card selects that workflow and opens the existing work-item creation dialog.
- The shared header in `src/header.html` already has project and settings popovers using the native popover pattern and shared `.picker-popover` styles in `src/base.css`.
- The existing catalog and new-work action are disabled while required project-skill setup is pending.
- Domain terms are recorded in [GLOSSARY.md](../../GLOSSARY.md).

## Decisions-so-far

- Move the **Pick your path** entry point into the shared header, immediately to the right of the Workbench title and before the project picker. Use the project-picker treatment: a short eyebrow, visible label, and trailing chevron reflecting the popover state.
- Reuse the anchored native popover pattern and existing workflow cards, rather than adding a separate dialog or bespoke panel.
- Show the launcher when a project is active; disable it while required setup blocks workflow creation; hide it on the no-project welcome screen.
- Show the complete live workflow catalog, including Freestyle and future catalog entries, preserving the existing choices and their order.
- Make the panel wider than the existing picker menus as needed for two columns. Keep it scrollable; collapse to one column and clamp it to the viewport on narrow or zoomed layouts.
- Selecting a card closes the popover and opens the existing creation dialog with that workflow selected. Preserve the current creation behavior.
- Keep this change to the entry point and presentation; do not change workflow definitions, catalog membership, or work-item creation semantics.
- [01: Move the workflow catalog into a responsive header picker](issues/01-header-workflow-picker.md) is resolved; implementation and renderer verification are recorded in the ticket.

## Fog

- No product-scope questions remain. Implementation can choose exact width and responsive breakpoint to fit existing header and popover constraints.
- At shaping time, no implementation or tests had been run.
- Suggested verification for implementation: cover launcher visibility/disabled states, live catalog rendering, card selection and dialog opening, popover dismissal and keyboard use, narrow/zoomed layout, and reduced-motion behavior.
