# 08: Run a .NET build only on explicit request

**What to build:** Honor an explicit request to build the selected .NET analysis scope. Keep ordinary diagnostics and navigation build-free.

**Blocked by:** 07: Restore .NET projects without silent downloads.

**Status:** resolved

- [ ] A request that explicitly opts in can build the selected scope under the session permission mode and receives a clear result if the build cannot finish.
- [ ] The build has no implicit restore and cannot bypass separate consent for Workbench-managed SDK or package downloads.
- [ ] The build requires a separate trust confirmation, even in Allow all, warning that MSBuild tasks can execute code, write files, and use the network, including downloading packages.
- [ ] Public tool tests verify explicit build behavior and that ordinary diagnostics and navigation never invoke a build.

Network enforcement for custom MSBuild tasks is out of scope. An explicitly
approved build can run tasks with unrestricted network access under the user's
account. This is an accepted risk and does not change the controls above.

## Comments

Implemented in `50f5de1`; the accepted scope limitation is documented in `77305e3`. Tool tests verify explicit approval, no implicit restore, and build-free ordinary analysis.

On Windows, Workbench starts MSBuild inside a kill-on-close Job Object so
cancellation can stop descendants even after MSBuild exits. Workbench waits
up to one second for the launcher and output pipes to close after stopping the
build. If termination cannot be confirmed, it closes its pipe readers and
returns; a process may still be running.
