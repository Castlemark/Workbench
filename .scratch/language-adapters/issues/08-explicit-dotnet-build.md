# 08: Run a .NET build only on explicit request

**What to build:** Honor an explicit request to build the selected .NET analysis scope. Keep ordinary diagnostics and navigation build-free.

**Blocked by:** 07: Restore .NET projects without silent downloads.

**Status:** ready-for-agent

- [ ] A request that explicitly opts in can build the selected scope under the session permission mode and receives a clear result if the build cannot finish.
- [ ] The build does not bypass restore controls or start package downloads without separate consent.
- [ ] Public tool tests verify explicit build behavior and that ordinary diagnostics and navigation never invoke a build.
