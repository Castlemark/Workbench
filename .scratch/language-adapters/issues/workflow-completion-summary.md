# Editor-independent language adapters

## Delivered

- **Tracker:** All nine implementation tickets are marked resolved. See the [spec](../spec.md).
- **Language analysis:** Independently opt into Roslyn for C# and the TypeScript language service for JavaScript/TypeScript. Both default to off. One tool provides diagnostics, definitions, semantic references, symbol inspection, and file symbols from saved source, with explicit scope, omissions, and truncation.
- **Workbench integration:** Chat handles ambiguous .NET scope choices, remembers them per project, and shows prerequisite approval and progress. The slash picker recommends available skills without installing or invoking them. The VS Code side tab and in-app captured diffs remain independent of the adapters.
- **.NET controls:** Prefer compatible installed SDKs. Workbench-managed SDK and package downloads require separate consent, even in Allow all. Builds require explicit approval and do not implicitly restore; ordinary analysis does not build.

## Verification

- **Earlier full run:** 237 Node tests passed, 2 Windows symlink cases skipped, and all 5 renderer journeys passed. Download flows were simulated; language analysis used real project fixtures.
- **Final focused run:** 8 tests passed on Windows, covering build cancellation and unconfirmed cleanup, SDK discovery cancellation and fallback, rejection of project-controlled SDK paths, and TypeScript config precedence and coverage. The full suites were not rerun after the latest fixes.
- **Review:** No standards or spec findings in the final re-review; acceptance was recommended. The adapter fixes were uncommitted at review time.

## Caveats

- **Approved builds are not network-sandboxed:** Custom MSBuild tasks may use the network after build approval. This does not waive separate consent for Workbench-managed downloads. See [ticket 08](08-explicit-dotnet-build.md).
- **Windows cancellation:** If cleanup cannot be confirmed within one second, Workbench returns a cancelled result and warns that build processes may still be running.
