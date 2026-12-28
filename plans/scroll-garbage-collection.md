# Reduce garbage collection pauses during scrolling

**Approved for later.** Resume with the painter comparison below. Keep the
investigation of ordinary scroll jitter independent of this work.

## What we know

The 100,000-line TypeScript demo uses the fast lexical preview before the
worker supplies final colors. Both passes use the same
[row painter](../packages/editor/src/virtualization/rowTokenPainter.ts).
When a virtualized row changes, the CSS painter removes old ranges and
registers new ones. Chromium can spend time painting those ranges and later
tracing browser objects during garbage collection.

On December 28, 2026, we drove Chromium 156 on Linux through the demo at
[e8366e4](https://github.com/ShaulLavo/singapore/commit/e8366e493a024697fce209c5f79c47412c8692ad).
The viewport was 1440 by 900 at 2x scale. Each run scrolled 22,500 CSS pixels
down and back twice at 6,500 CSS pixels per second. Only the editor's
`tokenPainting` option changed. Both runs with spans retained syntax colors
and the browser Highlight API.

| Run order | Painter        | Major pauses, ms  | Longest gap between scroll events during a gesture, ms |
| --------- | -------------- | ----------------- | ------------------------------------------------------ |
| 1         | Spans          | 20                | 163                                                    |
| 2         | CSS highlights | 180, 111, 275     | 322                                                    |
| 3         | CSS highlights | 208, 93, 226, 238 | 264                                                    |
| 4         | Spans          | 15, 34            | 136                                                    |

These are exploratory runs on a busy host. The last column excludes direction
changes and measures event delivery. A recording of presented frames is a
separate measurement. The Mac also stuttered when scrolling plain text.
No trace is synchronized with the original recording.

Earlier controls kept computing tokens and creating ranges but skipped
registering the token groups with CSS. Neither short Linux run recorded a
major collection. Hiding the minimap or holding the Tree-sitter grammar
still left long pauses. The strongest lead is the work Chromium does for
registered highlights. Confirm the allocation sites before changing them.
A short run can simply postpone a collection.

[V8 already collects incrementally](https://v8.dev/blog/trash-talk).
The long events were finalization of incremental marking. Page JavaScript
[cannot schedule the collector](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Memory_management).
We can reduce the objects it must visit and schedule our own optional work.

## Experiments in order

1. **Compare the two existing painters.** On a quiet machine, alternate the
   default and `tokenPainting: 'spans'` in at least five fresh contexts each.
   Keep other highlights enabled. Scroll continuously for at least 30 seconds
   per sample. Repeat on the Mac and with varied real source, dense tokens,
   and plain text. Include a small editor initialized with only text.
2. **Separate registration, style and paint.** Compare full painting, omitted
   token registration, and registered ranges with token style rules removed.
   Count range additions, deletions and live ranges per recycled row. Profile
   browser allocations as well as JavaScript. Check whether marker rebuilding
   accounts for the time in embedder tracing. Nested GC trace events overlap.
3. **Reduce range changes.** Measure how often adjacent tokens share a style.
   Try the span painter's coalescing rule for eligible CSS ranges. Preserve
   whitespace decorations, overlap priority and selection. Keep unchanged
   rows and their ranges when their text, offsets and styles still match.
   Test reuse of scratch storage only where allocation profiles justify it.
   Static ranges have immutable endpoints.
4. **Schedule optional work separately.** Keep visible text, gutters, caret
   and initial colors together. Coalesce stale worker replies, cancel obsolete
   requests, and give offscreen decoration and minimap work bounded turns
   through the existing scheduler. Check existing cancellation and viewport
   caches first. Measure total work as well as the longest task.
5. If neither path wins, inspect retained snapshots, worker transfers and
   browser marker lifetime before considering a different renderer. Keep
   native text layout, accessibility and selection as described in
   [ADR 004](../docs/adr/004-browser-layout-and-css-highlights.md).

## Decision and regression checks

Record the distribution of presented frame gaps, major and minor pause
durations, time spent in script, style, layout and paint, and retained memory
after repeated round trips. Separate time inside GC from other hitches.
Compare the same gestures in both directions, wheel and trackpad input,
slow reading and fast flings. Check first paint and typing as well as scrolling.

A change needs a repeatable improvement in frame delivery and total work.
Check Chromium, Firefox and WebKit for [known painter differences](../docs/display/browser-quirks.md#css-custom-highlight-cross-engine-repaint-and-scale-costs-tokenpainting-fallback).
Cover glyph positions, wrapping, caret and IME geometry, native selection,
copy, find, diagnostics, overlay stacking, theme changes and recycled rows.
Keep benchmarks separate from correctness tests. Revisit the automatic
painter policy only after those checks. No painter change is approved here.
