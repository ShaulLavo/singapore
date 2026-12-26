# Syntax highlighting while scrolling

A range-mode editor saves the colors it displays. When a row returns, the editor
can paint it from memory while the worker supplies any missing structural data.
When the last caller abandons a query, the worker stops it at a cancellation
check. Both behaviors are on by default.

## Why cancel inside the worker

During a fast scroll through the 100k-line demo, the editor could abandon a
promise while the worker kept computing its answer. Each unfinished query could
resume after a yield and compete with the rows now on screen. Counting pending
promises on the main thread missed that work.

In two non-isolated Chromium runs, a jump after 34 large scroll steps took 1,968
and 2,266 ms before worker cancellation. With cancellation it took 132 and 164 ms.
Only one or two worker replies were still outstanding at the jump. The editor kept
its existing query sizes and scheduling. The [trace record](../performance/viewport-highlighting-2026-12-25/README.md)
describes the fixture, isolation settings, and limits of these measurements.

## Cancellation contract

[Document analysis](../../packages/core/src/document/analysis/documentAnalysis.ts)
shares a query between callers. Dropping one caller leaves the others running.
A query that loses its last caller before dispatch never reaches the worker.
After dispatch, it stays available for another caller for up to 150 ms. Starting
a different range ends that wait. The view releases its old look-ahead when it
requests a new one or starts a visible query that does not overlap it. Otherwise
each jump through cached rows could leave another large query competing with
the next uncached jump.

When the runtime signal aborts, [TreeSitterWorkerClient](../../packages/tree-sitter/src/treeSitter/workerClient.ts)
sets the shared cancellation flag if present. Otherwise it sends the existing
`supersedeDocument` message with the runtime session and original request ID.
Color queries and records-only queries use the same path.

The [worker](../../packages/tree-sitter/src/treeSitter/treeSitterWorkerMain.ts)
registers each request before it can wait behind other work. A matching message
removes its ID from `activeRequestSessions`. The query stops at its next check
without changing the document version. A late, duplicate, or wrong-session
message has no effect. An indivisible grammar operation can still delay a check.
The client ignores late replies even if posting the cancellation failed.

## What survives a scroll

[RecentSyntaxRanges](../../packages/editor/src/editor/language/recentSyntaxRanges.ts)
keeps recent complete answers under a count and byte budget. It separately saves
the colors that reached mounted rows, including partial answers and the displayed
part of a look-ahead. A newer answer replaces those spans, including text it
leaves plain.

A return scroll restores complete answers first and fills gaps with saved colors.
Saved colors can paint and be copied. They cannot supply folds, brackets, or
Markdown records, or mark a query complete. The editor deletes a page when its
last token disappears, so a missing page cannot establish that the text is plain.

The [memory limits](../limitations.md#recent-syntax-highlights) apply separately.
Each save repacks the live spans so a small surviving slice cannot retain an
entire replaced buffer. Color pages have no eviction budget. This keeps long
return scrolls colored at the cost of memory proportional to the distinct
highlighted text visited. An edit, new parse, or theme replacement clears both
stores. Active paint follows the [existing projection rules](tree-sitter.md#range-answers-after-edits).

## When cached colors reach the painter

On a scroll that mounts new rows, the [view](../../packages/editor/src/virtualization/virtualizedTextView.ts)
asks for their cached tokens before the first highlight pass. The [syntax controller](../../packages/editor/src/editor/language/syntaxController.ts)
updates display demand and hands back any changed token store. Both the CSS
highlight painter and the span painter use that store on their first pass.
Previously, the viewport callback could restore colors after the first pass and
trigger a second one in the same JavaScript call.

The editor still reports the viewport after it paints selection and composition.
That callback can update folds, notify plugins, and request missing ranges.
Keeping it after paint avoids changing the row layout while the painter is
using it. Atomic updates, provisional views, and pending text edits keep their
existing publication order.

While scrolling, the editor keeps an overlapping query in flight if its answer
and the complete ranges already available cover all mounted rows. When that
answer arrives, the editor asks for any missing text around those rows. Moving
past that coverage still replaces the request.

The [minimap](../../packages/minimap/src/workerClient.ts) draws in a separate
worker. A scroll can request a frame while a token update is waiting for the
editor to go quiet. Before requesting the draw, the client sends any queued
colors for the same document revision. Otherwise the worker can draw the new
rows with the previous window's colors.

## Dragging the minimap

During a fast drag, consecutive screens can be thousands of lines apart.
Asking for the screen plus 40,000 characters of padding on every move used
to cancel every request before any new colors arrived.

The [slider](../../packages/minimap/src/plugin.ts) now asks the editor to
prepare one screen before revealing it. It keeps the latest pointer position
while that request runs. The next frame with a ready answer shows the prepared
screen and starts preparing the latest position. If the request is still
pending at the first frame after 32 ms, the slider goes straight to the latest
position. It tries again on the next move. Two consecutive timeouts disable
preparation until the next drag. A completed request resets the count.
Releasing the pointer flushes the latest position immediately.

The editor stages a complete answer in the existing recent range cache.
Repeated preparations can reuse that answer even before the rows appear.
Preparing it alone changes neither the current display nor copy tokens. When
the prepared rows mount, the editor reads the answer in the first paint pass
and defers the surrounding query for 48 ms. Further moves replace that deferred
work. If a release or scroll exposes unprepared rows, the editor brings the
query forward, even when the mounted rows stay the same. A matching request
already running can finish. The [preview limits](../limitations.md#recent-syntax-highlights) keep
the request small. The normal viewport path still handles missed previews.

The minimap can show hundreds of surrounding lines while the editor prepares
one screen. During a drag the [minimap worker](../../packages/minimap/src/renderer.ts)
uses [temporary colors](../../packages/minimap/src/dragColors.ts) on surrounding
lines with no tokens. It matches words and punctuation against the visible
screen and groups numeric runs. Conflicting or unknown matches keep the
foreground color. This approximation works best on repetitive code. It never
changes editor tokens, visible lines, or lines with real highlights.

After release, new tokens take precedence as they arrive. After 300 ms without
a new render request, the worker repaints from real tokens alone. The sampled
whole-file layout skips the approximation.

The [diagnostics walk](../../packages/tree-sitter/src/treeSitter/workerTreeDiagnostics.ts)
seeks to the first overlapping child of each ancestor at the left edge.
This avoids stepping past every earlier statement for a screen near the end
of a large file. The walk still visits the ancestors themselves for errors
and keeps the same bracket stack across worker yields.
