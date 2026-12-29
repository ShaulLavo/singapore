# Browser quirks

[Known limits](https://github.com/ShaulLavo/singapore/blob/main/docs/limitations.md)
records measurement ceilings, analysis budgets and bounded package behavior.
This page records browser bugs, platform limits, and their workarounds.

Browser-specific workarounds in the editor. Every workaround in the code gets an
entry here: the user-visible symptom, the root cause, the chosen fix and why, a
minimal repro, and the upstream bug. Keep entries dated with the engine versions
they were verified against, so they can be re-tested and removed when upstream
fixes ship.

## Moving a focused editor can drop focus without sending blur

With Playwright 1.64.1 on 29 December 2026, removing a focused editor's host and
appending it again left the input unfocused in all three browsers. Firefox and
WebKit could leave a visible caret behind when the editor hid it only in a
`blur` handler. [MDN documents this difference](https://developer.mozilla.org/en-US/docs/Web/API/Element/blur_event).

The [caret layer](../../packages/editor/src/style.css) follows the focus of the
view's own input. Its boxes stay positioned so focusing a pane needs no cursor
movement. [The blink timer](../../packages/editor/src/virtualization/caretBlink.ts)
stops on blur and checks focus again before toggling in case the browser omitted
the event. The [browser test](../../packages/editor/test/caretBlink.browser.test.ts)
removes and reinserts the host, then focuses it again.

## First-row touch drag and fractional wrap widths on macOS

With mobile Chromium on macOS, the centre of a 20 px glyph in the first row
can be 11.5 px from the viewport top. The 12 px touch selection offset then
put the hit half a pixel above the viewport. Every horizontal drag resolved
to the line start. The [touch controller](../../packages/editor/src/editor/input/touchSelection.ts)
now limits this offset while the finger is inside the viewport. Moving the
finger beyond the edge still selects toward the beginning of the document.
To reproduce, hold the second word on the first row, then drag to the first
and third words without lifting.

In mobile WebKit 27.2, a wrapped 752 px editor with a 40 px gutter measured
704.4 px of text. Rounding the text to 705 px before adding the 7.8125 px
caret cell gave a 753 px scroll width. The [width calculation](../../packages/editor/src/virtualization/textView/rows/viewportRows.ts)
retains fractional widths for wrapped text. The [wrap test](../../packages/editor/test/wrapExtent.browser.test.ts)
covers identifiers and combining characters. Both cases were measured on
28 December 2026. They were editor calculations, so no upstream issue was filed.

## Proportional font fallback in geometry tests

On macOS without Noto Sans, Chromium laid out the [long-line test](../../packages/editor/test/proportionalRows.browser.test.ts)
in the default serif font. For the repeated 512-character sample, DOM layout
measured 3,751.14 px and canvas measured 3,765.53 px. The difference accumulated
over the 20,000-character line. The test now supplies `sans-serif` as the fallback
for both measurements. It still uses Noto Sans when available, alongside the
bundled FreeSans fixture. This changes no application font choice. Geometry
on [long proportional lines](../limitations.md) remains approximate.

## The horizontal scrollbar can cover the last row during a hit test

Verified on macOS with Playwright 1.64.1 and WebKit 27.2 on 28 December 2026.
Scroll a 360 × 220 px editor with 20 px rows to the bottom of a two-million-line
file, then scroll horizontally by 180 px. The last row fills y = 200–220.
At y = 210, `document.elementFromPoint` can return the scroll container while
the native overlay scrollbar is present. At y = 202 it returns the text row.
This happened with both fixed and scrolling gutters. The editor's own row lookup
identified the final row at both positions.

The [gutter test](../../packages/editor/test/gutterScroll.browser.test.ts)
samples the exposed top of that row and still checks browser hit testing, the
buffer position and the resulting caret. Production layout is unchanged.
No upstream issue was filed.

Related inline workarounds already documented at their call sites:

- `packages/editor/src/style.css` — `will-change: transform` on virtualized rows
  and gutter rows, in WebKit only (WebKit re-resolves registered CSS Highlight
  ranges when a painted row's transform changes). The rule sits behind
  `@supports (-webkit-nbsp-mode: space)`, the engine check described below. In
  Chromium the sixty row layers made every scroll frame paint and synchronize
  each layer: on a 50,000-line file, removing them cut compositor-thread time
  during 60 wheel events from about 300 ms to about 120 ms. Verified 2026-11-24
  with Chromium 156.

## WebKit includes the translated spacer in the native scroll height

Verified on December 28, 2026. In WebKit, create an editor inside an iframe
scaled to zero, load 500,001 rows at 20 pixels each, restore the scale and
reveal the final row. With the sticky frame positioned at the first mounted
row, WebKit reported 19,999,400 pixels of scroll height for a 10,000,020
pixel document. A clip path alone still allowed the full spacer to contribute
overflow below the frame.

The virtualized text and gutter clips use `overflow: clip` to bound that
overflow without adding a scroll container. Page scrolling keeps its
unclipped layout. The [large document tests](../../packages/editor/test/defaultLargeDocument.browser.test.ts)
check the extent and hit-test the final row. No upstream issue was filed.

## Reapplying an unchanged document selection resets the textarea caret

Verified 2026-12-27 in Chromium 153 and WebKit 26.6 on Linux. Focus an editor
using the span painter, put the textarea caret at offset five and change a token
color. The document selection can be collapsed on the editor container while
the textarea has its own selection. Calling `setBaseAndExtent` with exactly
the same document endpoints moved the textarea caret to zero. A fast sequence
of edits then inserted characters at the beginning of the buffer.

[Selection restoration](../../packages/editor/src/virtualization/textView/paint/selectionPaint.ts)
checks the resolved endpoints after the repaint and writes only when they
changed. The [browser tests](../../packages/editor/test/rowTokenPainter.browser.test.ts)
cover both the focused input and a native selection spanning repainted text.
No upstream issue was filed.

## Chromium rounds text positions at syntax span boundaries

Verified 2026-12-27 in Chromium 153.0.8010.12 on macOS and Linux. On the
[TypeScript playground](../../site/src/content/docs/docs/start-here/playground.mdx),
click **Make live** on the first example. With 14 px JetBrains Mono, the static
colored spans and the live text painted with CSS Highlights have the same
content, colors and wrapping. The glyphs after `export const MAIN_TS = ` can
still move slightly. In a DOM range measurement the start of `MAIN_TS`
differed by 0.03125 CSS px. The differences accumulate across inline runs.

The [documentation example editor](../../site/src/manual/example-editor.ts)
uses the editor's span painter to match the inline boundaries of its static
capture. This keeps [the ink unchanged on activation](../../site/tests/review.browser.ts)
without relying on a particular device's font rounding. The homepage workbench
and full demo still use the default painter. No upstream issue was filed.

## Chromium resets an offscreen editable caret before keydown

Verified 2026-12-26 in Chromium 153.0.8010.12 on macOS. In a focused
`contenteditable`, remove the row containing the caret and clear the native
selection. On the next keydown Chromium supplies a new caret at the first
remaining row. Reading that caret back can put a keystroke thousands of lines
away from the insertion point.

The [fixed-row benchmark selection adapter](../../packages/editor/bench/fixedRows/selection.ts)
keeps the real selection in the buffer and places a native endpoint
inside overscan. The input handler can then reveal the original location.
The [editing test](../../packages/editor/test/fixedRowsEditor.browser.test.ts)
places the caret on the first line, scrolls 10,000 px without moving it and
types. It also covers WebKit 26.6. No upstream issue was filed.

## Native editing commands see only the mounted text

Verified 2026-12-26 in Chromium 153.0.8010.12 and WebKit 26.6 on macOS.
The [fixed-row benchmark tests](../../packages/editor/test/fixedRowsEditor.browser.test.ts)
exercise these cases. No upstream issues were filed.

- Press Option+Backspace after `one two` inside `contenteditable="plaintext-only"`.
  Chromium can return no target ranges in `beforeinput`. In WebKit a range
  can span hidden rows when deleting from the line below a fold. At the
  start of the document WebKit can omit the event, even with a secondary
  caret elsewhere. Control+K can arrive as a one-character deletion.
  The [input handler](../../packages/editor/bench/fixedRows/deletion.ts) handles
  these keys and resolves each word and line deletion against source text.
- Use the Edit menu to select all in a 5,000-line file. The browser selects
  only the mounted rows. Shift+End, Control+Shift+E or Control+Shift+F on
  macOS, a double-click, a context click or a touch hold on a one-word
  folded header can select the same text. Expanding that range based on
  its size can erase hidden text on the next keystroke.
  The [input handler](../../packages/editor/bench/fixedRows/input.ts) and
  [selection adapter](../../packages/editor/bench/fixedRows/selection.ts) check
  for a native Select All. In Chromium and WebKit the browser sends
  `selectstart` on the editing host and spans the mounted window. In
  Firefox 155 the native range selects the host's child list directly.
  A press in the fold gutter or host padding can also target the host.
  The handler tracks that press through release, including multi-clicks,
  so a gutter drag keeps its anchor and a double-click selects the word.
  If the same text was already selected, a frame callback checks the
  command even when the browser omits `selectionchange`.
- With a focused read-only view, choose Select All in the Edit menu.
  Chromium and WebKit send `selectstart` to the body. The editor expands
  the range only when it spans the mounted rows with both endpoints in
  the view. Copy leaves selections that cross the view boundary to the
  browser. Firefox 155 selects the page itself. Use the
  [keyboard shortcut](../limitations.md#fixed-row-benchmark) to target the view.
- On macOS, Control-click or right-click inside a word. WebKit selects the
  word before `contextmenu`. Chromium can select it afterward. The editor
  leaves the word boundaries to the browser and releases the drag anchor
  on `contextmenu`, even if the menu takes the mouse release. The
  [context-click tests](../../packages/editor/test/fixedRowsDrag.browser.test.ts)
  include Select All while the Control-click is held. The
  [touch test](../../packages/editor/test/fixedRowsInput.browser.test.ts)
  uses Chromium's touch gesture on a folded heading on macOS. Playwright
  Firefox on macOS does not perform the native Control+Shift letter
  motions or select a word on a context click in these tests. In headless
  Chromium on Linux the same gesture delivered touch events without
  selecting a word. The editing tests also apply the resulting text
  selection directly in all engines.
- Drag a selection until the first line scrolls out of view.
  While dragging, recycling the pressed row
  can also move the browser's selection anchor to the row now under the
  pointer. The input handler keeps the original press offset until release.
  Firefox 155 can send a mouse move to the scrollable page around the old
  rows during a wheel scroll. When a drag extends outside the mounted
  window, the scroller resolves the moving endpoint from the pointer
  position on mouse move and release.
  To reproduce, drag a selection while scrolling 6,000 px, then reverse the
  wheel or extend to either file boundary. The [selection tests](../../packages/editor/test/fixedRowsDrag.browser.test.ts)
  cover both directions, Shift-click and Select All with a clipped caret.
  The wheel test measures actual travel and sends more ticks as needed.
  A single 6,000 px tick stopped after 144 px in Firefox 155 and 192 px in
  WebKit 26.6 on Linux.
- Blur the view, move its selection programmatically, then tab back or
  click on the old caret. The browser can retain the earlier DOM caret.
  Conversely, a Chromium touch hold, a Firefox context click or a native
  Find match in Chromium and WebKit can place a new selection before
  focus. Before replacing rows while unfocused, the editor compares the
  native endpoints with the ones it last saw. It saves a new match as
  buffer anchors, so an intervening redraw or peer edit keeps the match.
  An explicit host selection or a replacement document supersedes it.
  Moving the browser selection to another input or page text also
  abandons the match. The editor observes this while blurred because Tab
  can already have put a default caret at zero by the time focus arrives.
  Calling `focus()` on an inert or hidden panel can leave focus unchanged.
  The native focus event synchronizes the selection. If the editor already
  has focus, the browser sends no event. A page's copy helper can move or
  clear the native selection without blurring the editor. In that case
  `focus()` restores the logical caret only when the editor has focus
  and the browser selection is missing or outside the view. Failed and
  redundant requests preserve an in-view Find match.
- In Linux WebKit 27.2, the [Find tests](../../packages/editor/test/fixedRowsFocus.browser.test.ts)
  can receive only `keyup` when Playwright types immediately after focus
  returns from the outer page to Vitest's iframe. On December 27, 2026,
  this reproduced with a single CPU even though the native and logical
  carets agreed. The tests check frame and editor focus, then wait for a
  frame before sending a single keystroke. The editor adds no input delay.
- Press inside an old highlight after moving the buffer caret while the
  editor is blurred. Firefox can keep the same range on right-click,
  as can Chromium on a touch hold. If the host moves the selection to a
  different range while blurred, the editor saves the anchors of the
  previous highlight. A press inside that highlight can restore the
  original range. A newer native Find match takes its place, even if
  the editor redraws or the host moves the caret again. Reapplying the
  same selection, scrolling or editing the text does not create a new
  saved range. For example, select all,
  blur, scroll 700 px and right-click inside the highlight. Copy still
  includes the unmounted text. The editor checks pointer and touch
  cancellation on focus so that an ancestor can cancel the press after
  the editor receives it, even if the browser omits the mouse release. Mouse release is observed during
  window capture because an ancestor can stop bubbling. The
  [focus tests](../../packages/editor/test/fixedRowsFocus.browser.test.ts)
  use `window.find` for the match and cover first focus, refocus, peer
  edits and a host that stops `mouseup`.
- Press Enter at the end of a 500-character line. Chromium can return no
  rectangle for the collapsed range on the new empty line. The editor
  [measures the line break](../../packages/editor/bench/fixedRows/rows.ts) to
  scroll the caret into view, including when a gutter is installed.
- Drag `alpha` in `alpha bravo charlie` to the start of `charlie`. Applying
  `deleteByDrag` before `insertFromDrop` can remove the destination node
  and split the undo history. The [drag handler](../../packages/editor/bench/fixedRows/drag.ts)
  hit-tests the drop before applying the move in one edit. The
  [pointer test](../../packages/editor/test/fixedRowsDrag.browser.test.ts) holds the
  mouse down before moving, since a quick drag can begin a new selection in WebKit.

## Chromium canvas measures spaces between Hangul words too narrowly

Verified 2026-11-30 in Chromium 156 on Linux. With `white-space: pre` and
`13px "Noto Sans CJK JP"`, an HTML span containing `한국어 문장도` is about
0.73 CSS pixels wider than the same text measured on a canvas. The difference
appears at spaces between Hangul words and accumulates until wrapped text can
extend past the editor edge.

For shaped width measurements, use a nonbreaking space between Hangul letters.
Chromium measures it at the width used by the span. Source text and wrap
opportunities retain the original spaces. The wrap fixture passed in Chromium
156, Firefox 157, and Playwright WebKit 27.2. No upstream issue was filed.

## WebKit moves highlights from unselectable inline text onto following text

Verified 2026-10-10 on Linux with Playwright 1.63.0. WebKit 26.6 paints the wrong
text. Chromium 153.0.8010.12 and Firefox 155.0 paint the intended text.
The upstream report is written; no upstream issue has been opened.

### Symptom

In Markdown live preview, plain text after a link takes the link's syntax colour.
For example, the `to` after a link on a narrow manual page changes colour.
Document snapshot replay keeps the plain text in the foreground colour.

### Root cause

A CSS Highlight whose range covers text inside an element with `user-select: none`
paints the following selectable text in WebKit. The reduced reproduction uses one
highlight and one range, with no editor or overlapping priorities. Removing
`user-select: none` fixes the paint. Both `Range` and `StaticRange` reproduce it.

The editor also used equivalent DOM boundaries that ended at offset zero in the
following text node. Moving both endpoints into the covered text improves range
precision and lets document capture apply token styles inside inline widgets.
That boundary change alone does not fix WebKit's unselectable-text behaviour.

### Fix

Inline widgets use `user-select: text`. The editor's mouse handlers continue to
own editor selection. Snapshot replay uses the same widget selection style.
Native highlight ranges start in the first covered text node and end in the last
covered text node. Source spans that produce no displayed text create no highlight
range. Selection and caret geometry retain element-inclusive boundaries so atomic
widgets keep their full selection background, including padding and adornments.
Document capture reads those same registered ranges, so link token colours and
plain-text colours agree with live paint.

### Minimal reproduction

```html
<style>
  #row {
    font: 24px monospace;
    color: black;
    white-space: pre;
  }
  #row::highlight(link) {
    color: red;
  }
</style>
<div id="row">
  <span style="display:inline-block;user-select:none"><a>MMMM</a></span> MMMM
</div>
<script>
  const text = document.querySelector('a').firstChild
  const range = new StaticRange({
    startContainer: text,
    startOffset: 0,
    endContainer: text,
    endOffset: text.length,
  })
  CSS.highlights.set('link', new Highlight(range))
</script>
```

The link should be red and the following text black. WebKit paints the following
text red. Changing the span to `user-select: text` restores the intended paint.
Regression coverage lives in
[highlightPaint.browser.test.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/test/highlightPaint.browser.test.ts).
It checks light and dark Markdown preview at 390 px, exact live/snapshot pixels,
and the endpoints of both native range types in all three engines.

## WebKit keeps link underline colours under custom highlights

Verified 2026-10-10 on Linux with Playwright 1.63.0, Chromium 153.0.8010.12
and WebKit 26.6. Firefox was not checked for this case.

### Symptom and scope

When a Markdown link's syntax-token foreground differs from its theme link colour,
Chromium paints the live underline in the token colour, as the CSS highlight
painting rule requires. WebKit keeps the theme colour, which is a WebKit bug. Document snapshot replay uses the token colour, so WebKit's live and
replayed underlines differ. The isolated 14 px Snapshot Mono fixture reproduced
34 changed underline pixels in each of the light and dark themes; Chromium's
baseline comparisons passed. The docs site's link tokens use the link theme
colour and avoid this difference.

### Painting rule

[CSS Pseudo-Elements Level 4, text and text decorations](https://drafts.csswg.org/css-pseudo-4/#highlight-text)
says the topmost active highlight redraws text and originating-element decorations
using its own `color`, regardless of the decorations' original colour or fill.
Chromium's red originating underline follows that rule. Assigning grey
`text-decoration-color` to the DOM link and its highlight still left Chromium's
originating underline red, as the rule requires. An explicit highlight decoration
colour controls decorations introduced by the highlight itself.

Both engines initially reported the highlight's computed decoration colour as
red, despite their different originating-underline pixels. That computed value
therefore cannot identify WebKit's observed paint. No Chromium upstream report
was filed because this evidence matches the specified Chromium behavior.

### Minimal reproduction

```html
<style>
  .row {
    font: 14px/22px monospace;
    color: #222;
  }
  a {
    color: #222;
    text-decoration: underline;
  }
  #live::highlight(syntax) {
    color: red;
  }
  #saved a {
    color: red;
  }
</style>
<div class="row" id="live"><a href="https://example.com">MMMM</a></div>
<div class="row" id="saved"><a href="https://example.com">MMMM</a></div>
<script>
  const text = document.querySelector('#live a').firstChild
  const range = new Range()
  range.setStart(text, 0)
  range.setEnd(text, text.length)
  CSS.highlights.set('syntax', new Highlight(range))
</script>
```

The live underline is red in Chromium and grey in WebKit. The second row models
direct DOM replay and has a red underline in both engines. Setting the token
colour to `#222` makes the two rows agree.

### Bounded control and current decision

Separately capturing and replaying the originating decoration colour fixed the
WebKit control but changed Chromium's replay underline to grey while its live
underline remained red: 32 changed pixels, all on the underline row. Explicit DOM
and link-scoped highlight decoration colours did not remove that difference.

An experimental highlight-owned grey underline, with the DOM underline removed,
also failed through document capture and replay: 32 changed pixels in Chromium
and 34 in WebKit, for both themes. The underline added solely through the control
stylesheet was absent from the captured token style. Native token-generated
underlines retained equal mounted and emitted pixels in the separate controls.
This experiment does not qualify a replacement Markdown decoration pipeline.

The time-boxed investigation leaves snapshot code and Markdown rendering
unchanged. Matching link-token and theme colours is the qualified docs-site path;
changing decoration ownership requires separate capture and replay qualification.

## Native textarea caret leaks through transparent hidden input

**Verified 2026-06 against:** desktop app WebView, user-visible in the Platform
shell. Needs a standalone engine matrix before filing upstream.

### Symptom

When the editor is focused, a native insertion caret can blink at the top-left
of the editor viewport instead of only the custom editor caret being visible.

### Root cause

The editor keeps a 1px hidden `textarea` (`.editor-virtualized-input`) focused
to receive native text input, `beforeinput`, composition, paste, and keyboard
fallback events. The element is transparent, but some browser/native text field
paint paths can still expose the focused control's caret/chrome at its
position.

### Fix

The hidden textarea remains focusable and in the viewport, but every native
visual channel is explicitly neutralized in `packages/editor/src/style.css`:
transparent `caret-color`, transparent text fill, no background, border,
outline, shadow, native appearance, or padding. The visible caret continues to
be rendered by `.editor-virtualized-caret`.

## Safari renders every line number as "0"

**Verified 2026-06 against:** WebKit 26.4 (Playwright webkit-2272) — broken;
Chromium 147, Firefox 148 — correct. Upstream: [WebKit bug 308446
"Counters evaluation with style containment"](https://bugs.webkit.org/show_bug.cgi?id=308446),
open at time of writing.

### Symptom

In Safari the line-number gutter shows `0` for every row. Chromium and Firefox
show correct line numbers.

### How line numbers are rendered

The line gutter does not write digits into the DOM. Each gutter cell carries an
inline `counter-set: editor-line <n>` (`packages/gutters/src/lineGutter.ts`),
and the digits are painted by CSS:

```css
.editor-virtualized-line-number::before {
  content: counter(editor-line, var(--editor-line-gutter-counter-style, decimal));
}
```

This is deliberate: pseudo-element text stays out of text selection and the
clipboard, there is no per-scroll text-node churn when recycled rows are
renumbered, and the `counterStyle` plugin option lets consumers swap numbering
via any `@counter-style` name without JS formatting.

### Root cause

The virtualizer merges the `editor-virtualized-gutter-cell` class onto the very
element the gutter contribution returns from `createCell`
(`packages/editor/src/virtualization/virtualizedTextViewRows.ts`,
`createGutterCell`). That class used to apply `contain: layout paint style`.

WebKit mis-scopes CSS counters under style containment: when the **same
element** has `contain: style` and a `counter-set`, the counter is not visible
to that element's own `::before`, so `counter()` falls back to `0`. Per
[css-contain](https://drafts.csswg.org/css-contain/#containment-style), style
containment scopes counter properties to the element's subtree — which includes
its own pseudo-elements — and Chromium and Firefox render it that way.

The failure needs both halves on one element. Style containment on
_ancestors_ of the counter-carrying element works fine in WebKit, which is why
only the gutter cell (and not the row/root containment) ever broke.

### Repro matrix

Minimal repro, WebKit-only failure on the marked rows:

```html
<style>
  .num::before {
    content: counter(editor-line);
  }
  .lps {
    contain: layout paint style;
  }
  .lp {
    contain: layout paint;
  }
</style>
<span class="num lps" style="counter-set: editor-line 42"></span>
<!-- WebKit: 0 -->
<span class="num" style="counter-set: editor-line 42; contain: style"></span>
<!-- WebKit: 0 -->
<span class="num lp" style="counter-set: editor-line 42"></span>
<!-- 42 everywhere -->
<span class="lps"><span class="num" style="counter-set: editor-line 42"></span></span>
<!-- 42 everywhere -->
```

Also verified unaffected: dynamic CSSOM assignment (`el.style.counterSet`),
post-paint value mutation, `hidden` toggling, `var()` as the `counter()` style
argument, and the full root > row > cell containment chain — WebKit handles all
of those once the counter-carrying element itself has no style containment.

### Fix

`.editor-virtualized-gutter-cell` uses `contain: layout paint`, dropping
`style` (`packages/editor/src/style.css`). Layout and paint containment carry
the actual virtualization wins; style containment on a leaf cell only scoped
counters/quotes — and the only counters in play are exactly the ones it broke.
Rows and the editor root keep full `layout paint style` containment.

Rejected alternatives:

- **Wrap the counter in a child span** — an extra DOM node per mounted row per
  contribution, purely to dodge the bug.
- **Write digits via `textContent`** — puts line numbers back into
  selection/clipboard reach, adds text-node updates on every remount/renumber,
  and drops `@counter-style` support.

### Contract

Anything returned from a gutter contribution's `createCell` gets the cell class
merged onto it. Do not re-add `contain: style` (or `contain: strict`/
`content-visibility`, which imply it) to gutter cell elements that rely on CSS
counters.

## Firefox paints syntax highlights from a stale snapshot

**Verified 2026-06 against:** Firefox 148 — broken (intermittent, user-confirmed
persistent in long-lived sessions); Chromium 147, WebKit 26.4 — correct.
**Upstream:** no matching report existed when this was added (closest resolved
cousins: [Bug 2035083](https://bugzilla.mozilla.org/show_bug.cgi?id=2035083)
"CSS highlights not rendering on inserted text nodes",
[Bug 1984991](https://bugzilla.mozilla.org/show_bug.cgi?id=1984991) highlight
invalidation on style changes). File a new report once a standalone repro
exists; see "Reproduction status" below.

### Symptom

After scrolling (confirmed) and likely edits, Firefox renders token colors that
do not match the text: identifiers in the wrong color, later-registered
override buckets (function/builtin colors) losing to the base identifier
bucket, and single tokens split across two colors mid-word.

### Evidence chain

The decisive observation, captured live from a broken session:

- Dumping every range over the broken rows (`CSS.highlights` registry) showed
  **fully correct state** — clean token boundaries, correct style buckets,
  correct `::highlight()` rules, correct registration order.
- The screen disagreed with that registry — including a token covered by
  exactly one registered range that painted in **two different colors**, which
  no combination of the live ranges and rules can express.
- Re-registering every registry entry (order-preserving delete + set) from the
  console **instantly fixed the paint** without touching any range.

Conclusion: the registered ranges are right; Gecko paints `::highlight()` from
a stale internal snapshot after a burst of Highlight mutations over recycled
text nodes (virtualization rewrites `textNode.data` in place, then swaps that
row's `StaticRange`s — see `virtualizedTextViewRows.ts`).

### Workaround

`packages/editor/src/virtualization/geckoHighlightRepaint.ts`:
`scheduleHighlightRepaintNudge()` re-registers every registry entry,
order-preserving, coalesced per registry through a microtask so a mutation
burst costs one re-register and the rebuild lands before the next paint (no
broken frame, unlike rAF scheduling). Gecko is detected via
`CSS.supports('-moz-appearance', 'none')` with a `Gecko/<version>` UA-token
fallback — not via `'MozAppearance' in style`, which Firefox 148 no longer
exposes (that check shipped first, silently disabled the nudge, and cost a
debugging round). The nudge is a no-op elsewhere. It is scheduled from every highlight mutation primitive: token row
rebuilds, token range deletion on row release, token clears, and find/
diagnostic range highlight updates — so every trigger (scroll recycling,
typing, folds, tab switches) is covered by construction rather than by
enumerating triggers.

Order preservation matters: overlap winners between equal-priority highlights
follow registry order (base identifier bucket vs. function/builtin override
buckets), so the nudge must not reorder entries.

### Reproduction status

Not yet reproducible on demand: 23 scripted scroll-storm sessions against the
real app reproduced it at most once, and isolated repros (in-place `data`
mutation + StaticRange swap, hidden-during-recycle, transform moves,
containment wrappers) all paint correctly in Firefox. The trigger appears to
involve shared-bucket churn (token buckets being released and re-minted as
documents open/close) interleaved with row recycling. A standalone repro for
the upstream report should simulate two editors sharing highlights, one
churning acquire/release while the other recycles rows.

### Related

Eagerly mounted background tabs tokenize and register highlight ranges without
ever being activated. That multiplies shared-bucket churn (and wastes work);
reducing it shrinks this bug's trigger surface.

## WebKit omits decorations from negative-priority highlights

A plain-text spelling overlay at priority -1 has the correct DOM range and foreground color,
but WebKit draws no underline. Giving that same Highlight priority 0 makes it paint. Syntax
token twins already use priority 0, which hid the failure in the original spelling paint test.

Overlay bases now use priority 0 and register before syntax and semantic color producers.
The `draws spelling marks without a language or syntax tokens` regression in
`packages/spellcheck/test/paint.browser.test.ts` checks underline pixels in all three engines.
The core paint tests verify that syntax and semantic colors still win over the base. No upstream
issue has been filed yet.

## WebKit closes the page when a high-priority highlight is registered before a lower one

Verified on December 29, 2026 with Playwright's WebKit 27.2. The page closed after an edit put a
type error on a word that also had a semantic color. Chromium and Firefox were fine.

WebKit collects the highlights over each text box in registry order and inserts each one by
priority. When a highlight arrives after one with a higher priority, the search for its place is
inverted and one is subtracted from the result. Depending on what else covers the line, the
highlight lands in the wrong place and paints in the wrong order, or the index drops below zero
and an assertion ends the process.

This is enough, with any `::highlight()` rule for each name:

```js
for (const [index, priority] of [0, 0, 3, 2].entries()) {
  const range = new Range()
  range.selectNodeContents(textNode)
  const highlight = new Highlight(range)
  highlight.priority = priority
  CSS.highlights.set(`h${index}`, highlight)
}
```

The same highlights registered as 0, 0, 2, 3 paint correctly. Diagnostics are not required:
overlapping backgrounds reach it too.

In WebKit, [the registry is sorted](../../packages/editor/src/virtualization/highlightRegistryOrder.ts)
by ascending priority in a microtask after a highlight is registered, so it is in order before every
paint. A priority change sorts it at once in every browser, because highlights that now tie must
return to their declared order. Highlights already in sequence are not registered again. Moving ranges
within a registered highlight schedules nothing.

The [highlight paint tests](../../packages/editor/test/highlightPaint.browser.test.ts) cover a
semantic color arriving after an error, stacked backgrounds and a late token style. WebKit fixed
this on December 1, 2026 in
[afc112e9b57d](https://github.com/WebKit/WebKit/commit/afc112e9b57de9bca2f34d8052d70bf3a3c38a60).
Remove the sort once the oldest supported Safari includes it.

## WebKit leaves hidden editor syntax highlights unpainted on reveal

Verified 2026-10-09 with Playwright 1.63.0 on Linux: WebKit 26.6 reproduces the
Singapore home/manual takeover failure. Chromium 153.0.8010.12 passes those
production controls. Firefox 155.0 passes the native Highlight and simple-editor
controls below. The iPhone descriptor uses Linux WebKit; real iOS Safari has not
been verified by this automated matrix.

### Trigger and workaround

During the site's asynchronous syntax takeover, a host remains `visibility: hidden`
while the editor registers syntax `StaticRange` objects. After the host is shown,
WebKit can draw plain text with no syntax pixels. The ranges remain connected,
registered and geometrically valid, with the correct computed highlight colours.
Deleting and adding the same ranges to their existing `Highlight` restores paint.
Re-registering the existing groups or reattaching their stylesheets did not restore it.

`Editor.setPresentationReady(true)` refreshes this editor's existing syntax memberships
on a hidden-to-visible presentation transition. It preserves range/group identity and
other editors' ranges. Already-ready and disposed editors do no membership work.
This is a browser workaround, not a new highlighting algorithm.

### Capability check and behavioral probe

`CSS.supports('-webkit-nbsp-mode', 'space')` selects WebKit's native text-layout
capability without reading a user-agent string. This check identifies the engine;
it does **not** detect stale Custom Highlight paint, and it can stay true after the
bug is fixed. Chromium and Firefox skip membership churn and still restore groups
and stylesheets. Refreshing 4,600 mounted ranges caused a 122–180 ms synchronous
Firefox pause in the reviewed implementation; the guarded path measured 0–1 ms.
These were bounded, non-quiet experiment samples, not throughput measurements.

The original behavioral probe used `editor/site/tests/presentation.browser.ts`
against a production build with the membership-refresh loop removed. It checked
native syntax pixels after home/manual takeover, including light/dark themes, cold
reloads, desktop WebKit, phone-width WebKit and the iPhone descriptor. The ordinary
HTML manual retired that takeover and probe. Its successor,
`site/tests/manual.browser.ts`, checks captured colour spans on every
reload frame and static/live example pixels in Chromium and WebKit. Static
examples keep their captured colours in HTML; explicit live examples still use
native highlights. Screenshot animations must remain enabled: disabling them
forces a WebKit repaint and hides the bug.
The unchanged control failed with zero native live syntax pixels; the workaround
passed all 32 production cases. The fix and its verification are in the `@singapore-editor/core` changelog.

A plain native-API fixture and a one-line editor with manually assigned tokens both
paint correctly in Chromium 153, Firefox 155 and WebKit 26.6. Hidden registration
alone is therefore insufficient to reproduce the site's failure. The async site
fixture is the confirmed repro; a dependency-free failing reduction is still open.

### Removal check and upstream status

Remove the membership refresh and rerun the native production pixel probe on the
oldest supported and latest WebKit. Once the probe stops detecting missing syntax
paint, remove the capability gate and refresh loop, retain the production regression,
and rerun shared ownership, repeated reveal, disposal and all-engine paint tests.
Keep ordinary group/stylesheet restoration. Do not wait for the unrelated native
text-layout property to disappear. Real Safari verification is required before
claiming a Safari version fixed it.

An upstream WebKit report is drafted locally; nothing has been filed. The draft
records the confirmed site repro, the unsuccessful reductions and the removal check.

## WebKit retains a canvas fallback face after a web font loads

Verified 2026-10-09 with Playwright 1.63.0: WebKit 26.6 on Linux retains the
fallback face in both existing HTML canvas and OffscreenCanvas 2D contexts.
Chromium 153.0.8010.12 and Firefox 155.0 update the same retained contexts correctly.
Real Safari has not been verified.

A minimal repro sets a context's font to a currently unavailable custom face,
measures `W`, then loads and adds that face through `FontFace` and `document.fonts`.
After two frames, assign the same font string and measure again. At 14 px, WebKit's
retained contexts still report the serif fallback width of 13.2138671875 px;
fresh contexts and native text report 8.39996337890625 px. The problem survives
reassigning the same font string. No editor or highlighting code is needed.

Our glyph tables use a shared canvas context. Clearing only the tables therefore
kept wrapped rows measured with the fallback face after the font observer had
correctly detected the new face. `clearGlyphAdvancesCache()` now also releases
that context, so the next table is measured in a fresh one. This applies whenever
font metrics are invalidated, without an engine check or another observer.

`test/contentHeight.browser.test.ts` checks late-font content height and the cached
`W` advance against native text, including desktop and phone WebKit. The local
upstream queue contains the standalone HTML, bundled font and three-engine results;
nothing has been filed. Remove the context reset once retained contexts agree with
fresh contexts in the standalone repro on supported WebKit, then rerun the content,
wrap-layout and default browser projects. Keep glyph-table invalidation.

## WebKit blanks text after an optional font expires and later paints the downloaded face

Verified 2026-10-10 on macOS 26.4 with Playwright 1.63.0 and WebKit 26.6
(revision 2359). Chromium 153.0.8010.12 keeps fallback text visible. Real Safari
has not been verified.

### Symptom

On a slow first visit, Singapore documentation examples can stay blank while
JetBrains Mono downloads. Making an example editable can report a network error
after the editor module has downloaded successfully.

### Root cause

With a preloaded `font-display: optional` face and a delayed successful HTTP
response, WebKit marks the face `error` and `document.fonts.load()` rejects with
`NetworkError`. Existing text still stays blank. Once the response arrives,
WebKit paints that text using the downloaded face. The same sequence reproduces
with one native HTML text row, no editor, and no intercepted font request. A
second row using only the fallback remains visible throughout.

Optional-font expiry should keep fallback text visible and prevent a late font
swap. A font-load rejection must also be independent of editor-module readiness.

### Fix

Documentation preparation treats the font-load rejection as nonfatal. If Mono
was unavailable when preparation began, or its load rejects, both the retained
static paint roots and the live editor use the same fallback-only stack. This
also makes live measurements use the rendered fallback and prevents late Mono
arrival from repainting either view. The normal static/live stack includes the
existing metric-matched `Singapore Mono Fallback`. Font preloads and
`font-display: optional` stay unchanged.

### Minimal reproduction

Preload a WOFF2 font and declare it with `font-display: optional`. Render one
`pre` with that face followed by `monospace`, and a control `pre` with only
`monospace`. Delay the font's successful HTTP response by five seconds. After
400 ms, record its `FontFace.status` and call `document.fonts.load()` for it.
WebKit records `error` and rejects with `NetworkError`; the first row is blank
before the response and uses the downloaded face afterwards. Chromium retains
visible fallback text during the delay.

The upstream report material contains standalone HTML, the delayed-response server,
engine results and before/after screenshots. No upstream issue has been opened.
Regression coverage lives in `site/tests/review.browser.ts`: two aborted editor
entry requests, an allowed third request, successful activation with the optional
font expired, exact retained-static/live pixels and height, and unchanged live
pixels after the delayed font finishes. Remove the static-root pin once supported
WebKit keeps the fallback visible and stable in the standalone reproduction;
retain nonfatal font preparation and the matching fallback stack.

## iOS native long-press selection

Observed 2026-10-11 in Mobile Safari on the iPhone 17e simulator, iOS 26.5.
Intermittent native selection was also reported on a physical iPhone;
that report did not record the OS version. Desktop Playwright WebKit does not
reproduce UIKit's native long-press recognition through synthetic TouchEvents.

A long press on selectable rows can start Safari's native DOM selection while
Singapore selects a word through its document session. Native handles and the
system callout then compete with the editor's selection and menu. Native
long-press selection is expected browser behavior. The defect is allowing two
selection owners to handle the same editor contact.

[TouchSelectionController](../../packages/editor/src/editor/input/touchSelection.ts)
keeps `touchstart` and `touchmove` passive at rest (switching `touchstart` to
non-passive only while press participants or a multi-tap window are active) so
ordinary mobile scroll swipes stay on the compositor without blocking on script
or triggering a frame-0 full-editor style recalc. For a single-finger stationary hold, it delays setting
`data-editor-touch-selecting` for 180 ms (cancelling immediately if the contact
moves past `MOVE_SLOP`), which lands well before iOS's native long-press
recognition while leaving scroll swipes untouched. Multi-tap contacts
(`tapCount > 1`, where selection starts immediately) set the attribute and
attach the non-passive `touchmove` drag listener immediately; single-finger
holds attach the non-passive `touchmove` listener once the 550 ms hold activates
selection. [style.css](../../packages/editor/src/style.css)
makes visible rows unselectable while `data-editor-touch-selecting` is active
and disables native touch callouts on the virtualized editor. Touch-originated
row `selectstart` and `contextmenu` events are cancelled. Release and
cancellation restore selectable rows and remove the non-passive `touchmove`
listener, retaining CSS Highlight paint and generic DOM-range behavior.
Permanently unselectable rows failed 15 WebKit paint assertions and four
Chromium iframe DOM-selection assertions in the reviewed control.

The portable reproduction is
[mobile-custom-selection.html](../../examples/app/test/fixtures/mobile-custom-selection.html).
Serve the example app with an explicit free port, then open
`/test/fixtures/mobile-custom-selection.html` in Mobile Safari. In a control build,
remove contact-scoped row suppression and the row `selectstart` cancellation.
Hold `bravo` for at least 550 ms, drag into the third row, and release. Record the
session selection and native visible-row selections separately. Repeat after a
fresh load, then repeat 20 holds. Synthetic events can check listener ordering;
trusted device gestures are required to reproduce Safari's competing selection.

The accepted guarded simulator run recorded zero native visible-row selections
across 20 holds, retained `[6, 41]` after cross-row release, and allowed replacement
typing. The local evidence set is `custom-touch-evidence/native-guard`, including
`production.log` and the per-attempt screenshots. The upstream CSS property is
[documented by Apple](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariCSSRef/Articles/StandardCSSProperties.html).
No upstream browser bug is claimed for normal native long-press selection.

Keep the ownership guard while custom touch selection is active. Remove it only
with a qualified replacement selection owner. A native-layout experiment
and optional handles remain open.
Retest native gestures, all-engine highlight paint, and generic DOM selection
before changing row selectability.

## iOS focus selection collapse

Observed 2026-10-11 in Mobile Safari on the iPhone 17e simulator, iOS 26.5.
A trusted cross-row drag selected `[6, 41]`; release and input focus then produced
a native selection update at `[0, 0]`. Reading that update into the document
session erased the custom range and prevented the editor menu from opening.
Restoring the input during `focusin` alone did not protect every observed focus
write. A dependency-free failing reduction and the exact WebKit cause remain
unconfirmed, so this record does not classify native focus behavior as a browser bug.

[InputSelectionController](../../packages/editor/src/editor/input/inputSelectionController.ts)
uses `focusInputPreservingSelection()` to mark the focus operation as an input-window
write, then refreshes the hidden input from the document session. The `focusin`
listener also restores the current input window. Native selection synchronization
ignores editor-owned writes through the existing `writingInputWindow` guard.
Unrelated native input-selection changes continue to update the document session.

Use the same three-row touch fixture as the long-press reproduction. Blur the
textarea, hold `bravo`, extend into `third row`, and release. Record the session
range and textarea `selectionStart` and `selectionEnd` before focus, during
`focusin`, and after native `selectionchange`. With the workaround removed, the
observed failure collapses the session after release. The portable regression in
[mobile-custom-selection.spec.ts](../../examples/app/test/mobile-custom-selection.spec.ts)
forces a synchronous focus-time collapse and a `select` event. It verifies the
editor's ownership rule; it does not independently prove Safari's native trigger.

Remove the protected focus write only after the unguarded path preserves the
session and input range through repeated trusted holds, cross-row release,
replacement typing, and clipboard actions on supported iOS Safari versions.
Keep ordinary focus synchronization. No matching upstream report was verified.

## Native scroll offset precision

An editor scroll position can convert to a fractional native offset when the
document is taller than the browser's scrollable range. The browser can round
that offset. Reading the rounded value back as a fresh scroll would move the
logical position, sometimes by several rows in a very tall document.

[FixedRowVirtualizer](../../packages/editor/src/virtualization/viewport/fixedRowVirtualizer.ts)
remembers the requested and observed offsets when they differ by at most one
native CSS pixel. A scroll notification at that observed offset preserves the
logical request. Larger differences leave the write eligible for retry after
the scrollable extent is laid out. Native input retains the sampled offset
through the inverse mapping so a floating-point round trip cannot interrupt
a browser scroll animation. The sticky height limit uses the zoom of the
editor's scrollport. WebKit can lack `currentCSSZoom`, so the editor reads the
computed zoom values along the element's ancestor chain. Viewport layout and
explicit vertical scroll requests refresh the limit for large documents.
[CSS Viewport Module](https://drafts.csswg.org/css-viewport/#zoom-property)

When a viewport grows, the browser can clamp the old native position before
`ResizeObserver` delivers the new size. A scroll event can arrive first.
With fractional heights or CSS zoom, `scrollHeight - clientHeight` can differ
from the actual endpoint. When the live scrollport height has changed and the
offset is within two pixels of that estimate, the editor lets the browser clamp
the prior offset. A matching result preserves the logical anchor. A different
result restores the observed input before publishing the scroll position. Stable
scrollports skip the probe so native smooth scrolling continues.

Hiding a pane can make both native offsets read zero before `ResizeObserver`
reports the change. A queued scroll callback can then erase the saved position.
When an offset drops to zero, the virtualizer checks whether the scrollport
also lost its height. If so, it keeps the logical offset until the pane returns.
A visible pane still accepts a scroll to the origin.

To observe native precision, assign `80.3` to `scrollTop` on an overflowing
element and read it back. The [million-line browser test](../../packages/editor/test/millionLinePaint.browser.test.ts)
checks that an editor restores the requested logical offset on a capped scroller.
The restoration test passed on 2026-11-30 in Chromium 156, Firefox 157, and WebKit 27.2.

## Touch release scroll ordering

Observed 2026-10-11 in Chromium touch-fixture tests after moving the menu into
`@singapore-editor/plugin-ui`. Three tests retained their selection but timed out
waiting for the menu. The release path focused the hidden input, and a subsequent
scroll notification cancelled the newly opened menu. This is an editor event-ordering
failure, with no reduced browser bug or engine-specific root cause established.

[TouchSelectionController.end](../../packages/editor/src/editor/input/touchSelection.ts)
settles the end notification on the next animation frame. Scroll notifications
while that frame is pending leave settlement intact. Later scrolling, a new
contact, cancellation, wheel input, and edits dismiss the menu through the normal
cancel notification. The browser editor owns gesture settlement and menu creation.

Reproduce with the portable three-row fixture: hold `bravo`, release, focus the
hidden textarea, and deliver a scroll event before the next frame. The menu must
appear after settlement. Deliver another scroll event after settlement; the menu
must close. A double tap and a hold on a newly mounted editor exercise the same
ordering. The example app's mobile-selection browser tests
cover those paths.

Remove the deferral only when synchronous end notification survives release-time
focus and scroll notifications in the same checks and trusted mobile gestures.
Retain menu dismissal for later user scrolling. No upstream report is warranted
from the current evidence.

## Touch menu visual viewport

Implemented 2026-10-11 for mobile browsers exposing `window.visualViewport`.
This is normal viewport behavior, not a Safari bug. The on-screen keyboard can
reduce the visible viewport while layout-viewport dimensions remain unchanged.
Pinch zoom can also change the visible viewport's size and offsets. A fixed menu
clamped only to the layout viewport can sit behind the keyboard or outside the
visible area.

[TouchSelectionMenu.position](../../packages/editor/src/editor/input/touchSelectionMenu.ts)
uses the visual viewport's width, height, and offsets, and repositions on its
`resize` and `scroll` events. It reads current selection geometry, leaves an 8 px
margin, and places the menu above or below the selection as space allows.
Browsers without that API use document viewport dimensions.

A portable reproduction needs one fixed-position toolbar and a focused textarea
on a page with `width=device-width`. Show the keyboard, then pinch zoom and pan.
Compare `document.documentElement.clientHeight` with `visualViewport.height`,
and record `offsetLeft` and `offsetTop`. Clamp the toolbar to each viewport in
turn. The layout-only control can leave the visible region. Use the three-row
editor fixture to repeat the same actions with the real selection menu.

The example app's 320 px light and dark checks verify layout bounds; they do not
prove keyboard or pinch behavior. Trusted simulator evidence verifies menu
availability with the keyboard, and physical-device pinch acceptance remains
open. The [VisualViewport API](https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport)
defines these coordinates and events. Keep this geometry while the menu is fixed
in document coordinates. Remove it only if the menu's positioning model directly
tracks the visible viewport, with keyboard and pinch acceptance preserved.

## Clipboard metadata across native and Async Clipboard routes

Chromium stores custom formats from ClipboardEvent separately from the Async Clipboard API's web custom formats. A copy from one route loses its custom format when read by the other. Singapore carries whole-line and multicursor metadata in a versioned attribute on the shared HTML format. Paste uses the attribute only when its fragments reconstruct the accompanying plain text. An unstyled single selection still uses the route's custom format for provenance, since pasting it only needs plain text.

When `text/plain` starts with U+FEFF, Async Clipboard writes the plain text as a string alongside the HTML. Chromium strips the leading U+FEFF when it decodes a plain-text Blob.

[Chromium's web custom formats documentation](https://developer.chrome.com/blog/web-custom-formats-for-the-async-clipboard-api)

## Touch clipboard user activation

Verified 2026-10-11 through trusted Copy, Cut, and Paste actions in Mobile Safari
on the iPhone 17e simulator, iOS 26.5. Clipboard access requires a secure context
and can require user activation or a paste permission prompt. These restrictions
are intended platform behavior. API presence alone does not establish permission.

[TouchSelectionMenu.run](../../packages/editor/src/editor/input/touchSelectionMenu.ts)
invokes the action synchronously in its click handler. It awaits the result only
after the action has requested clipboard access. Moving invocation behind a timer
or other deferred work can lose the activation Safari requires. Rejections keep
the menu open and show the action's failure message. Paste uses the editor's
existing paste-provider pipeline.

For a dependency-free reproduction, serve a button over HTTPS or localhost.
Compare `navigator.clipboard.writeText('example')` directly inside its click handler
with a call after `setTimeout` outside that gesture. Repeat with `readText()` and
accept or reject the browser's paste prompt. The direct call can still reject
when permission or policy denies access; that result is independent of selection.
For the editor path, hold `bravo` in the touch fixture and use Copy, Cut, and Paste
through actual taps. Synthetic event dispatch and an injected clipboard verify
application logic, not Safari permission or trusted activation.

[WebKit's Async Clipboard API description](https://webkit.org/blog/10855/async-clipboard-api/)
records the secure-context and user-gesture requirements. Keep synchronous action
invocation while privileged commands require activation. Remove any browser-specific
handling only after supported Safari accepts the replacement invocation path;
retain clipboard rejection feedback and paste-range validation.

## Touch haptic availability

Enable haptics with the browser editor option `touchSelection: { haptics: true }`.
On browsers exposing `navigator.vibrate`,
[TouchSelectionActions](../../packages/editor/src/editor/input/touchSelectionActions.ts)
requests an 8 ms pulse when selection starts, its range changes, and the menu opens.
The intended Android path depends on browser support, activation, device hardware,
and user policy. Physical Android tactile output has not been accepted.

Safari does not expose the Vibration API. Its native checkbox switch can request
platform haptics through a trusted activation.
[TouchSelectionMenu](../../packages/editor/src/editor/input/touchSelectionMenu.ts) uses a label
with a hidden `input type="checkbox" switch` when switch support exists and
Vibration API support is absent. The actual switch activation runs the menu action.
This is a candidate for feedback on a trusted menu tap; physical iPhone feedback
from the hidden switch has not been verified. It provides no tick for the hold timer
or range-extension callbacks. Scripted `click()` and `checked` writes do not create
trusted native activation, even inside an unrelated user gesture.

The reviewed upstream
[CheckboxInputType.cpp](https://github.com/WebKit/WebKit/blob/ce1fa925b83a6d324929839277036aaa2e30a652/Source/WebCore/html/CheckboxInputType.cpp)
requires trusted click state before `performSwitchVisuallyOnAnimation`, and requires
a processing user gesture for click-trigger haptic feedback. This source inspection
explains the limitation; it is not a trace of the installed Safari engine.
[WebKit bug 309082](https://bugs.webkit.org/show_bug.cgi?id=309082) is the cited
issue for scripted switch haptics. The report is access-restricted, so its
contents and status could not be verified. No additional issue has been filed.

A portable physical-device control contains a visible native checkbox switch,
a label activating that switch, and a button calling `switchInput.click()`.
Compare trusted direct taps, trusted label taps, and the scripted button path.
Then hide the switch as the plugin does and repeat the label tap. Record both
`click.isTrusted` and whether the device produces feedback. Check the plugin's
Copy action, keyboard focus, and accessibility separately. A passing DOM test or
simulator run cannot establish tactile output.

Keep the feature optional. Replace the switch candidate only after a supported
Safari haptic API or qualified native control provides physical-device feedback
without taking over editor contacts. Remove the trusted-activation limitation only
when the upstream behavior and supported Safari device checks both permit it.

## Copying absolutely positioned rows joins their lines

Verified 2026-10-30 on Linux with Playwright 1.63.0. Chromium and WebKit join the rows;
Firefox separates them in the reduced case. The handler runs in every engine, so copies
also read virtualized rows that are not mounted.

### Symptom

Selecting a document snapshot or a live editor as part of the page and copying it
pasted every line run together, for example
`npm install @singapore-editor/core# or: pnpm add @singapore-editor/core`. A selection
from a heading into an editor lost its line breaks the same way.

### Root cause

Editor and snapshot rows are absolutely positioned. Chromium and WebKit add line
breaks between blocks in the normal flow only, so out-of-flow rows contribute their
text with nothing between them. A virtualized editor also has only its
mounted rows in the DOM.

### Fix

[selectionCopy.ts](../../packages/editor/src/editor/editing/selectionCopy.ts) handles the
document's `copy` event when the page selection reaches a shown snapshot root or a
live editor. Page text around those regions still comes from the browser's own
serialization. A snapshot contributes its rows' text with a line break wherever the
source line ends, and an editor contributes the document text between the selection's
boundaries. Hidden snapshot alternatives and editors that are still preparing are
skipped. A selection inside one editor stays with that editor's own copy handler.
Editors install the handler; pages showing snapshots alone call
`installPaintSnapshotCopy(document)` from `@singapore-editor/dom`.

Shift-click inside an unfocused editor, with the page selection anchored outside it,
extends that page selection. The editor places the new end through its own hit test
because WebKit does not extend a page selection onto the editor's layered rows; the
rows then paint the editor's part from `selectionchange`.

### Minimal reproduction

```html
<h2>Title</h2>
<div style="position: relative; height: 44px; font: 14px monospace; white-space: pre">
  <div style="position: absolute; top: 0">first line</div>
  <div style="position: absolute; top: 22px">second line</div>
</div>
<script>
  getSelection().selectAllChildren(document.body)
  console.log(JSON.stringify(getSelection().toString()))
  // Chromium: "Title\nfirst linesecond line". WebKit: "Title\n\nfirst linesecond line".
  // Firefox: "Title\nfirst line\nsecond line".
</script>
```

<a id="firefox-beforeinput-textarea-rewrite"></a>

## Rewriting a textarea inside `beforeinput` drops Firefox's native `input` event

Verified 2026-11-25 on Linux with Firefox 157 (Playwright). Chromium recomputes the native edit
against the updated textarea value and fires `input`; Firefox aborts the native edit and emits no
`input` event.

### Symptom

After lazy sequential typing leaves the hidden `<textarea>` behind the live document, pressing a
native deletion shortcut whose editor keybinding is unbound (for example `Ctrl+Backspace` firing a
trusted `deleteWordBackward` `beforeinput`) drops the deletion completely in Firefox when the
`beforeinput` listener flushes `textarea.value`.

### Root cause

When script assigns `textarea.value` inside a trusted delete `beforeinput` listener, Gecko cancels
the pending native editor mutation instead of re-running it on the new value, so the follow-up
`input` event never fires.

### Fix

In `InputSelectionController.#handleBeforeInput`
([inputSelectionController.ts](../../packages/editor/src/editor/input/inputSelectionController.ts)),
whenever the hidden textarea is stale and a cancelable native delete `beforeinput` arrives
(`deleteContentBackward`, `deleteContentForward`, `deleteWordBackward`, `deleteWordForward`,
`deleteSoftLineBackward`, `deleteHardLineBackward`, `deleteSoftLineForward`,
`deleteHardLineForward`), the editor cancels the native event with `event.preventDefault()`,
applies the deletion directly against the live `DocumentSession`, and flushes the hidden textarea.

## CSS Custom Highlight cross-engine repaint and scale costs (`tokenPainting` fallback)

Verified 2026-11-25 against Chromium 156, Firefox 155, and WebKit 26.6.

### Symptom

CSS Custom Highlights remains Singapore's default token paint path for normal virtualized views,
but carries three engine-level costs today:

- **Chromium:** Mutating `CSS.highlights` or row DOM triggers a full-viewport highlight repaint
  across every mounted highlighted row (~40–49 paints per keystroke), and large unvirtualized or
  tall content-mode views with tens of thousands of `StaticRange` entries drop to ~20–25 fps.
- **Firefox:** `scheduleHighlightRepaintNudge()` must delete and re-insert every `CSS.highlights`
  entry after highlight mutations over recycled rows (see above).
- **WebKit:** Carrying ~30,000 live `StaticRange` entries costs ~65 ms/frame even without DOM
  mutations.

### Seam and behavior

Row syntax token painting is abstracted behind `RowTokenPainter`
(`packages/editor/src/virtualization/rowTokenPainter.ts`) with two implementations selectable via
`tokenPainting?: 'auto' | 'css-highlight' | 'spans'` (and `setTokenPainting()`):

- `'css-highlight'`: uses the existing `CSS.highlights` + `SharedTokenHighlights` path.
- `'spans'`: renders minimal inline `<span class="editor-token-N editor-token">` runs inside mounted
  rows backed by `SharedStyleRules`, emitting bare `Text` nodes for unstyled runs and coalescing
  adjacent same-style runs.
- `'auto'` (default): keeps `'css-highlight'` for standard virtualized views, and falls back to
  `'spans'` when `CSS.highlights` / `Highlight` is unavailable or when a non-virtualized (`content`
  or `static`) view mounts at least 200 rows or 2,000 token segments (with hysteresis at 140 rows
  and 1,400 segments).

### Documented `'spans'` mode tradeoffs

- **Missing Highlight API:** When `CSS.highlights` or `Highlight` is absent, syntax tokens and
  highlight overlays (`dim` / `textDecoration`) still paint through `'spans'`; ordinary non-overlay
  range highlights (`find`, `semantic`, `diagnostics`, `bracket-match`) store their logical ranges
  without throwing and degrade cleanly to no-op paint.
- **Overlapping syntax tokens:** Resolved deterministically via an O(k log k) endpoint sweep where
  later segments win per paint property (`color`, `backgroundColor`, `textDecoration`), rather than
  document-global `CSS.highlights` registration order; translucent syntax backgrounds do not
  alpha-stack within the syntax layer.
- **Range highlight stacking:** Per CSS Pseudo-Elements Level 4, any color-producing `::highlight()`
  range highlight paints above DOM `<span>` text color (including negative-priority ones), and a
  colorless `::highlight()` background wash paints behind text glyphs and above any `<span>`
  `background-color` (whereas in `'css-highlight'` mode a priority `-100` wash paints below a
  priority `0` token background).
- **Gecko non-inherited `::highlight()` backgrounds on token spans:** In Firefox, a rule matching
  only `.editor-virtualized-row::highlight(name)` does not apply non-inherited properties such as
  `background-color` to text nodes inside descendant `<span class="editor-token-N editor-token">`
  elements. `rangeHighlightRule()` targets both `.editor-virtualized-row::highlight(name)` and
  `.editor-token::highlight(name)` inside the view's highlight scope so range backgrounds paint
  consistently across Chromium, Firefox, and WebKit without using a universal `*` selector.

## WebKit evaluates a module worker's entry URL a second time when a sub-chunk imports it

Verified 2026-12-01 against Playwright WebKit (27.2) and Safari / iOS WebKit on the built
`examples/app` production bundle (`worker.format = "es"`). Chromium deduplicates the worker entry
module cleanly.

### Symptom

In production ES-module worker builds, opening any highlighted file in Safari or Playwright WebKit
clears all Tree-sitter syntax highlights after logging:

- `undefined is not an object (evaluating 'g.loadWebAssemblyModule')`
- `Document source admission failed`

### Root cause

When a module worker entry statically imports modules that are also imported by dynamically imported
worker chunks (`scopeCompat`, `markdown`, `textStorageMaintainer`), Rollup/Rolldown hoists the
shared modules (`web-tree-sitter`, `@singapore-editor/core`, `workerLanguageRuntime`) into the
worker entry chunk (`treeSitter.worker-*.js`) and emits static imports in the sub-chunks pointing
back at the entry URL (`import { ... } from "./treeSitter.worker-*.js"`).

WebKit does not deduplicate static imports of the worker's own entry URL against its module map, so
loading a dynamic sub-chunk fetches and evaluates `treeSitter.worker-*.js` a second time inside the
same worker. That creates a second uninitialized `web-tree-sitter` instance and a second empty
`DocumentWorkerReader`, overwriting `onmessage` and breaking both WASM loading and source admission.

### Fix

`packages/tree-sitter/src/treeSitter/treeSitter.worker.ts` is a thin entry shell with zero static
runtime imports and zero exports. It installs `onmessage` synchronously to queue early messages in
FIFO order and dynamically imports `./treeSitterWorkerMain`, which owns the actual worker runtime.
Because the entry shares no runtime modules with any sub-chunk, no bundler emits back-imports into
the worker entry URL, and every sub-chunk shares the cached `treeSitterWorkerMain` module instance
in WebKit's module map. `loadMarkdown()` also awaits `ensureParserRuntime()` before
`initializeMarkdown()`.

Regression coverage lives in:

- `scripts/build-package.ts` (`rejectWorkerEntryBackImports`) and `scripts/umbrella-browser.ts`
- `packages/tree-sitter/test/worker-bundle-invariant.test.ts`
- `examples/app/test/production-highlighting.prod.spec.ts` (Playwright WebKit against the built
  production bundle on desktop and 390 px mobile viewports)

## Synthetic paste events can lose their payload in Firefox

Verified on macOS with Firefox 157.0 and WebKit 27.2 on 2026-12-27.
Populate a `DataTransfer` with plain text, pass it as `clipboardData` to
`new ClipboardEvent('paste', ...)` and dispatch the event on a textarea.
Firefox delivered a different, empty transfer to the listener. WebKit kept the
original transfer. The Firefox result made a working editor look unable to paste.

The [first-input tests](../../packages/singapore/test/firstInput.browser.test.ts)
attach the transfer directly to a cancelable paste event, as the
[fixed-row benchmark tests](../../packages/editor/test/fixedRowsEditor.browser.test.ts) do. This checks
the editor's paste handling without reading or changing the system clipboard.
No upstream issue was filed.

## Composition can commit before its end event

Reproduced with synthetic composition events in Playwright WebKit 27.2 and
Firefox 157 on macOS, 2026-12-27. Start a composition, call `clear()` or
`setText`, then send `beforeinput` with `inputType: 'insertFromComposition'`
before `compositionend`. Treating that commit as ordinary input inserts the
discarded candidate in the new document.

[Browser input](../../packages/editor/src/editor/input/browserInput.ts) tracks
the discarded composition until it ends or another starts. While the input
remains attached, the IME still owns its keys. Synthetic key and input events
without `isComposing` reproduced unwanted Backspace, Enter and arrow commands
in Chromium, Firefox and WebKit. Keep the key's native default action and
ignore its edits in the replacement document until `compositionend`.
The [regression tests](../../packages/singapore/test/firstInput.browser.test.ts)
also commit a fresh candidate and undo it. This is an editor lifecycle issue.
No upstream issue was filed.

## EditContext can finish composing while detached

In Chromium, start a composition on the editor's EditContext, detach the
session, dispatch `compositionend` on the old context and call `clear()`.
If the end listener only runs while editing is enabled, a subsequent
`textupdate` can be mistaken for the discarded candidate.

The [input controller](../../packages/editor/src/editor/input/browserInput.ts)
observes the end of a composition for the lifetime of the view. Text updates
remain disabled while detached. The [EditContext tests](../../packages/editor/test/editContextInput.browser.test.ts)
simulate completion on either side of `clear()` and exercise a preview
handoff with Chromium's native composition commands.

## Rewriting a discarded textarea candidate restarts composition in Chromium

On macOS, Chromium's native IME commands reproduced this on 2026-12-27.
A text gate replaced the document during `compositionstart`. Restoring
`textarea.value` from each discarded `input` event made Chromium send
a second `compositionstart` for the next candidate, with no intervening
`compositionend`. That allowed the final candidate to reach the replacement.

[Browser input](../../packages/editor/src/editor/input/browserInput.ts)
ignores the cancelled native input events and restores the accessible text
window when composition ends. The [regression test](../../packages/editor/test/editContextInput.browser.test.ts)
sends successive candidates, commits and types another character on both input routes.

When the textarea becomes read-only for a preview, Chromium can omit the
end event. Re-enable window synchronization when editing resumes in that case,
and still reject a late commit from the outgoing gesture.

## A read-only toggle can leave a native textarea composition active

Verified in Chromium on macOS and Linux on 2026-12-28. Start with `ab` and
compose `にほ` at its end. Make the editor read-only and editable again without
moving focus. Backspace produces `deleteContentBackward` with `isComposing`
false even though the textarea still contains `abに`. Importing that change
leaks `に` to the document and transaction listeners. Canceling the composition
can hide the mistake by deleting the leaked character again.

Keep the canceled candidate separate from the document until the native
gesture ends. Restoring the textarea immediately on unlock made Backspace
delete the real `b`. For a new plain text insertion on the same document,
restore the input window and use only the new text, even if the browser
delivers `input` without `beforeinput`. A replacement document cannot accept
any part of the old gesture. Chromium ends EditContext composition on
detach, so Backspace after reattachment edits the document normally.

The [native input tests](../../packages/editor/test/editContextInput.browser.test.ts)
check the text and transaction history immediately after Backspace and again
after cancellation. The [public tests](../../packages/singapore/test/firstInput.browser.test.ts)
exercise a draft and a loaded document across all three browsers.

## Rewriting a textarea can interrupt composition without an end event

In Chromium on macOS, compose `にほ`, replace the document and reset a
surrounding form without blurring the textarea. The same issue occurs with
`textarea.setRangeText` and a direct assignment to `textarea.value`.
Chromium can end composition without sending `compositionend` or `input`.
Waiting for either event can then block every subsequent keystroke.

The [input controller](../../packages/editor/src/editor/input/browserInput.ts)
ignores the rewrite and any trailing commit. A trusted textarea keydown
outside the IME restores the current document's input window. Synthetic keys,
composing keys and IME processing keys (229) cannot release that guard. The
[native tests](../../packages/editor/test/editContextInput.browser.test.ts)
check a load, a load while read-only and a clear. Each test types two new
characters and verifies that one undo removes them without restoring the candidate.

The next operation can also be a new composition with no intervening key.
After composing over `ab`, clearing the document and resetting the form, a
fresh commit of `日本` could incorrectly produce `日本ab`. The old input
window made an insertion at zero look like a correction behind the caret.
Read the reset textarea's current window on `compositionstart` and apply the
candidate at the live session selection. Writing into the textarea at this
point could interrupt the new composition.

## Moving a composing editor between panels can skip compositionend

In Chromium on macOS, start a native textarea composition and move the
editor's existing host into another connected panel with `panel.append(host)`.
The browser can omit both the blur and the end of the native gesture.
Typing on return then loses characters or stops entirely. Switching the
editor to read-only and loading another document before the move reproduced
the same failure.

On a new textarea focus, [browser input](../../packages/editor/src/editor/input/browserInput.ts)
retires any previous composition before restoring the accessible input window.
The [regression tests](../../packages/editor/test/editContextInput.browser.test.ts)
type in a separate input between two visits to the editor and verify both
values after moving an unchanged, replaced or cleared document.

## A rejected edit can be delivered again

In Chromium, a text gate that edited the first draft while an IME candidate was
active left `compositionend` free to replace the gate's new selection. This
reproduced with native IME commands on both textarea and EditContext. The
[input controller](../../packages/editor/src/editor/input/browserInput.ts) checks
the session, revision and selection that began the gesture and cancels the whole
composition if a candidate is rejected. The [native tests](../../packages/editor/test/editContextInput.browser.test.ts)
also cover a gate that edits and immediately undoes, restoring the old text.

When a second view of a shared buffer edits an earlier line, the original
selection still follows its anchors. Chromium's native IME commands reproduced
the lost commit on both input routes. The [composition target](../../packages/editor/src/editor/input/compositionTarget.ts)
follows consecutive edits in a live buffer only while they leave the original
anchors and replacement range intact. This range can extend behind the caret
for a correction. A change inside it cancels the candidate to preserve the
other view's text.

A deletion up to a selection boundary can leave exactly the same word under
the anchors. An insertion at that boundary can expand the replacement to
include the new text. Check the resolved bounds against each queued edit
before committing, including undo and redo from another view. A peer
inserting at an empty caret leaves nothing to overwrite. The native tests
verify both edits survive and undo keeps the peer's insertion.

Clearing or restoring undo history also sends a checkout event. Without a
new text revision, the selection stays valid and both input routes can
finish the replacement. A text drag can also finish at its original offsets.
A checkout can summarize several edits as one replacement spanning unchanged
text. Compare the actual text under the anchors in bounded reads, including
when the version advanced with no visible change.

Reapplying the same selection during composition creates new selection IDs.
Both input routes should accept the commit when every directed range still
matches. A real move cancels the candidate even if the host subsequently
restores the range. Synchronous text gates still require the original target.

EditContext delivers the replacement range in the first `textupdate`.
An application can already have applied remote edits inside `compositionstart`.
Check those edits against the eventual range, including any correction beyond
the caret. A direct buffer edit has no source view, and an explicit remote
write can carry the local view ID. The same anchored range checks apply to
direct edits made through the composing view. A pristine session has no
earlier document to follow. Its first edit must still belong to the gesture
that opened it.

For ordinary textarea input, the browser has already changed the value when
the `input` handler runs. A rejected change still in that value would be
included in the next diff. Restore the input window immediately outside IME
composition. The [first-input tests](../../packages/singapore/test/firstInput.browser.test.ts)
reproduce the leak with synthetic input events on Chromium, Firefox and WebKit.

## An edit author can open the view before its first selection paint

Verified in Chromium, Firefox and WebKit on macOS. Register an edit author
while mounting an editor, synchronize an empty value and focus the input.
The editor accepted typing, but its caret and IME candidate were invisible.
The draft had become a document before focus, so the pristine focus handler
no longer initialized the caret. [Opening the draft](../../packages/editor/src/editor/document/documentLifecycle.ts)
now paints its selection without moving a selection elsewhere on the page.
The [first-input tests](../../packages/singapore/test/firstInput.browser.test.ts)
check both visible composition and the final edit with and without a sync.

## Reassigning an attached EditContext ends a composition

Verified on macOS with Chromium's native IME commands on 2026-12-27. Start
composing, clear or replace the document, then send another candidate.
Writing the current context back to `element.editContext` ended the first
composition and started another for the same gesture. The commit entered
the replacement document.

[EditContext attachment](../../packages/editor/src/virtualization/editContext.ts)
now skips assignments when the element already has the requested context.
The [input tests](../../packages/editor/test/editContextInput.browser.test.ts)
verify the candidate stays out and a subsequent keystroke can be undone normally.
