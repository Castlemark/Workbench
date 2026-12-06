# 01: Move the workflow catalog into a responsive header picker

**What to build:** Let users with an active project open **Pick your path** from the Workbench header, browse the complete workflow catalog in a responsive panel, and choose a workflow to continue through the existing work-item creation flow.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Place a picker-style **Pick your path** control immediately to the right of the Workbench title and before the project picker. Reuse the established anchored popover pattern and indicate its open state.
- [x] Show the complete live workflow catalog, including Freestyle, retaining its current choices, order, descriptions, accents, and card behavior.
- [x] Present the workflow cards in a scrollable two-column panel at normal viewport sizes; keep the panel within the viewport and collapse it to one column at narrow or zoomed sizes.
- [x] Selecting a workflow closes the panel and opens the existing creation dialog with the selected workflow preselected. Closing or dismissing the panel without selecting does not start work.
- [x] Show the picker only with an active project, disable it while required setup blocks workflow creation, and omit it on the no-project welcome screen.
- [x] Preserve keyboard and focus behavior, native dismissal, reduced-motion behavior, and parity between desktop and the VS Code side tab.
- [x] Verify observable behavior through the existing Electron dashboard and setup renderer journeys, including active-project availability, setup gating, welcome-screen absence, catalog contents and selection, dismissal, and responsive layout.
- [x] Do not change workflow definitions, catalog membership, or work-item creation semantics.

## Answer

Implemented in commit `baad6b51e1b26d453efac20cc85f1765ad3922c4`. The dashboard and setup renderer journeys passed on the workflow branch; the dashboard journey covers desktop and side-tab renderer modes. No live VS Code host was launched.
