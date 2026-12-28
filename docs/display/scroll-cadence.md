# Let prepared rows follow native scrolling

## Prior art

[CodeMirror](https://github.com/codemirror/view/blob/main/src/viewstate.ts)
keeps a margin of rendered text and biases it toward the direction of travel.
[TanStack Virtual](https://github.com/TanStack/virtual/blob/main/docs/api/virtualizer.md)
exposes overscan. The [WICG scroller proposal](https://github.com/WICG/virtual-scroller)
describes the gap between native movement and a JavaScript render.
Singapore already owns a measured window. A second virtualizer would have
to replicate folding, row heights, capped scrolling and horizontal chunks.
Use CSS sticky positioning to move the rows already in that window.

## How it works

Previously, the scroll thumb could move while the document waited for
JavaScript to translate the text and gutter. This kept large jumps complete
but held up small movements whenever an animation frame ran late.

The virtualizer still chooses the rows. [ScrollViewport](../../packages/editor/src/virtualization/viewport/scrollViewport.ts)
uses the first and last mounted rows to bound how far the browser can move
the text and gutter together. Inside that interval the browser needs no
new vertical transform from JavaScript. At either edge the last complete
screen stays visible until the virtualizer supplies the destination rows.

When a click arrives during a scroll, the editor uses that same interval
to determine which row is under the pointer. Diff snapshots measure inline
tints against a mounted row so the offsets agree with the text on screen.

## Threat model and non-goals

A delayed main thread, large jump or reversal must never uncover unmounted
space or separate line numbers from text. Intentional space below the last
line counts as prepared content. When the viewport shrinks, the first visible
row stays in place until the editor measures the new height. A taller viewport
can expose new space until layout runs. Overlays stay pinned, though a sticky
header can update one frame late.

Compressed coordinates still need logical remapping. Vertically padded
hosts keep their stationary clip. Page scrolling, saved paint and horizontal
scrolling retain their own positioning rules. This change leaves the
[garbage collection experiments](../../plans/scroll-garbage-collection.md)
and the choice of syntax painter for later.

## Verification

The [viewport tests](../../packages/editor/test/codeViewport.browser.test.ts)
check both directions before a frame callback, pointer targets at the limits,
padding and final geometry. Run them in Chromium, Firefox and WebKit alongside
the large document and render performance tests. The
[diff tests](../../packages/diff/test/browserDiff.browser.test.ts) capture
a snapshot while native scrolling is ahead of JavaScript.

Compare the same 100,000-line demo before and after with a native wheel
gesture. Record changes in the visible text separately from scroll events.
Repeat while delaying animation callbacks to every third frame. The delayed
run tests how much movement the browser can handle on its own.
