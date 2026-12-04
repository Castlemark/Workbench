# Make language analysis independent of the editor

Workbench will replace VS Code Editor Bridge analysis with bundled, opt-in
language adapters: Roslyn for .NET and the TypeScript language service for
JavaScript and TypeScript. This trades editor-only capabilities and unsaved
buffers for analysis of saved files without launching or pairing an editor.
Remove the bridge first, accepting a temporary gap in semantic analysis.
Keep the VS Code side tab and Workbench's in-app diff previews.

Both adapters will expose diagnostics, semantic references, definitions,
symbol inspection, and file symbols through one read-only agent tool. Route
file queries by language and require an explicit language for repository-wide
diagnostics in mixed-language projects. Adapters own project discovery;
Workbench asks about ambiguous projects in chat, remembers the choice, and
doesn't guess if the prompt is dismissed. Report the analysis scope, omissions,
and truncation, and distinguish complete, partial, unavailable, and unsupported
results so that an empty partial result isn't mistaken for a definitive answer.

Enabled adapters follow the agent's permission mode. External downloads
always require separate consent in chat, with progress and verification before
the tool call resumes. Prefer existing tooling, otherwise install under
Workbench's data directory or give manual instructions if a system install is
necessary. The .NET adapter uses the project's saved NuGet restore assets as
the only source of package references. If those assets are missing or unusable,
the adapter must obtain separate approval to run the selected project's or
solution's normal Restore target, even when packages are already cached.
Restore can run project tasks, contact configured feeds, and write project
restore files. It does not grant build approval. Local assembly references use
the project's configured paths; missing assemblies are reported, not replaced
with analysis-only alternatives. The adapter builds only on explicit request.
Recommend available skills in the slash picker without invoking them automatically.
