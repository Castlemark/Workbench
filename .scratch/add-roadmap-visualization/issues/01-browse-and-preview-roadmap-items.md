# 01: Browse and preview roadmap items

**What to build:** Show a read-only roadmap picker in the existing **Start a work item** dialog. Users can inspect the active project's roadmap items and preview their Markdown without changing the draft, the roadmap, or the Work queue. This slice does not yet create work from a selection.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [ ] List items from the active project's root roadmap in file order. Each level-two Markdown heading starts an item; nested headings stay in the body, and fenced code does not split sections.
- [ ] Show a rendered preview of the selected item's Markdown using the existing renderer. Keep items with identical headings individually selectable.
- [ ] Opening, browsing, and cancelling do not write to the project or create a work item. Missing or empty roadmaps leave manual creation unchanged.
- [ ] Verify discovery through the Workbench store interface and verify browsing and preview in both the desktop dialog and VS Code side tab.

## Answer

Implemented in commit `4063a3f161f9e1cdedd7f4928ab502702ca2a036`. Store and automated Electron renderer checks passed for desktop and side-tab modes. The user accepted those checks to unblock ticket 02; verification in an actual VS Code side tab remains outstanding for the final feature.
