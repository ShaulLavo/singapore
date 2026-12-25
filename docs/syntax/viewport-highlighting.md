# Syntax highlighting while scrolling

Updated 2026-12-25. The worker cancellation fix is implemented. The
[color history prototype](../limitations.md#recent-syntax-highlights) is a separate
change. The scheduler and first-pass renderer changes remain proposals.

## Decision and rollout

**Reuse the worker's request cancellation message when a shared flag is unavailable.**
After a 34-step scroll on an ordinary page, the jump to row 87,000 took 132 and
164 ms with the fix. The same editor took 1,968 and 2,266 ms before the fix.
Keep the existing request flow and query sizes. Defer the scheduler and renderer
changes.

1. The [initial experiment](../performance/viewport-highlighting-2026-12-25/README.md)
   compared shared flags, ordinary pages, and a dedicated range cancellation message.
2. The implementation uses the existing `supersedeDocument` message for parses,
   edits, and range queries. A single map tracks which session owns each active request.
3. Consider admission control only if obsolete work still accumulates or delays
   visible rows. Keep the existing warm-up policy during this comparison.
4. Investigate the reported flash separately. Reading saved colors on the first
   render pass is a possible cleanup. A claim that it fixes a visible flash needs
   a failing frame capture.

## How the backlog forms

When a new range starts, [document analysis](../../packages/core/src/document/analysis/documentAnalysis.ts)
calls `cancelOrphanedQueries`. A running query that loses its last caller can still
be joined for [150 ms](../../packages/core/src/document/analysis/entry.ts) if a
different range does not start first. A second view that still needs the answer
keeps the query alive.

The baseline at `fd0d84a7c` had a gap between the client and the worker. On abort,
[TreeSitterWorkerClient](../../packages/tree-sitter/src/treeSitter/workerClient.ts)
rejected the promise and removed the pending request. It set a shared cancellation
flag when available. Without one, a range query on unchanged text could run
to completion after the last caller had gone away.

The [worker](../../packages/tree-sitter/src/treeSitter/workerDocumentAnalysis.ts)
checks elapsed time between slices of about 8,192 UTF-16 units. It yields once
the 2 ms budget has elapsed. A yield lets other work start. Earlier queries can
resume in turn, so the newest request competes with every unfinished query. Counting
live promises on the main thread misses this work.

Look-ahead has a separate lifetime. [SyntaxRequests](../../packages/editor/src/editor/language/syntaxRequests.ts)
omits the abort signal for prefetch so a direction change can reuse the result.
These queries stay pinned. The cancellation experiment leaves that policy intact.
The large-step burst produced 34 range requests, each at most 64,000 units. Dropping
large speculative queries alone would miss that case.

## What the traces establish

### Initial experiment

The original Linux traces did **not record isolation**. The
[demo configuration](../../examples/app/vite.config.ts) supplies no isolation headers.
That suggests a non-isolated page, but the original worker flags are unknown.
After a jump to row 87,000 with 34 earlier requests outstanding, the prototype
posted the request in 12 ms and received its reply 3,193 ms later. The baseline
also accumulated 34 requests. Those runs cannot establish a regression caused
by color history.

The rerun checks `crossOriginIsolated`, `SharedArrayBuffer` availability, and the
buffer on each posted query. It uses a fresh Chromium context per condition on the
same Mac. The default and message pages reported false and used no flags.
The isolated pages reported true and carried a flag on every range request.

Each row below spans four runs, two with the base editor and two with the color
history prototype. Times start at the jump after 34 large scroll steps. Visible
color means more than 460 registered token ranges across 30 target rows.
Full coverage means complete syntax answers for all 44,034 UTF-16 units in the
mounted window plus overscan. Both conditions first held in the same sampled
animation frame in each run.

| Cancellation path                   | Queries pending at jump |     Visible color |     Full coverage | Idle jump to row 97,000 |
| ----------------------------------- | ----------------------: | ----------------: | ----------------: | ----------------------: |
| Original demo, no shared flag       |                      34 | 1,964 to 2,266 ms | 1,964 to 2,266 ms |           162 to 164 ms |
| Isolated page, shared flag          |                  1 to 2 |     131 to 165 ms |     131 to 165 ms |           163 to 165 ms |
| Ordinary page, cancellation message |                  1 to 2 |     131 to 149 ms |     131 to 149 ms |           128 to 165 ms |

Each path posted 136 requests across the four bursts. With the defaults, all
136 returned full answers. With either cancellation mechanism, all 136 reported
supersession. On an ordinary page the message removed the multi-second backlog
without splitting the window into smaller requests.

After 45 shorter steps, the default took 1,436 to 1,685 ms. The message took
101 to 103 ms. Shared flags took 102 to 272 ms. At the jump, the message path
still had one outstanding query and the flag path had one to four. The
[individual samples](../performance/viewport-highlighting-2026-12-25/results.jsonl)
include both builds. These are observations on one machine, with too few
repetitions to estimate p95.

### Implementation check

The [four follow-up runs](../performance/viewport-highlighting-2026-12-25/implemented.jsonl)
used the implemented worker and the color history prototype. Each cell lists
both observations in milliseconds. Visible color and full-window coverage again
arrived in the same sampled frame.

| Page                          | After 45 short steps | After 34 large steps | Idle jump |
| ----------------------------- | -------------------: | -------------------: | --------: |
| Ordinary, `supersedeDocument` |             105, 202 |             132, 164 |  164, 151 |
| Isolated, shared flag         |             168, 153 |             132, 232 |  164, 149 |

In all four large bursts the worker reported all 34 requests superseded.
Only one or two replies were outstanding when the final jump started. The
isolated runs sent no range cancellation messages. The shorter bursts still
had up to four replies outstanding, so these results do not establish a fixed
queue bound.

## The cancellation contract

The experiment used a separate `supersedeRange` message. The existing
[`supersedeDocument` message](../../packages/tree-sitter/src/treeSitter/types.ts)
already carries both fields needed to cancel any one request. Removing a matching
request ID from `activeRequestSessions` makes its next check fail. This replaces
the two sets of active and superseded IDs. A range never advances the document version.

- If a range loses its last caller before dispatch, skip the post. After dispatch,
  set the shared flag when present. Otherwise send the message to the worker that
  accepted the query. Reject the caller promptly in either case.
- The [worker](../../packages/tree-sitter/src/treeSitter/treeSitterWorkerMain.ts)
  registers the request before any wait, including Markdown serialization. It
  handles cancellation outside the document queue. Only an active ID in the same
  session can be marked stale. Late, duplicate, and mismatched messages do nothing.
- Check staleness before expensive work and after each yield. Return the existing
  superseded outcome. Clear the ID on success, cancellation, failure, or teardown.
  A late result cannot paint, enter the cache, or mark the viewport degraded.
  A single indivisible grammar operation can still delay cancellation.

Retained sessions keep calling `queryRange(range, signal)` on the runtime.
The session continues to call the backend. It owns the decision to cancel shared
work. [Records-only queries](../../packages/tree-sitter/src/session.ts)
also reach the backend through `dispatchRangeQuery`, with `includeHighlights` false.
They receive the same cancellation treatment.

The [client tests](../../packages/tree-sitter/test/treeSitter-workerClient.test.ts)
cover both kinds of range, shared flags, and failed cancellation posts. A failed
post leaves the caller free to continue and records the transport error in
`inspect().lastError`. The [browser tests](../../packages/tree-sitter/test/range-slices.browser.test.ts)
check the worker's actual cancellation reply, a mismatched session, and reuse of
the parsed tree. The [analysis tests](../../packages/editor/test/documentAnalysis.node.test.ts)
cover two views sharing a query and the handoff to a replacement.

The [direct session interface](../../packages/core/src/syntax/session.ts) accepts
`queryRange(range)` without a signal. Those providers keep working. The editor can
ignore stale replies but cannot stop an arbitrary provider. If direct providers need
cooperative cancellation, extend this call with an optional signal and forward it
from the direct branch in `SyntaxRequests`. Test both signatures with
`new Editor(element)`, a plugin, and `setText(text)`. No document ID is required.

## When to reconsider a scheduler

For a ready parse, compare a jump to uncolored text after a burst with an idle jump.
The proposed target on the reference Mac in Chromium is a median of **175 ms or less**
and a p95 of **250 ms or less** from scrolling to visible color. The median target
allows roughly one extra frame beyond the slowest idle sample. Require p95 time to
complete the whole window to stay within **10%** of the cancellation-only build
before accepting a scheduling change. Use at least 100 jumps per condition, alternate
build order, report timeouts as failures, and report isolated and ordinary pages
separately. These are proposed acceptance criteria. The exploratory runs are too
small to qualify a build.

If the idle jump itself misses the target, profile the range query first. If only
bursts miss it, distinguish pinned look-ahead, uncancelled work, and time spent
waiting for an indivisible operation. Try dropping obsolete unshared look-ahead
before adding a scheduler. Compare 10, 34, and 100 steps. Queue depth and the
time spent behind obsolete work should stop growing with burst length.

Also measure which gap gets service first. [SyntaxViewport](../../packages/editor/src/editor/language/syntaxViewport.ts)
currently chooses the first uncovered interval in document order. An off-screen
gap can precede the missing rows on screen. If that dominates, try visible-first
gap selection in the editor before changing the worker interface.

### Conditional admission design

If the measurements justify a hard bound, keep the existing direction of calls.
The editor chooses gaps and submits the range and abort signal. Extend the retained
options with optional scheduling metadata. Both runtime methods would accept
`(range, signal, scheduling?)` and forward the metadata to the client. It carries
a view ID, a monotonically increasing viewport revision, and a work class.
The classes are visible color, visible records, overscan, and idle work.

Each view owns one replaceable pending demand. The analysis session joins
compatible requests and tracks each caller's interest. A later revision releases
only that view's interest in older work. A visible caller joining a queued
prefetch raises its priority. The client dispatches the highest live priority
and acknowledges the original request. Direct providers can coalesce locally
and keep their existing calls if they ignore the optional metadata.

Allow one posted scroll-driven range per worker. Color queries and
`queryStructuralRange` share that slot, including Markdown. Choose uncovered
on-screen rows first, then visible structural facts, overscan, and idle work.
Rotate among waiting views at each opportunity. Edits, parse completion, close,
and recovery must progress independently because a range may be waiting for them.

Release the slot exactly once on the original worker response, failed post, or
worker termination. The cancellation message's acknowledgment only confirms
receipt. Use the client's existing `onWorkerAck` and `abortedWorkerAcks` tracking.
In a stalled-worker test, hold A's reply, submit 100 changes, and abort A. Only
A should have crossed the boundary. On its acknowledgment the newest demand wins.
Repeat with a second view still waiting for A and with a worker crash.

[The current window](../../packages/editor/src/editor/language/viewportSyntax.ts)
includes the mounted rows plus up to 20,000 units on each side. A 44,034-unit
window takes six nominal slices. Keep them inside one worker request. Posting
each slice separately would add five round trips. If a visible-first split is
necessary, compare one urgent request plus the remaining gaps against one whole
window. Preserve [query equivalence](../../packages/tree-sitter/test/range-slices.browser.test.ts)
at token boundaries and keep authoritative structural queries intact.

[Warm-up](../../packages/editor/src/editor/language/syntaxRangeCache.ts) currently
walks outward in 120,000-unit tiles. It can reach the whole file if pruning or
other work does not stop it. If speculative work still competes with visible rows,
test a separate policy of at most one adjacent tile on each side of the seed
window, or 240,000 extra units total, with one tile in flight. Recompute the
neighborhood on movement and stop when covered. This would reduce how much of
the file becomes ready while idle.

## What to do about the reported flash

[The virtualized view](../../packages/editor/src/virtualization/virtualizedTextView.ts)
mounts rows, calls `renderTokenHighlights`, and reports the viewport change in
the same synchronous call. A cache hit can trigger a second pass before the browser
paints. The earlier Chromium capture showed colors in the first captured frame
back at the top with 31 outstanding requests. It could have missed a frame.

Across 24 return jumps with the prototype, the first sampled frame with the
target rows already had colors. The baseline had zero registered token ranges
in that sample on all 24 returns. Each prototype return made one extra synchronous call to
`renderTokenHighlights` inside `reportViewportChange`. That call took a median
of 0.80 ms and a maximum of 2.13 ms. The first call took a median of 0.20 ms.
The extra call performs useful work, so removing it cannot be assumed to save
0.80 ms. These timings exclude rasterization.

Hold worker replies while returning to a previously colored interval. Compare the
first rendered frame containing the destination text with a settled reference.
Check individual colored spans, including partial answers, replaced look-ahead,
wrapped rows, and tokens crossing page boundaries. Run both painters and preserve
[host-supplied tokens](../../packages/editor/test/syntaxRangePaint.browser.test.ts).
Record first-pass input, registry changes, and actual frames separately. Report
inconclusive captures on Chromium, Firefox, or WebKit as such.

If duplicate paint is worth removing, give each painter a synchronous read of
the mounted intervals before its first pass. Keep the existing asynchronous
worker updates for missing colors. Compare total JavaScript time per changed
viewport, missed frames, and memory before removing the second pass. Its measured
duration includes useful work that a first-pass reader would still have to do.

### Page validity and edit costs

The [prototype](../../packages/editor/src/editor/language/recentSyntaxRanges.ts)
saves mounted colors in 16,384-unit pages per view. It deletes a page when its
last token disappears. A missing page therefore cannot prove an interval is plain.
A future reader needs explicit answered intervals, including empty answers, plus
a distinction between provisional and complete coverage. Complete results replace
provisional colors and can clear spans to plain text. Saved colors alone cannot
settle folds, brackets, injections, or Markdown records.

For the first implementation, invalidate all off-screen history on an edit.
Replace the page map and recent-answer list as a unit. No page moves and no
later offset needs rewriting on the keystroke. This is constant work to drop
the references. Garbage collection still scales with the retired data. The
prototype currently calls `Map.clear()`. Measure that cost separately from the
existing projection of active paint. The trade-off is a cold return after typing.

Keep projected visible colors until replacement under the existing edit rules.
Reuse complete active answers only through the existing snapshot and parse
invalidation checks. On a new parse without a reuse proof, discard saved pages
and query the visible rows again. Reject replies from old text, language, theme,
parse, or worker generations. Closing a view releases its pages and demand while
other views keep their own interest.

The [recent-answer budget](../limitations.md#recent-syntax-highlights) applies to
structural answers. Saved colors have no separate byte cap. A million packed spans
use about 11.4 MiB before palettes and page metadata. Repeated visits should reach
a steady size. Measure retained buffers and keystroke latency after a full-file
scroll before considering page reuse across edits.
