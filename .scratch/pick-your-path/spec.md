# Move Pick your path to the header

Status: ready-for-agent

## Problem Statement

The workflow catalog is presented in the dashboard body, separated from the
Workbench header controls. Users have to scan past the header to find how to
start work, and the catalog takes space even when they are not choosing a
workflow.

## Solution

Move **Pick your path** into the Workbench header as a picker-style control
beside the Workbench title. Opening it reveals the complete workflow catalog in
a wider, scrollable panel. Choosing a workflow closes the panel and opens the
existing work-item creation dialog with that workflow selected.

## User Stories

1. As a Workbench user, I want to find **Pick your path** in the header, so
   that I can start work from the same place as other project actions.
2. As a Workbench user, I want the picker beside the Workbench title and before
   the project picker, so that it is easy to find without confusing it with
   project selection.
3. As a Workbench user, I want the trigger to retain the **Pick your path**
   wording and picker styling, so that its purpose is clear and consistent with
   other header controls.
4. As a keyboard user, I want to open and close the workflow panel and reach
   each choice with the keyboard, so that I can start work without a pointer.
5. As a Workbench user, I want the trigger to indicate whether the panel is
   open, so that I can understand and control its state.
6. As a Workbench user, I want the panel to show every workflow in the live
   workflow catalog, including Freestyle, so that I can choose any supported
   way of starting work.
7. As a Workbench user, I want workflow choices to retain their existing
   descriptions, accents, order, and information, so that moving the catalog
   does not change how I choose.
8. As a Workbench user, I want to see the choices in two columns in the wider
   panel, so that I can compare options without excessive scrolling.
9. As a Workbench user in a narrow or zoomed window, I want the panel to stay
   within the viewport, remain scrollable, and collapse to one column, so that
   every choice remains usable.
10. As a Workbench user, I want selecting a workflow to close the panel and
    open the existing work-item creation dialog with my choice preselected, so
    that creation follows the familiar flow.
11. As a Workbench user, I want cancelling or closing the panel without
    selecting a workflow to leave the dashboard unchanged, so that browsing
    choices does not start work.
12. As a Workbench user with an active project, I want the picker available in
    the shared header, so that I can start a work item from the project
    dashboard.
13. As a Workbench user whose required project setup is incomplete, I want the
    picker disabled consistently with workflow creation, so that I understand
    that setup must be completed first.
14. As a Workbench user on the no-project welcome screen, I do not want a
    workflow picker that cannot be used, so that the welcome screen presents
    only available actions.
15. As a Workbench user, I want the same picker behavior in the desktop app and
    the VS Code side tab, so that the host surface does not change how I start
    work.
16. As a Workbench user, I want existing workflow definitions, catalog
    membership, and work-item creation behavior to remain unchanged, so that
    this presentation change does not alter my workflows.

## Implementation Decisions

- Move the existing catalog entry point from the dashboard body into the
  shared Workbench header, immediately to the right of the Workbench title and
  before the project picker. Use the existing project-picker treatment: a
  short eyebrow, visible **Pick your path** label, and trailing chevron that
  reflects the open state.
- Reuse the established anchored native popover pattern and existing workflow
  cards. Do not add a separate dialog or a new panel interaction model.
- Render the complete live workflow catalog, including Freestyle and future
  catalog entries, in its existing order and with its current information and
  selection behavior.
- Make the popover wider as needed to present two columns. Keep its contents
  scrollable and constrain the panel to the viewport. At narrow or zoomed
  layouts, use one column.
- Selecting a workflow closes the popover and opens the existing creation
  dialog with that workflow selected. Do not change creation semantics.
- Show the control only when a project is active. Disable it while required
  project setup blocks workflow creation, and omit it on the no-project welcome
  screen.
- Keep the change limited to the header entry point and catalog presentation.
  Do not change workflow definitions, catalog membership, or the work-item
  creation flow.
- Apply existing UI motion and reduced-motion behavior to the popover. Preserve
  native keyboard, focus, and dismissal behavior.
- Keep the behavior consistent across the desktop app and VS Code side tab.

## Testing Decisions

- Use the existing Electron renderer journey for the dashboard as the primary
  seam. Assert observable behavior through the UI rather than implementation
  details such as element structure, CSS selectors, or internal renderer state.
- Extend the dashboard journey to verify that the trigger is available in an
  active project, opens and closes the panel, and indicates its open state;
  that the full catalog is present; and that selecting a choice closes the
  panel and opens the creation dialog with that workflow selected.
- Verify the panel's two-column layout at a normal viewport and one-column,
  viewport-bounded, scrollable behavior at narrow or zoomed sizes. Verify
  keyboard operation, focus behavior, and reduced-motion behavior.
- Use the existing setup renderer journey to verify that required setup disables
  workflow starting. Verify that the no-project welcome screen does not expose
  the picker.
- Exercise the shared behavior on desktop and VS Code side-tab surfaces. Keep
  existing workflow and creation tests as regression coverage; do not introduce
  a separate UI harness.
- Prior art: the existing dashboard and setup Electron renderer journeys
  already exercise visible Workbench states and actions. Prefer extending
  those journeys over adding a lower-level test seam.

## Out of Scope

- Changing workflow definitions, catalog membership, order, or descriptions.
- Changing work-item creation semantics or adding an alternate creation flow.
- Adding a new workflow type, filtering or curating catalog choices, or
  changing the existing workflow cards' information.
- Redesigning the project picker, settings menu, or other header controls.

## Further Notes

- Agreed design details and rationale are recorded in the
  [feature map](map.md); domain terms are in the [Workbench glossary](../../GLOSSARY.md).
- Exact panel width and responsive breakpoint are implementation choices, as
  long as the panel meets the agreed layout and viewport constraints.
- Follow the repository's [UI motion and runtime parity
  guidance](../../architecture.md).
