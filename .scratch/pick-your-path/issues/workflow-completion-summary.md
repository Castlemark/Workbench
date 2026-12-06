# Move Pick your path to the header

## Changes

- **Added:** a **Pick your path** picker immediately to the right of the Workbench title and before the project picker.
- **Added:** a responsive, scrollable workflow panel with the live catalog in a two-column layout at normal widths and one column at narrow widths.
- **Preserved:** existing workflow cards, catalog membership and order, setup gating, dismissal behavior, keyboard focus, reduced-motion behavior, and creation-dialog selection flow.
- **Fixed:** the workflow panel now anchors below and aligns with the **Pick your path** trigger instead of the Settings control.

## Verification

- **Passed:** `npm run test:renderer -- dashboard setup`, covering dashboard and setup renderer journeys.
- **Passed:** the dashboard journey covers desktop and side-tab-like Electron renderer modes.
- **Passed:** focused workflow and creation tests reported earlier in the work item.
- **Passed:** code review found no blocking standards or specification findings in the final re-review.

## Caveats

- A live VS Code host was not exercised.
- The picker placement fix is committed as `1158705e96dcee26db7c8157461bf595a95cd086` on `pick-your-path`.
- The unrelated `.github/workbench-dashboard/state.json` modification remains outside this workflow summary.
