# General Improvements

## Delivered

- **Transcript:** Consolidated rendering for messages, tool activity, subagent previews, and resolved requests. Chat still owns sessions, workflow controls, and live request handling. All three [implementation tickets](.) are resolved.
- **History and layout:** Older history renders without replacing the active view. Delegated tool starts follow the bottom only after preview layout, and long **Dispatch details** use the shared summary inset and scroll cap.
- **Coverage:** The chat renderer checks delegated tool activity in the owning preview live and after replay, and verifies that a delegated permission completion clears only the matching request.

## Verification

- **Tests:** 119 targeted Node tests passed, with 2 skipped. The Completion and Freestyle renderer journeys passed.
- **Re-review:** No remaining standards or spec findings for `bdb590f`.
- **Caveat:** The full Chat renderer journey hit a fractional-zoom bubble-tail screenshot assertion that also failed on the unchanged base (`d11f487`). The rest of the journey passed when only that assertion was temporarily bypassed. No bypass was committed.
