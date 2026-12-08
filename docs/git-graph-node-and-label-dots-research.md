# Git Graph (mhutchie/vscode-git-graph): graph nodes vs. label dots

Question: what does upstream Git Graph draw for the working tree (uncommitted changes), the checked-out/HEAD commit, the upstream/remote, a detached HEAD, and branch labels? In particular, which circles are graph nodes and which sit beside labels?

Source: upstream `master` at `d7f43f429a9e024e896bac9fc65fdc530935c812` (2021-09-19, latest commit when checked, 2026-12-08). All links are pinned to that commit. Code is paraphrased, not copied. Line numbers come from the raw files at that commit.

Base: `https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/`

## Findings

### 1. Graph nodes (SVG circles in the graph column)
- **Every commit is the same size.** Each node is an SVG `circle` with radius 4, and the radius is not configurable. [`web/graph.ts` L305-L309](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/graph.ts#L305-L309)
- **Normal commit:** a filled circle in the branch colour. A uncommitted-changes node is filled grey `#808080` instead. [`web/graph.ts` L301, L310-L315](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/graph.ts#L301-L315)
- **"Current" node:** gets class `current`, which is drawn as an open (hollow) circle. It has a stroke in the node colour, and CSS sets the fill to the editor background and the stroke-width to 2. The radius stays 4, so it is not larger than other nodes. [`web/graph.ts` L310-L313](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/graph.ts#L310-L313), [`web/styles/main.css` L96-L103](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/styles/main.css#L96-L103)
- **Non-current nodes:** a 1px editor-background outline at 0.75 opacity. [`web/styles/main.css` L100-L103](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/styles/main.css#L100-L103)
- **Stash node (when not current):** outer radius 4.5, plus an inner radius-2 circle. [`web/graph.ts` L318-L326](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/graph.ts#L318-L326)

### 2. Which node is "current" (the working tree vs. HEAD)
Logic is in `Graph.loadCommits`, [`web/graph.ts` L422-L430](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/graph.ts#L422-L430):
- If the first row is the synthetic `UNCOMMITTED` row, it is marked not committed (grey).
- If it is `UNCOMMITTED` and the setting is *Open Circle at the Uncommitted Changes*, that row is the hollow "current" node.
- Otherwise, if `commitHead` is known and in the loaded commits, the HEAD commit is the hollow "current" node.

So there is exactly one hollow node:
- Working tree dirty with the default setting: the working-tree node is hollow and grey, and HEAD is a normal filled node.
- Working tree clean (no UNCOMMITTED row): HEAD is hollow.
- Dirty with the setting *Open Circle at the Checked Out Commit*: the working-tree node is a grey filled circle, and HEAD is the hollow one.

Configuration choice: `git-graph.graph.uncommittedChanges`, default `"Open Circle at the Uncommitted Changes"`; the alternative is `"Open Circle at the Checked Out Commit"`. [`package.json` L760-L770](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/package.json#L760-L770), [`src/config.ts` L280-L282](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/src/config.ts#L280-L282)

The connecting line from the uncommitted node to HEAD is grey. It is solid in the default mode and dotted (`stroke-dasharray` 2px) in the checked-out-commit mode. [`web/graph.ts` L149-L158](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/graph.ts#L149-L158)

When is the UNCOMMITTED row present? Only if `repository.showUncommittedChanges` is true, HEAD resolves to a hash, that hash is among the loaded commits, and `getUncommittedChanges` returns more than 0. [`src/dataSource.ts` L186-L192](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/src/dataSource.ts#L186-L192), [`src/config.ts` L489-L493](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/src/config.ts#L489-L493). Detection uses `git diff-index HEAD`, [`src/dataSource.ts` L574](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/src/dataSource.ts#L574).

### 3. Circle beside the labels: `commitHeadDot` (a different thing from the graph node)
- Rendered in the Description column as a `<span class="commitHeadDot">` placed *before* the branch labels, only on the row whose hash equals `commitHead`. This is the checked-out commit, not "the configured upstream remote". [`web/main.ts` L861-L866, L869](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/main.ts#L861-L869)
- Tooltip: `The branch "<name>" is currently checked out at this commit` if a local head label at that commit equals the checked-out branch. Otherwise it says `This commit is currently checked out`, which is what a detached HEAD gets. [`web/main.ts` L836, L844, L861-L865](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/main.ts#L836-L865)
- Style: a small circle (6px plus a 2px border, so about 10px outer) with a border in the row's graph colour (`--git-graph-color`) and no fill. It is drawn with a 5px right margin. [`web/styles/main.css` L644-L651](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/styles/main.css#L644-L651)
- When branch labels are aligned to the graph (`referenceLabels.branchLabelsAlignedToGraph`), the dot moves to the description cell, after the aligned labels. Otherwise it comes first in the description. [`web/main.ts` L869](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/main.ts#L869)
- There is no label dot for the working-tree row. `commitHead` is the HEAD hash, never UNCOMMITTED. [`web/main.ts` L861](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/main.ts#L861)

### 4. Branch labels, upstream/remote and detached HEAD
- **No upstream concept.** The UI never reads the configured upstream (`branch.<x>.remote/merge`). A remote appears next to a local branch only if a remote-tracking ref `refs/remotes/<remote>/<name>` with the *same branch name* points at the same commit. The `getBranchLabels` merge step matches by name. [`web/main.ts` L3915-L3938](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/main.ts#L3915-L3938)
- **Combined label:** when `combineLocalAndRemoteBranchLabels` is on, matched remotes render as an italic segment (`gitRefHeadRemote`) with a left divider inside the local branch's label, not as a circle. Unmatched remote branches become separate `gitRef remote` labels. [`web/main.ts` L834-L849](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/main.ts#L834-L849), [`web/styles/main.css` L725-L734](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/styles/main.css#L725-L734)
- **Active branch:** the local label whose name equals `gitBranchHead` gets class `active` (styled differently) and is sorted first among the heads. [`web/main.ts` L836-L843](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/main.ts#L836-L843), [`web/styles/main.css` L710-L714](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/styles/main.css#L710-L714)
- **Detached HEAD:** HEAD's hash comes from the `HEAD` ref in `getRefs`. There is no branch label for it. The only marker is the hollow graph node (clean tree) plus `commitHeadDot` with the "currently checked out" tooltip. [`src/dataSource.ts` L1577-L1579](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/src/dataSource.ts#L1577-L1579), [`web/main.ts` L861-L865](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/main.ts#L861-L865)
- **Remote HEAD refs** (`origin/HEAD`) are shown only if `showRemoteHeads` is on. [`src/dataSource.ts` L1573-L1576](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/src/dataSource.ts#L1573-L1576)

## Differences from the work item's current implementation, as described
- Upstream has **one** graph node size (r=4) for everything. The current/"large" node is not larger. It differs by being hollow, with a 2px stroke.
- The hollow node is the working tree when dirty, and HEAD when clean. This is the default and matches the work item. It is switchable via `graph.uncommittedChanges`. In the alternative mode the grey working-tree node is filled, and HEAD stays hollow even when dirty.
- Upstream's label-side circle (`commitHeadDot`) marks the **checked-out commit (HEAD)**, whether on a branch or detached. It is not tied to a configured upstream. The remote is shown as a text segment in the combined label, and only when a same-named remote ref sits at that commit.
- The label-side dot is drawn only on the HEAD commit's row, never for the working tree row.

## Gaps and caveats
- Only the files above were read, not the whole repo. I did not render the UI, so pixel sizes come from the CSS and SVG attributes.
- Commit `d7f43f4` is the latest I found, from 2021; the project looks unmaintained, so the behaviour is stable. A later tag or fork may differ.
- Detached HEAD behaviour is inferred from the code paths: no `refs/heads` label is created, and `commitHeadDot` falls back to the generic tooltip. It was not run.
