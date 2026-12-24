# Coding standards

Rules a reviewer applies to a diff. Checks that a tool can enforce live in
the test suites instead; see [Validate changes](CONTRIBUTING.md#validate-changes).

## Session stand-ins follow the SDK calls they replace

When a change makes Workbench call a Copilot SDK method it did not call
before (for example a new `session.rpc.*` or `client.*` method), every stand-in
for that session or client must answer it the way the journey expects. The
stand-ins are the SDK fixtures in [scripts/fixtures/](scripts/fixtures/) and
the stub sessions in [agent-hub.test.mjs](test/agent-hub.test.mjs) and
[projects.test.mjs](test/projects.test.mjs). Search them for the method's
namespace (for example `permissions:`) and flag the diff when a stand-in on
that path lacks the new method. A stand-in that only returns a canned value
must still return the shape the caller reads.
