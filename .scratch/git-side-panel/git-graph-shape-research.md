# Git history graph shape comparison

## Finding

Workbench and Git Graph assign horizontal lanes differently, so the same commit
topology can have a different graph silhouette.

Workbench lays commits out incrementally in input order. Its `frontier` tracks
open parent lanes: a commit reuses its frontier lane (or the first free lane),
then each parent reuses an existing lane or takes a newly freed/free lane.
`renderRows()` draws same-lane edges vertically and cross-lane edges as cubic
curves. See `src/git-history-graph.mjs` (`renderRows()` and `appendCommits()`).

Git Graph first builds a `Vertex` graph from commits and parent links. Its
`determinePath()` walks branch paths while reserving available connection
points; it has dedicated routing for merges whose vertices already belong to
branches. `Branch.draw()` then renders those paths, using curves when a path
changes lanes. This branch-path and connection-point allocation is not the
same as Workbench's frontier placement, so lane reuse and merge routing can
produce different shapes even for identical commits.

Both layouts also depend on commit ordering and the set of commits supplied.
Different branch filters, history ranges, or ordering can add further
differences; the screenshots alone do not establish whether those inputs match.

## Sources

- Workbench: `src/git-history-graph.mjs`, `appendCommits()` and `renderRows()`.
- Git Graph, pinned source revision
  [`d7f43f429a9e024e896bac9fc65fdc530935c812`](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/graph.ts):
  [`Vertex` and `Branch.draw()`](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/graph.ts#L124-L293),
  [commit graph construction](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/graph.ts#L394-L439),
  and [branch path and merge routing](https://github.com/mhutchie/vscode-git-graph/blob/d7f43f429a9e024e896bac9fc65fdc530935c812/web/graph.ts#L706-L773).
