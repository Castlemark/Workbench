# Editor-independent language adapters

Status: ready-for-agent

## Problem Statement

Workbench agents need compiler diagnostics and semantic navigation without depending on which editor a user has open. The former VS Code Editor Bridge required pairing and depended on the editor's language tooling being ready. Workbench has removed the bridge, leaving a temporary gap: agents can still search text, but cannot use built-in language-aware diagnostics or confirm which symbol a reference points to. An empty answer is especially misleading when a project has not fully loaded or part of it was left out.

## Solution

Ship two language adapters with Workbench, both disabled by default: a .NET adapter backed by Roslyn and a JavaScript/TypeScript adapter backed by the TypeScript language service. Once enabled, each answers questions about saved source in the active Workbench project through the same read-only agent tool. When Workbench needs a project choice or approval to download something, it asks in the current chat. Results tell the agent what was analyzed and whether it can rely on an empty answer.

## User Stories

1. As a Workbench user, I want agent language analysis without launching or pairing an editor, so that my editor choice does not affect a workflow.
2. As a Workbench user, I want each bundled language adapter to be off until I enable it, so that installing Workbench does not opt me into analysis or downloads.
3. As a Workbench user, I want to enable or disable each adapter independently in Settings, so that I can use only the tooling relevant to me.
4. As a .NET developer, I want Roslyn diagnostics for saved C# files, so that an agent can reason about compiler errors and warnings.
5. As a JavaScript or TypeScript developer, I want diagnostics from the TypeScript language service, so that the agent sees issues under the project's actual configuration.
6. As a Workbench contributor, I want analysis for `.mjs` and `.cjs` files, so that the adapters are useful in Workbench's own repository.
7. As an agent, I want semantic references to a symbol, so that I can distinguish real usages from unrelated matches with the same spelling.
8. As an agent, I want to locate a symbol's definition, so that I can read the right declaration.
9. As an agent, I want to inspect a symbol at a source position, so that I can understand its type or signature before making changes.
10. As an agent, I want to list symbols in a file, so that I can navigate the file without reading it end to end.
11. As an agent, I want one tool and a consistent result contract across both language adapters, so that I can use the same workflow in different projects.
12. As an agent, I want file queries routed by language, so that I do not have to select an adapter for every lookup.
13. As an agent, I want repository-wide diagnostics in a mixed-language project to require an explicit language, so that neither language is silently omitted.
14. As a developer, I want analysis to reflect newly saved edits on the next request, so that I don't act on stale diagnostics or references.
15. As a developer, I want unsaved editor buffers ignored, so that the agent analyzes the same source it can read from disk.
16. As a .NET developer, I want an unambiguous solution or project selected automatically, so that routine calls don't interrupt me.
17. As a .NET developer with several plausible solutions or projects, I want the choices in the chat that requested analysis, so that I can select the right scope in context.
18. As a returning developer, I want Workbench to remember my choice per Workbench project, so that I don't repeatedly select it or inherit a choice from another repository.
19. As a developer, I want dismissing the scope prompt to stop that analysis without guessing, so that I remain in control of which project is loaded.
20. As a JavaScript or TypeScript developer, I want the applicable project configuration used when available, so that file inclusion and compiler settings match my project.
21. As a JavaScript or TypeScript developer without project configuration, I want inferred analysis scope labeled as such, so that I know what its results cover.
22. As an agent, I want the analysis scope and omitted projects or files reported, so that I know what a result covers.
23. As an agent, I want truncated results flagged, so that I don't mistake a limited list for all references, symbols, or diagnostics.
24. As an agent, I want complete, partial, unavailable, and unsupported outcomes distinguished, so that I can tell an empty complete result from a failed or incomplete search.
25. As a Workbench user, I want enabled analysis to follow my session's permission mode, so that normal tool use respects the approval choices I already made.
26. As a Workbench user, I want compatible installed tooling used first, so that analysis doesn't download redundant prerequisites.
27. As a Workbench user, I want separate consent for external downloads even in Allow all, so that enabling analysis doesn't authorize network downloads.
28. As a Workbench user, I want download requests to explain what is needed and why, so that I can make an informed choice without leaving chat.
29. As a Workbench user, I want download, installation, and verification progress shown in that request area, so that I know why the tool is waiting.
30. As an agent, I want the original tool call to resume after successful verification and any required reload, so that I don't have to guess when to retry.
31. As a Workbench user, I want denial, cancellation, or failure to leave other agent capabilities working, so that a missing prerequisite doesn't stop my workflow.
32. As a Workbench user, I want approved non-admin downloads installed under Workbench's data directory, so that analysis doesn't change system-wide tooling.
33. As a developer who needs an elevated prerequisite, I want manual instructions, so that Workbench never starts a system installer on my behalf.
34. As a .NET developer, I want restore when necessary with separate consent for package downloads, so that Roslyn can load my project without bypassing my approval.
35. As a .NET developer, I want builds only when explicitly requested, so that ordinary navigation and diagnostics don't run a build.
36. As a developer, I want relevant available skills grouped in the slash picker for enabled adapters, so that I can discover them without automatic installation or invocation.
37. As a .NET developer, I want `/analyzing-dotnet-performance` recommended when already available, so that I can opt into a performance review when it is useful.
38. As a Workbench user, I want the same analysis experience in the desktop app and VS Code side tab, so that using the side tab does not require the former extension.
39. As a reviewer, I want captured diffs to remain available in Workbench, so that reviewing changes does not depend on either adapter or an editor.

