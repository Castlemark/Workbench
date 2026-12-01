# 05: Notify macOS users and link to the release

Status: ready-for-agent

**What to build:** Give Apple Silicon users the agreed manual fallback for desktop updates: detect an available update with a matching DMG, notify the user, and open the official release on request.

**Blocked by:** 01

- [ ] On launch, an available update offers "Open release" or deferral. It uses the same launch-scoped deferral behavior as other distributions.
- [ ] A manual check never opens the dialog; an available update shows the same Settings header warning and replaces the check action with "Open release."
- [ ] The action opens the official release for the offered version. It does not download or install anything inside Workbench. Keep ad-hoc signing unchanged.
- [ ] Use simulated release and renderer tests to cover compatible DMG selection, deferral, and the release action; verify the notification and link in a packaged macOS build. This fallback does not wait for the self-update feasibility result.
