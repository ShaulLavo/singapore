# Markdown Preview

In the [split demo](../../examples/app/src/demo/MarkdownEditorPane.tsx), Source and
Preview share a text buffer. Each pane has its own focus, selection and scroll position.
Preview also works with plain `setText`. See the [package guide](../../packages/markdown/README.md)
for setup and stream options.

## Mode and view lifetime

| Mode             | Display                                           | User edits |
| ---------------- | ------------------------------------------------- | ---------- |
| Source           | Virtualized Markdown as typed                     | Yes        |
| Reveal (default) | Formatted rows with markers near the selection    | Yes        |
| Visual           | Formatted rows with markers hidden at the caret   | Yes        |
| Preview          | A semantic article with native selection and copy | No         |

[MarkdownMount](../../packages/markdown/src/plugin.ts) keeps Source, Reveal and Visual on
the editor's rows. Reveal and Visual share the same [projection](../../packages/markdown/src/projection.ts).
Only Reveal shows the underlying markup when the selection touches it.

[PreviewMount](../../packages/markdown/src/preview.ts) observes document presence
and language. It activates a nested plugin only for Markdown. MDX stays in its
existing source view. The nested scope owns the read-only hold. Leaving Preview,
switching languages, clearing the document or disposing the editor releases the
scope. A separate host hold remains in effect.

The [content view](../../packages/editor/src/editor/view/contentView.ts) owns focus,
height and scroll offsets while the row renderer is suspended. The host restores
the source scroll position when returning to the same document. The article sits
outside the row keymap root so browser Find works on the page. Hosted keymaps
should leave Mod+F unclaimed in the article.

The [plugin host](../../packages/editor/src/plugins.ts) deactivates plugins that
declare `requiresRows`, including Find, minimap, sticky scroll, scope lines,
gutters, bracket matching, hover and spellcheck. A late registration waits for
rows to resume. Other contributions can read `rowsSuspended` on the view
snapshot. [Collaboration](../../packages/collaboration/src/plugin.ts) keeps
synchronizing the buffer but stops drawing peers and publishing a hidden caret.

## Updating the article

A read-only view rejects `editor.edit()`, undo and authoring. A host can replace
the document with `setText`, send accumulated text with `syncText`, reconcile a
session or apply edits to a shared buffer. The source pane keeps its own selection
and undo history. The [public kit tests](../../packages/singapore/test/markdown.browser.test.ts)
cover both standalone and shared use.

For a streaming reply, create a plugin per view. `configure` replaces options on
all mounts of that plugin and the options survive document changes. Use
`previewInput: 'open'` while chunks arrive and `'ended'` on completion or
cancellation. Ending a stream requests an exact tree even without another edit.
Cancel the old producer before reusing a view for a new reply.

The [worker reader](../../packages/tree-sitter/src/markdownPresentation.ts)
binds the published records to the parsed revision of a live session. It can
[recover a lost snapshot](../architecture/worker-topology.md#markdown-presentation)
even after the stream ends. A suspended view requests a minimal syntax range to get this binding
without mounting source rows. Only Preview requests a full presentation from
the retained Markdown parser. A shared highlighting service shares the worker,
but views can still have separate analysis sessions.

The worker calls `presentation({ input })` and returns the tree with UTF-16
ranges. It also reads the front matter decoration because the tree omits
metadata. Pending links and images are inert. The view drops stale responses
by generation and keeps at most one active extraction and one waiting job.

### Keeping typing responsive

- Render the first article immediately. From 16,384 units, wait for a 120 ms
  pause before starting another file extraction. Open streams cap postponement
  at 400 ms. Only a job admitted by the scheduler can enter the worker queue.
- Above 131,072 units, switch to labelled read-only source. Resume the article
  below 122,880 units to avoid flickering at the boundary. A new document starts
  with a fresh size decision. See [known limits](../limitations.md).
- [Code highlighting](../../packages/markdown/src/codeHighlights.ts) submits
  the displayed block value, which already excludes quote markers, fences and
  list indentation. Two requests can run at once per view. A changed callback
  cancels the old jobs and keeps previous colors until replacement tokens arrive.
  Missing languages, failed requests and blocks longer
  than 16,384 units stay plain.

## Rendering and selection

[ArticleBuilder](../../packages/markdown/src/article.ts) creates known elements
and text nodes. Raw HTML stays text. Links use [destination validation](../../packages/markdown/src/linkDestination.ts).
Fragments resolve inside the pane. Images make no requests by default.
The host can approve HTTPS, same-origin HTTP or blob URLs and owns blob cleanup.

[ArticleUpdate](../../packages/markdown/src/articleUpdate.ts) reconciles the tree
against mounted elements. It preserves approved images, completed code spans
and unchanged blocks. It uses [tracked ranges](../positions/anchors.md) to
match blocks after edits. During a selection it keeps intersecting blocks in
place and patches their siblings. Moving the selection within a deferred block
does no rendering work. When the selection leaves, the newest tree supplies
the replacement. If the text changed again, the patch waits for a current tree. Footnote numbers stay stable by identifier until the remaining
patches are applied.

The [split demo](../../examples/app/src/demo/markdownPreview.ts) synchronizes
scrolling in both directions. Whichever pane you scroll stays under native
control. The other eases toward the matching position and settles within
180 ms of the last scroll event, or moves immediately with reduced motion.
A binary search locates neighboring article blocks and the projected source
rows at their offsets. Interpolation between those positions keeps scrolling
continuous through tall blocks. At the end of Preview, the last source
row lines up with the bottom of the editor. You can still scroll Source past
that row while Preview stays at the end. Turning off sync cancels any pending
movement.

## Printing

The demo enables Print when the latest ended article is ready. `beforeprint`
flushes deferred patches, including selected text, so the printed article shows
one revision. The print stylesheet hides editor chrome, removes scroll clipping,
wraps code and repeats table headers. Native printing while a tree is pending
shows an availability notice. A virtualized fallback cannot print the complete
document. After printing, the view restores its position and any surviving range.

The [browser tests](../../packages/markdown/test/article.browser.test.ts) cover
stream completion, selection, highlighting, image loading, size transitions and
plugin suspension. [Workbench tests](../../examples/app/test/workbench-demo.spec.ts)
exercise the split, synchronized scrolling, Composer replies and multi-page PDF.

## Measuring the typing budget

Run `bun run --cwd packages/markdown bench:preview` on a quiet machine
after building the workspace. The [benchmark](../../packages/markdown/bench/preview.browser.ts)
compares equal-width source panes with Preview off and on. It makes 200 edits
three animation frames apart after 12 warm-up edits. For superseded edits the
first frame with current syntax records counts for every waiting edit. The
budget is at most 16 ms of added p95 latency per case. This measures readiness
at a frame boundary. It does not measure when pixels reach the display.

The benchmark separately records initial DOM construction and a worker round
trip, including extraction. Whole-tree work can compete with source highlighting
even on a shared worker. See the [parser measurements](https://github.com/ShaulLavo/tree-sitter-md/blob/282e95207f6764e762a27b307156c6e81d635341/docs/reference/performance.md#reading-a-complete-document)
for extraction costs independent of the editor.