## Implementation Decisions

- Bundle both adapters. Expose independent opt-ins in Workbench Settings; don't add third-party discovery, a plugin installation interface, or editor integration.
- Register a single language-neutral agent tool for diagnostics, references, definition, symbol inspection, and file symbols. File-specific calls route by language. Position-based actions identify the symbol by saved file and source position, not name matching. Scope analysis to the active Workbench project.
- Use Roslyn workspace analysis for C#, including semantic symbol lookup and references. Use the TypeScript language service for JavaScript and TypeScript. Each adapter owns discovery and loading; do not make a generic editor readiness check or depend on a persistent index. Evaluate requests against current saved files.
- Use an unambiguous solution or project automatically. Resolve ambiguous choices through Workbench's attached chat request area, remember the selection per Workbench project, and return an unavailable outcome for the call if the choice is dismissed. Use applicable JavaScript/TypeScript configuration or identify the scope as inferred.
- Return one result contract with an explicit outcome, analysis scope, omitted projects or files, and truncation information. A complete empty result means there are no matches in the reported scope. A partial empty result is inconclusive. Use unavailable when a supported operation cannot run and unsupported when no adapter supports the requested language or operation. Don't disguise errors as empty results.
- Integrate analysis with the existing session permission mode, including Allow all. Prefer compatible installed prerequisites. Workbench-managed SDK and package downloads always require separate approval regardless of permission mode. Restore for analysis may run as needed under the session permission mode. A build must be explicitly requested, has no implicit restore, and requires a separate trust confirmation warning that MSBuild tasks can run code, write files, and use the network, including downloading packages.
- Use the attached chat request area for download consent and progress. Identify the prerequisite and reason; keep the initiating tool call pending until installation, verification and any required adapter reload finish. Install approved non-admin downloads inside the Workbench data directory; provide manual instructions for system or elevated prerequisites. Report a declined, cancelled, or failed download as making only the affected capability unavailable.
- Recommend relevant skills only when available to the session and the corresponding adapter is enabled. Show them in a labeled group in the existing slash picker. Recommendations don't install or invoke a skill.

## Testing Decisions

- Use the single language tool as the primary test seam for both adapters. Exercise public requests and results with small real C# and JS/TS projects. Assert outcomes and source locations, not Roslyn or TypeScript implementation calls.
- Test all five actions across both adapters, including same-name symbols that aren't references, `.mjs` and `.cjs`, saved edits between calls, configured and inferred scope, and mixed-language routing. Include a complete empty result, an incomplete result with omissions or truncation, and unavailable and unsupported requests.
- At the same tool/session seam, control prerequisite availability, consent and installation outcomes without real network downloads or system changes. Check that cached/local prerequisites don't trigger download prompts, downloads are denied until explicitly approved even in Allow all, calls wait for verified success, cancellation/failure leaves the session usable, and builds require an explicit request.
- Extend the existing chat and Settings renderer journeys for visible opt-in, per-project scope choice and dismissal, consent and progress, and the slash-picker recommendation group. Use observable behavior rather than internal state. Existing agent-hub tests for answering requests and discovering skills, browser-tool consent tests, and setup renderer journeys are prior art.
- Preserve existing side-tab and in-app captured diff coverage. Neither behavior should depend on enabled language adapters.

## Out of Scope

- Reintroducing the Editor Bridge, pairing, active editor context or unsaved buffers, opening external diffs, or uninstalling and unpublishing previous extension releases.
- Additional language adapters, third-party adapter discovery or installation, and a persistent language index.
- Find implementations, rename previews, call hierarchies, and source modifications through the language tool.
- A new JavaScript/TypeScript skill, automatic skill installation or invocation, and automatic builds or system-wide prerequisite installers.
- Enforcing network restrictions on custom MSBuild tasks during an explicitly approved build. Such tasks can access the network with the user's account; this is an accepted risk, not consent for Workbench-managed downloads.

## Further Notes

This spec covers the adapter phase only. The bridge removal is already implemented and is recorded in the [editor-independent language analysis decision](../../docs/adr/0001-editor-independent-language-analysis.md). The language adapters and their analysis scope use the terms defined in the [glossary](../../GLOSSARY.md).
