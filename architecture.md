# Architecture

## Chat

### Summaries

[`src/chat.mjs`](src/chat.mjs) renders summaries as native `details`/`summary`
disclosures. Tool activity, Thinking, file edits, and resolved question,
permission, and plan cards share the same transcript layout.
[`src/style.css`](src/style.css) defines the shared styles. Sent **Skill
requests** use their own right-aligned bubble with a folded step and skill
preview. The user's note and attachments stay visible in a separate bubble.
Ordinary messages are also right-aligned and never fold. Both bubble types
have the same single-line height and a small speech-bubble tail at the
bottom-right corner. The pre-send preview stays in the chat's start
area; both skill previews reuse the disclosure and panel styles.

Agent replies remain unfolded, left-aligned Markdown. They use the full
transcript width without a background, border, or tail.

**Grouping and replay**

- Consecutive summary rows share a `.chat-summary-stack` with dividers. Within
  a stack, completed rows with the same tool kind, title, and outcome tone can
  group. The parent shows a count and a combined preview; each child still
  opens independently. A child shows its preview instead of repeating the
  icon and title, but keeps the title if it has no preview.
- Requests remain interactive cards until resolved. A question replaces its
  related ask-user tool row only when runtime IDs link them, never by matching
  prompt text. On replay, [`src/agent-hub.mjs`](src/agent-hub.mjs) can reconstruct
  that question and answer when the saved result matches an original choice
  from the same tool call. An unrecognized result remains ordinary tool output.
- Thinking displays readable summaries supplied by the model, not opaque or
  encrypted reasoning. Its muted color distinguishes it from tool output.

**Disclosure and panel styles**

- Agent summary stacks have a bottom-left speech-bubble tail, mirroring the
  bottom-right tail on user bubbles. Both sides share a width limit of
  39.6 rem or 96.8% of the transcript, whichever is smaller. Agent stacks align
  left and skill requests align right; both use that width whether folded or
  expanded. Ordinary user messages align right and grow with their content up
  to the same limit. The tail matches the bottom row's tint
  when folded and the stack background when open. Tails sit outside the box
  without changing its size. Their bases align with the bubble border, and
  their tips use a 2 px rounding radius. The 15 px tall tail gives the
  curve more room to blend into the bubble's vertical edge. The fill bridges
  the join, but the wedge outline stops at the bubble edge.
  Inner dividers and expanded panels keep their shapes.
- Standard single-line headers are 28 px tall, except for sent skill requests,
  which match ordinary user messages. All disclosures share a
  chevron that indicates state, a hover highlight, and a visible keyboard
  focus outline. Native keyboard toggling is preserved. The 220 ms slide is
  disabled when reduced motion is requested.
- Expanded `.chat-summary-detail` panels use an 8 px side inset relative to
  their own row, including rows inside groups. Panels share a dark background,
  a border, 8 px corners, 10 px inner padding, and a 260 px scroll cap. Trim
  extra spacing at the first and last content edges rather than removing
  spacing between content blocks. The group wrapper holds rows, not output;
  it does not add its own padding or scroll area.
- Expanded prose uses 12 px text with a 1.6 line height. **Choices** and
  **Full plan** use the same bold header style in resolved cards, with a
  compact 6 px gap to nearby content. Folded **Choices** shows a single
  ellipsized line; opening it replaces the preview with a wrapping list in
  the same muted style. The answer follows `Answer:` inline.
- Long folded titles and plain previews ellipsize. Tool preview tooltips show
  the full preview text, even when a group abbreviates it for display.
  File-edit headers can wrap across filenames while individual filenames
  truncate; line counts open a diff preview independently of the row.
- Raw tool output, permission details, and skill previews retain monospace
  text and wrap long lines. Resolved permission output aligns with its heading
  and scrolls with the outer panel rather than in a second vertical scroller.
  Diff lines keep horizontal scrolling to preserve code alignment.
