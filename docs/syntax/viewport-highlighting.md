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
a different range ends that wait. A look-ahead can stay pinned for reuse when
the scroll reverses.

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
