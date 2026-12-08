# 02: Open the Git panel

Status: ready-for-agent
Blocked by: None (can start immediately)

**What to build:** A user opens a repository-aware Git panel from the header and can maximize, restore and close it without losing dashboard context.

- [ ] Toggle a fixed-width right panel via the header branch; maximize across the dashboard beneath the header, restore prior selection and scroll, and return to the unchanged dashboard on close. Use expanded mode in a narrow viewport; do not resize the side panel or enter OS fullscreen.
- [ ] Discover the enclosing checkout of the selected project, including project subfolders; identify the checkout and correctly distinguish linked worktrees, unborn HEAD, detached HEAD, non-repositories and missing Git. Never accept arbitrary client-supplied repository roots.
- [ ] Establish the shared authenticated repository-control service and read-only versioned snapshot contract with canonical checkout/common-repository identities. UI and service must not mix late results across project changes; manual refresh and visible errors are available.
- [ ] Use shared theme, accessibility and reduced-motion behavior; verify keyboard/focus behavior and both desktop and VS Code side-tab runtimes. Choose and document a measurable fixed width and narrow-layout threshold and verify usability.
- [ ] Exercise observable behavior through the authenticated local server with real temporary repositories and existing renderer journeys, including worktrees, project switches, unavailable states and authorization.
- [ ] Follow the [approved spec](../spec.md); the panel need not yet contain a commit graph or mutating actions.
