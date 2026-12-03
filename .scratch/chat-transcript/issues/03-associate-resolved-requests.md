# 03: Keep resolved requests with the right transcript rows

**What to build:** Put resolved-request placement and association behind the transcript seam. A person should still answer requests in main chat, then see the resulting summary at the correct location, including when a permission decision arrives after its tool row.

**Blocked by:** 02

**Status:** resolved

- [x] Resolved request summaries stay at their original transcript positions under the existing grouping rules. Late permission decisions associate with the correct tool by runtime ID; similar-looking but unrelated requests do not pair.
- [x] Delegated requests are answered only in main chat. Pending request paging, draft preservation, and response dispatch are unchanged; read-only previews gain no interactive controls.
- [x] The transcript module owns resolved-row placement and associations without exposing row maps to chat. Remove any superseded caller-side presentation path once no callers use it.
- [x] Verify late and delegated associations, unrelated similar-text requests, resolved summary placement, and live/replay order through visible renderer behavior. Run the chat, completion, and Freestyle journeys for the combined change.

## Answer

Landed in `c02fd6a`, with additional delegated request renderer coverage from review in `a7123d1`. The chat, completion, and Freestyle journeys passed on the workflow branch, along with 118 targeted Node tests (two skipped).
