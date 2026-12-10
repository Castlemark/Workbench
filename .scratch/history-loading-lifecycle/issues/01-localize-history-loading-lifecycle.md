# 01: Localize the Git History loading lifecycle

**What to build:** Keep Git History consistent while users change scope, load
older commits, refresh, retry, and navigate across paginated history.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Keep existing scope filters and continuation behavior: changing scope
  shows only its results, and loading older pages appends to the current view.
- [ ] Ignore replies made stale by a scope change, checkout change, or closing
  History, so old reads cannot overwrite a newer or inactive view.
- [ ] Preserve refresh behavior during active reads, including queued forced
  retries, so refresh requests are not silently lost.
- [ ] When refreshed history still contains the selected commit, retain its
  selection and scroll position; when it does not, preserve the existing
  indication that older history may need to be loaded or another commit chosen.
- [ ] Preserve HEAD, parent, and stash navigation when the target requires
  loading older pages, as well as existing read-error and retry behavior.
- [ ] Keep the loading policy cohesive within the existing History module seam;
  do not add a separately exposed loading module or adapter, split graph
  rendering from lane construction, or change user-facing behavior or
  appearance.
- [ ] Verify observable rows, selection, status, and navigation in the existing
  History renderer journey, covering the transitions above. Keep existing
  repository-control tests for the scoped pagination protocol.
- [ ] Preserve synchronous graph updates and runtime parity across desktop and
  VS Code side-tab use.
