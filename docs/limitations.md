# Known limits

This page records Singapore's hard limits, bounded work and degraded behavior. It is an inventory checked against the source. It includes limits in optional packages; attaching a package makes its limits relevant to your editor.

Text lengths count UTF-16 code units unless an entry says bytes or pixels. A code unit is neither a UTF-8 byte nor a grapheme. Many emoji occupy two code units, and a grapheme can contain several characters.

The [browser quirks document](https://github.com/ShaulLavo/singapore/blob/main/docs/display/browser-quirks.md) records engine bugs and their workarounds. This page records what the editor can measure, display, analyze or transfer. Cache eviction and transport chunk sizes generally bound retained work; they do not set a maximum document size.

Each entry names its source and whether the limit is expected to change.

## Markdown Preview

- [Article rendering](../packages/markdown/src/preview.ts) requires a complete tree.
  Above 131,072 UTF-16 units it switches to labelled read-only source. It returns to
  the article below 122,880 units or on a new eligible document. This gap prevents
  repeated switches near the limit. Parser failures also show source. Printing is
  available only for a current, ended article.
- [Code highlighting](../packages/markdown/src/codeHighlights.ts) runs at most two callbacks at a time per view and skips blocks above
  16,384 UTF-16 units. The entire block stays visible as plain code.
- These initial limits bound whole-document extraction and snippet work. Revisit
  them with measured transfer, render and typing costs.

## Text measurement and scrolling

### Fixed-row benchmark

The [benchmark control](../packages/editor/bench/fixedRows/README.md) renders fixed-height unwrapped lines. It uses
the shared vertical virtualizer with 32 extra rows on either side of the visible
window. Each mounted line occupies a full DOM text node. A single very wide line
can therefore reach the browser's text layout or horizontal scroll limits. The
production editor provides horizontal chunking, wrapping and inline projections.
Mount the benchmark in the document's light DOM. It reads selection and
hit-testing positions from the owner document. Selection across a shadow
root is unsupported.

The control accepts one row mapping plugin at a time. Its folding plugin owns that
mapping while installed. The browser's native find and print see only mounted
rows. Use the text snapshot for whole-document operations.

In an editable view, Select All covers the document, including unmounted
text. In a focused read-only view, use Command+A on macOS or Control+A
elsewhere to select the whole document. The browser's Edit menu targets
the page in read-only mode. Chromium and WebKit can select the entire
document when both native endpoints stay inside the focused view. A
page-wide selection, including Firefox's page selection, stays with the
browser and only includes mounted text from the editor.

Mouse drags and Shift-click keep the original anchor when it scrolls out
of view.
Dragging text within the view moves one selection at a time. A change to
the buffer during the drag cancels the drop. Copy and paste support multiple
selections.

### Viewport highlighting

The optional [syntax colors plugin](base-editor.md#add-syntax-colors) requires
CSS Custom Highlights. With a snippet service, each contiguous group of mounted
lines has its own parser context. A fold can split a multiline string or comment.
Use a source backed by a document tree or install a language grammar for context
outside the mounted text.

### Line index cache

For immutable sources of at least 16,384 UTF-16 units the [line index](../packages/textbuffer/src/lineIndex.ts)
keeps newline counts for 4,096-unit blocks and caches local offsets for at most
eight blocks. A jump outside that cache may rescan part of one block. Sequential
reads reuse the local offsets. Before reclaiming original text, the collector
materializes the offsets in steps so the replacement index can release the
original string. Reading the full low-level `offsets` array also allocates a
dense index. Neither operation limits which lines the editor can reach.

### BiDi row measurement

- Limit. A rendered row containing right-to-left text is refused at **32,000 code units or more**. A BiDi grapheme longer than **50 code units** is also refused, even in a shorter row.
- Source. `BIDI_LINE_MEASUREMENT_CEILING`, `MAX_ROW_TEXT_NODE_LENGTH`, `bidiMeasurementRefusal`, `hasOversizedGrapheme` and `setUnmeasurableBidiRowText` in [virtualizedTextViewRows.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/virtualization/virtualizedTextViewRows.ts#L109).
- What you see. The row becomes an endpoint-only placeholder. Its label reports the line or grapheme geometry ceiling. Interior text and interior caret geometry are unavailable in that row. The document text remains in the buffer.
- Why. BiDi needs the browser's visual ordering. Splitting its text into independently positioned horizontal chunks would lose that ordering. The ceiling bounds native layout and geometry work; the 50-unit node bound also limits range measurement within a text node.
- Outlook. No change is planned. Proportional text below has an independent ceiling and remains editable beyond it.

### Proportional row measurement

- Limit. Native intact-row geometry applies strictly below **5,000 UTF-16 code units**. At **5,000 or more**, proportional rows use bounded shaped-run approximation. The independent `BIDI_LINE_MEASUREMENT_CEILING` remains **32,000**.
- Source. `PROPORTIONAL_INTACT_NODE_CEILING = 5_000` in [nativeCarets.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/virtualization/nativeCarets.ts), `nativeRowCarets` in [virtualizedTextViewGeometry.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/virtualization/virtualizedTextViewGeometry.ts), and `shouldChunkLine` and `updateRowTextChunks` in [virtualizedTextViewRows.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/virtualization/virtualizedTextViewRows.ts).
- DOM budget. A mounted plain left-to-right proportional row (printable ASCII and tabs) below the ceiling retains one intact text node. Its horizontal window starts at zero and includes the complete rendered row. Monospace and inline replacements retain their horizontal text windows. Native geometry is measured lazily on mounted rows; canvas shaping still owns document-wide projection and wrapping.
- What you see. Longer proportional rows remain editable with approximate caret, selection and wrapping geometry. The row reports `data-editor-shaping-geometry="approximate"` and `data-editor-shaping-ceiling="5000"`. The diagnostic `view.nativeShaping.degraded` records `reason: "line-length"`, `length`, `ceiling` and `path: "bounded-shaped-runs"`. The existing oversized-BiDi placeholder behavior above still applies to right-to-left rows. Inline replacements and rendered control characters keep their existing geometry owners.
- Why. An intact text node preserves kerning, ligatures and native insertion positions within the mounted-row budget. Splitting a native shaping run can change the painted text. The longer-row fallback bounds retained text and geometry work.
- Outlook. No change is planned. The ceiling was selected from three-engine 2k, 5k, 10k and 15k cost experiments: 5k was the largest tested candidate with edits below 8.3 ms and WebKit scroll frames near 16 ms. It bounds intact-row work; these experiments do not establish key-to-paint latency or a budget on every device.

### Native scroll height

- Limit. The default physical scroll extent is **16,000,000 CSS pixels**. Both height modes lazily probe the browser's sticky-position limit when logical content height exceeds **4,000,000 pixels**, one quarter of the default. The measured cap can be lower, especially in Firefox. There is no fixed Firefox value in the source.
- Source. `DEFAULT_MAX_SCROLL_HEIGHT` in [fixedRowVirtualizer.ts](../packages/editor/src/virtualization/viewport/fixedRowVirtualizer.ts), `stickyScrollHeightLimit` in [scrollViewport.ts](../packages/editor/src/virtualization/viewport/scrollViewport.ts), and `renderSnapshot` in [virtualizedTextView.ts](../packages/editor/src/virtualization/virtualizedTextView.ts).
- What you see. The virtualizer maps the larger logical document onto a capped native scroll extent and shifts the painted origin near the viewport. The scroll element reports the capped extent and native offset. Editor scroll methods and view snapshots report logical document positions.
- Why. Browser element-height and sticky-translation ceilings would otherwise leave the end of a large document unreachable or incorrectly painted. Discovery waits until a large document needs it to avoid forced layout on ordinary opens.
- Outlook. The mapping and probe already handle this cap. The browser's physical limit stays. Engine-specific details belong in [browser quirks](https://github.com/ShaulLavo/singapore/blob/main/docs/display/browser-quirks.md).

### Sticky scope headers

- Limit. The sticky stack uses at most **one third of the editor's visible height**, rounded down to whole rows. A caller can lower the limit with `maxLineCount`. A zero-row budget hides the stack.
- Source. `stickyScrollHeader` in [stickyScroll.ts](../packages/scope-lines/src/stickyScroll.ts).
- What you see. When scopes overflow, the stack keeps the innermost rows. With at least three slots, it also shows the outermost row and the number of hidden scopes.
- Why. The stack leaves room to read the code in short editors.

### Visible paint snapshots

- Limits. A visible-paint snapshot accepts at most **32 layers** and **8,192 rectangles in total**. Layer identifiers must contain **1 to 128 code units**, and rectangle color strings **1 to 256 code units**.
- Source. `MAX_VISIBLE_PAINT_LAYERS`, `MAX_VISIBLE_PAINT_RECTANGLES`, `copyEditorVisiblePaintLayers` and rectangle validation in [visiblePaint.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/editor/visiblePaint.ts#L3).
- What you see. A contributor that exceeds these bounds throws a `RangeError` while copying its snapshot. The snapshot cannot carry that paint payload. This is a snapshot contract, not a cap on document syntax tokens.
- Why. Copied paint contributions need bounds on rectangle counts and string payloads.
- Outlook. No change is planned.

### Emitted document snapshot syntax paint

- Capture limits. Document paint accepts at most **10,000 display rows**, **1,048,576 UTF-16 code units**, and **1,000,000 CSS pixels** of content height. These limits apply to document paint capture. Live editing and scrolling use the browser's physical scroll cap described above.
- Markdown projection and inline formatting. Format 6 document paint requires complete Markdown projection coverage across the whole source and fails closed with `incomplete-document-projection` when syntax records only cover a viewport window or are unavailable. When coverage is complete, format 6 captures supported Markdown heading typography, plain runs, and normal links, and fails closed with `plugin-row-style` for unrepresented row typography or clipping and `unsafe-or-unsupported-fragment` when live inline formatting boxes (bold, italic, strikethrough, inline code, or styled links) are rendered. Source: `captureDocumentHeadings` in [viewContributions.ts](../packages/editor/src/editor/view/viewContributions.ts), `headingContribution` in [headings.ts](../packages/markdown/src/headings.ts), and `supportedRowDecorationPaint` / `SAFE_INLINE_CLASS` in [documentPaintCapture.ts](../packages/editor/src/virtualization/paint/documentPaintCapture.ts).

- Requirement. Emitted document-snapshot HTML uses native CSS Custom Highlight ranges to preserve continuous text shaping across syntax-colour boundaries. Run `preparePaintSnapshotHighlights(document)` from `@singapore-editor/dom` in a small inline head bundle before emitting roots. It installs a JavaScript-only visibility gate that keeps snapshot layout while streamed markup waits for activation. Call `activatePaintSnapshotHighlights(root, paint)` synchronously after each root; every activation attempt reveals its root, including refusals and exceptions. The interactive ready-state transition releases remaining gates as parsing finishes, before deferred or module scripts load, including when activation is missing. A fresh document key prevents serialized readiness from bypassing the gate. Both APIs work without an Editor, parser or worker; `mountPaintSnapshot` activates automatically.
- Admission. Emit the complete root produced by `mountPaintSnapshot`. Activation validates the ordered, contiguous source slices and full source coverage before allocating ranges. Repeated, overlapping, missing, reordered, oversized or nested malformed slices are refused; traversal and range work are bounded by the decoded document's text, rows and runs.
- JavaScript off. Emitted text, links, headings, gutters and captured row layout remain readable. Syntax colours on continuous-text rows require activation; with JavaScript disabled those rows use their base text colour. Font files must still load for the captured font metrics to match.
- Source. [documentPaintHighlights.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/virtualization/documentPaintHighlights.ts) and [paint.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/paint.ts). Dispose the returned handle when removing or replacing emitted roots. Independent bundles allocate names against the document's shared highlight registry.
- Copy. Rows are absolutely positioned, so the browser's own copy joins their lines. Call `installPaintSnapshotCopy(document)` from `@singapore-editor/dom` on pages that show snapshots without an editor; editors install it themselves. With JavaScript disabled, a copied snapshot keeps its text but not its line breaks.
- Outlook. Qualification of emitted first-frame and inline-example activation is still open.

## Document size and analysis

### Whole-document string boundary

- Boundary. `MAX_HEAP_OPERATION_LENGTH` is **268,435,456 code units**, or `256 * 1024 * 1024`. `exceedsHeapOperationBudget` returns true strictly above it. The buffer records this flag from its initial length.
- Source. The constant, predicate and `isTooLargeForHeapOperation` in [documentSession.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/documentSession.ts#L643). Explicit full-text reads live in [documentTextSnapshot.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/documentTextSnapshot.ts#L152) and [reads.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/textbuffer/src/reads.ts#L117).
- What you see. This is an advisory heap-operation boundary. It does not refuse loading or editing, and it does not prevent callers from requesting a full string. Such a request can still exhaust memory or reach the JavaScript engine's string limit. Range reads and chunk iteration remain the intended paths for large documents.
- Why. One UTF-16 string at the boundary has roughly 512 MiB of character storage before copies and other allocations. Routine editing should leave the piece table in chunks.
- Outlook. Explicit extraction and the `check:full-text` gate are described in the [full-text boundary report](https://github.com/ShaulLavo/singapore/blob/main/docs/performance/e033-full-text-boundary.md). They do not establish a universal editable-file size guarantee. No change is planned for this advisory value.

### Controlled text in React and Solid

The [framework bindings](../packages/editor/src/editor/documentOptionSync.ts) keep one snapshot per local value awaiting a reply. Snapshots share immutable buffer storage. There is no fixed queue limit, so memory can grow if a controlled parent never returns values. A reply releases the oldest matching proposal and its predecessors. A new parent value outside the pending sequence, a document switch or disposal clears the queue. For autosave without replies, use `defaultText` with `onTextChange`.

### Fregat's large-file feature cutoffs

- Thresholds. The Fregat host defaults to syntax and language-server analysis through **10,485,760 code units**, and a minimap through **52,428,800 code units**. Larger documents lose the corresponding feature. Equality stays allowed. These are configurable host defaults; Singapore's plain core and analysis packages have no matching automatic document-size cutoff.
- Source. These values are host policy, not Singapore package behavior. The original Fregat integration applied them before attaching analysis plugins; standalone hosts choose their own policy.
- What you see. Text remains editable while the host skips expensive analysis or minimap work. A standalone integration chooses its own policy.
- Why. File storage and interactive analysis have different costs. A document that fits memory can still take too long to parse or analyze.
- Outlook. These knobs already let the host change the thresholds. The host keeps that policy; syntax startup stays bounded.

### Lexical highlighting

The optional [viewport lexer](../packages/lexical/src/viewport.ts) reads at most
**16,384 UTF-16 units** per paint, including up to **2,048** units of preceding
context per window. When mounted rows exceed this budget the editor gives
visible rows priority over offscreen rows and refreshes them as you scroll.
It uses **8 lines** per block with the editor palette and
**24 lines** with VS Code scopes, so more of a multiline call fits in one
block. Either mode retains up to **128
blocks** from the last paint. Each view keeps up to **256** checkpoints for the
current snapshot, each with the innermost **128** open scopes. Deeper nesting
can lose context at a block boundary. A distant jump into a multiline string, template
or comment can begin in the wrong state. Very large visible regions may have
plain gaps until the viewport moves or a worker answers.

These limits bound synchronous work during input and scrolling. The standalone
`highlightLexical` function scans the entire string the caller supplies. Both paths
use local cues for identifiers, regular expressions, JSX and type syntax. Nested
generics, macro bodies, string interpolation and incomplete declarations can differ
from the parsed result. The optional [VS Code adapter](../packages/lexical/README.md#vs-code-themes)
matches comma-separated scopes, dotted prefixes and parent scopes against a
short inferred stack. Complex selectors, exact parse ancestry, arbitrary language
injections and semantic tokens need the corresponding full provider.
[Built-in style measurements](performance/lexical-languages.md) and
[VS Code foreground measurements](performance/lexical-vscode.md) use different comparisons.
The base editor adapter uses the same bounded scan and
the base editor's asynchronous paint path.

### Recent syntax highlights

Each range-mode editor keeps up to **64** recent off-screen answers within an estimated **8 MiB** budget. [RecentSyntaxRanges](../packages/editor/src/editor/language/recentSyntaxRanges.ts) counts the full backing buffers for tokens and syntax records and estimates the cost of JavaScript objects. Active viewport data has a separate lifetime.

By default, the editor also [saves displayed colors](syntax/viewport-highlighting.md) in pages of **16,384 UTF-16 units**. These pages have no eviction budget. Memory grows with the distinct highlighted text visited in the view. An edit, a new parse, or a theme replacement clears both stores.

Each save repacks the page's live spans. The three packed arrays use **12 bytes per span** for two offsets and a style index. A token crossing a page boundary occupies a span on each side. Palettes and page metadata cost extra. For overlapping tokens whose ends are out of order, [EditorTokenStore](../packages/core/src/syntax/tokenStore.ts) can also build a lookup index of **4 bytes per span**.

During [minimap drags](syntax/viewport-highlighting.md#dragging-the-minimap), the editor can prepare one unwrapped, unfolded screen of up to **8,192 UTF-16 units** using retained range analysis. The slider checks a **32 ms** wait budget on animation frames. After **two consecutive timeouts**, the rest of that drag uses ordinary viewport highlighting. Larger screens and unsupported layouts also use ordinary highlighting, so previously unseen text can briefly appear plain.

### Tree-sitter provisional coverage

- Limit. Viewport-first analysis applies to range-mode sources larger than **65,536 code units**, with Markdown and MDX excluded. A provisional prefix starts at zero and extends **16,384 units** past demand, then to the next line end within another 4,096 units, and never past **65,536 units**. Demand that ends past 65,536 units waits for complete analysis. Demand that ends within 16,384 units of that limit gets the shorter lookahead that fits, and is previewed only if the prefix cut at the limit, or failing that 4,096 units past demand, parses without any error.
- Source. `TREE_SITTER_BOOTSTRAP_UNITS` in [source.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/tree-sitter/src/treeSitter/source.ts#L3), admission in [session.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/tree-sitter/src/session.ts#L228), and `BOOTSTRAP_LOOKAHEAD_UNITS` and range selection in [treeSitter.worker.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/tree-sitter/src/treeSitter/treeSitter.worker.ts).
- Edits. In the same documents, an edit that starts inside the 65,536-unit prefix and whose reparse needs more than one **8 ms** parse slice is answered from the same provisional prefix, until the complete analysis lands.
- What you see. Initial colors, and the colors right after such an edit, can be provisional and can change after complete analysis. The provisional tree has no injected-language analysis, folds, diagnostics or bracket structure; a provisional answer repaints tokens only, and the folds, brackets and injected spans already shown stay until the complete analysis lands. Requests outside its coverage, and previews with a recovery error anywhere from the start of the source to the end of the requested range, wait for complete context. An error past the range, such as the missing delimiter where the prefix is cut, does not. Text more than the lookahead past the range can still change how a visible token reads, for example an arrow `=>` after a very long parameter list; complete analysis then corrects the colors.
- Why. Bounded initial parsing can paint the viewport before full-document analysis finishes. Starting at zero preserves grammar entry context; partial structure cannot describe the whole document.
- Outlook. The prefix cap is a work budget, not a maximum file size.

### Tree-sitter source delivery

The [syntax worker connection](../packages/tree-sitter/src/treeSitter/sourceTransfer.ts)
limits each part of a full source reset to 2,097,152 UTF-16 units. Waiting
for acknowledgement between parts lets the input thread process other work.
An incomplete reset remains private to the [worker reader](../packages/core/src/document/analysis/workerReader.ts).
The part size limits individual transfers. Files can span any number of parts.

### Tree-sitter operation budgets

- Limit. Parsing and range queries each use a **20,000 ms** elapsed-work budget. Cancellation checks enforce it cooperatively, so it is not an exact wall-clock deadline for every native call.
- Source. `PARSE_BUDGET_MS`, `QUERY_BUDGET_MS`, `isCancelled` and cancellation replies in [treeSitter.worker.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/tree-sitter/src/treeSitter/treeSitter.worker.ts#L196).
- What you see. Work that exceeds the budget returns a cancellation outcome. Complete analysis may remain unavailable. The session preserves its last usable tree and colors; provisional colors can remain while complete analysis is cancelled.
- Why. Expensive grammar work must give up, and stale analysis must not block newer work indefinitely.
- Outlook. No change is planned for the 20-second budget.

### Tree-sitter slice highlighting

- Limit. A request can submit at most **16,384 UTF-16 units**, including caller-supplied context. The highlight query source has the same limit. Source ID, revision, and location each use at most **1,024 units**. Before querying, the worker multiplies the syntax node count by the larger of the pattern count and capture reference count. It uses plain text if that estimate exceeds **131,072**. The worker also checks a **40 ms** parse budget, a **25 ms** query and token conversion budget, **128** native query progress callbacks, and **1,024** pending matches.
- Query allocation. The Tree-sitter binding materializes native matches before returning captures. It can allocate more than **8,192** captures temporarily. The input and query work limits apply before materialization. The **8,192** capture and token limit applies before editor-token conversion or transfer.
- Predicate work. Slice queries accept capture-to-literal comparisons, literal membership, and regular expressions with a bounded pattern and linear forms. Each predicate text read can request up to **1,024 units** and all reads for a slice can request up to **32,768 units**. The reader also checks cancellation and the query deadline during predicate evaluation. The binding may reuse a read and may finish materializing results between checks. The slice skips patterns that use unsupported predicates. It returns plain text if all patterns are skipped or the query uses non-ASCII syntax outside quoted strings and comments.
- Retention. Each highlighter owns one active and one queued request, with the queue holding only the latest slice. Text stays with the viewport while the grammar loads. Disposing the viewport then releases that text even if the shared load is still pending. The highlighter keeps at most **32** completed slices, **262,144** cached text units, and **24,576** cached tokens. The three packed token arrays use **12 bytes per token**. These counts exclude JavaScript object and style storage. The worker releases each slice parser and tree, and releases its query after the last view using that query closes. The worker can load and reuse at most **16** slice grammars during its lifetime because the binding has no grammar unload API. Slice analysis performs no speculative work.
- Source. `createTreeSitterSliceHighlighter` in [sliceHighlighting.ts](../packages/tree-sitter/src/sliceHighlighting.ts) and the worker limits in [sliceLimits.ts](../packages/tree-sitter/src/treeSitter/sliceLimits.ts).
- What you see. Over-budget or unsupported slices stay plain. A window with unknown preceding syntax can show provisional colors.

### Nested language injections

- Limit. Injection depth is **8**, with the host root at depth zero. Once a parent reaches depth 8, the worker stops adding its child injections.
- Source. `MAX_INJECTION_DEPTH` and `appendInjectionLayers` in [treeSitter.worker.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/tree-sitter/src/treeSitter/treeSitter.worker.ts#L195).
- What you see. Deeper embedded languages lose their injected-language analysis. The response records `injection-failed` with the message "Injection nesting exceeds the supported depth." Other parsed layers remain available.
- Why. Recursively embedded grammars need a finite bound. Non-progressing injections also have a separate guard.
- Outlook. The depth cap is not planned to lift.

### Structural merge query state

- Limit. Merge-unit queries pass Tree-sitter **`matchLimit: 128`** and **`maxStartDepth: 0`**. The match limit bounds in-progress query states, not the number of returned syntax tokens or search matches.
- Source. `QUERY_OPTIONS`, `unitAt` and `parentEligibility` in [mergeUnits.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/tree-sitter/src/treeSitter/mergeUnits.ts#L5).
- What you see. A pathological merge query can omit matches after exhausting the native query-state budget. A structural merge unit may then be unavailable or chosen from the remaining matches. This code adds no dedicated overflow notice.
- Why. Structural queries run at candidate nodes; bounded state prevents patterns from consuming unbounded native query memory. Starting at depth zero keeps each candidate query local.
- Outlook. No change is planned. This value belongs specifically to structural merge queries.

### Long-line VS Code theme tokenization (Tree-sitter and optional Shiki)

- Limit. The default maximum line length is **20,000 code units**, configurable through `maxTokenizationLineLength` on `TreeSitterWorkerOwner`, `TreeSitterThemeOptions`, `HighlightingService`, or `ShikiWorkerOwner`. Lines strictly longer than the limit skip grammar tokenization.
- Source. `DEFAULT_TREE_SITTER_MAX_TOKENIZATION_LINE_LENGTH` in [workerClient.ts](../packages/tree-sitter/src/treeSitter/workerClient.ts) and viewport-local `collectMaskedLinesInRange` in [scopeCompat.ts](../packages/tree-sitter/src/treeSitter/scopeCompat.ts) for the default Tree-sitter path; `DEFAULT_SHIKI_MAX_TOKENIZATION_LINE_LENGTH` in [workerClient.ts](../packages/shiki/src/workerClient.ts) and `createScopedLineTokenizer` in [scopedTokens.ts](../packages/shiki/src/scopedTokens.ts) for the optional `@singapore-editor/shiki` package.
- What you see. On the Tree-sitter path, masking is applied viewport-locally on top of the real Tree-sitter parse so oversized lines emit plain default-foreground tokens without reparsing or scanning the full document; grammatical state (such as an unclosed multiline comment opened on an oversized line) follows Tree-sitter's true parse. In `full` mode (snippets, diffs, small files), `untokenizedLines` reports the exact count of oversized lines in the document; in `range` mode, it reports the count in the session's latest settled visible range query and resets to `0` on disposal. Snippet highlighting normalizes leading BOM and line separators through `createSnippetDocument(text, 'as-document')` and remaps offsets back to the exact submitted UTF-16 positions. On the optional Shiki path, the oversized line becomes one plain token with `untokenized: true`, and the previous grammar state passes through unchanged.
- Why. Grammar tokenization has no time bound on single minified or generated lines. The length cap prevents pathological line latency without requiring full-file scans or reparses when the cap changes.
- Outlook. The option already permits changing the limit. No change is planned for the default.

## Search and language tools

### Find highlight, count, and multi-cursor limits

- Limits. The find widget counts, retains and paints at most **19,999 matches** (`FIND_MATCHES_LIMIT`), and `selectAllMatches` creates at most **10,000 cursors** (`FIND_SELECT_ALL_LIMIT`). `findMatches` uses `FIND_MATCHES_LIMIT` by default when called directly, and accepts a caller-supplied limit. Replace all keeps a separate **1,073,741,824-match** limit (`FIND_REPLACE_ALL_LIMIT`).
- Literal scanning. Documents or active scopes up to **262,144 code units** (`FIND_SYNC_THRESHOLD`) scan synchronously. Larger line-local queries scan up to **131,072 code units** (`FIND_VIEWPORT_SYNC_MAX_UNITS`) around the visible viewport first so matches paint immediately. The rest scans in cooperative `MessageChannel` slices with cancellation on query changes or edits.
- Regular expressions. Each search or command has **2 seconds** for worker startup, snapshot transfer, and matching. The editor terminates the worker on timeout, so it can interrupt a single expensive match. The widget reports `Search timed out` for a search that exceeded the deadline. A timed-out Replace All applies no edits. Regex navigation and replacement commands return `true` when queued and finish asynchronously.
- Source. `FIND_MATCHES_LIMIT`, `FIND_SELECT_ALL_LIMIT`, `FIND_REPLACE_ALL_LIMIT`, `FIND_SYNC_THRESHOLD`, `FIND_VIEWPORT_SYNC_MAX_UNITS`, `partitionViewportRanges` and `createFindRangeScanner` in [search.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/find/src/search.ts#L11), and `research` and `selectAllMatches` in [findController.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/find/src/findController.ts#L580).
- What you see. Once a search finds more than **19,999** matches, scanning stops without rescanning from offset zero and the widget shows `19999+` (with `?` for positions past the contiguous scanned prefix). Find Next, Find Previous and Replace All still cover the entire document. `selectAllMatches` selects at most the first **10,000** matches and announces truncation.
- Why. Bounded counting and viewport-first chunked scanning keep Find responsive on multi-megabyte documents, and capping `selectAllMatches` prevents a single-frame freeze from spawning hundreds of thousands of cursors.
- Outlook. No change is planned for the retained highlight, bounded count, or multi-cursor caps.

### Selection used to seed find

- Limit. A selection of **524,288 code units or more** is not copied into the find input automatically.
- Source. `SEARCH_STRING_MAX_LENGTH` and `selectionSearchString` in [findController.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/find/src/findController.ts#L86).
- What you see. Opening find with that selection does not seed the query from its text. This is a selection-seeding limit, not a maximum length for a manually entered query.
- Why. Opening the widget should avoid copying an enormous selection into an input field.
- Outlook. No change is planned.

### Choosing a TypeScript worker

TypeScript 7 defaults to ts-rust. Its completions omit auto-imports. The optional tsrs engine
requires WebAssembly JavaScript Promise Integration (JSPI) and reports a startup error when
either JSPI operation is unavailable. The connection keeps its version and engine for its lifetime.
Version 7 uses its own
diagnostic scheduling and bundled declarations. Supply compiler options in project files.
References and Rename can miss callers in sibling projects and linked packages. A shared source
that resolves imports differently across two configs can lead to unrelated edits. Some spelling
fixes and Extract refactorings are missing. Use TypeScript 6 for those cases.
See the [worker guide](architecture/worker-topology.md#typescript-lsp-worker).

### TypeScript result lists

- Limits. The TypeScript 6 worker returns at most **100 completion items** after filtering, and asks TypeScript for at most **256 workspace symbols**. Its typed-word completion filter scans at most **128 code units** backwards.
- Source. `MAX_COMPLETION_ITEMS`, `MAX_TYPED_WORD` and `completion` in [completion.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/typescript-lsp/src/worker/completion.ts#L10), and `MAX_WORKSPACE_SYMBOLS` in [symbols.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/typescript-lsp/src/worker/symbols.ts#L8).
- What you see. A capped completion list has `isIncomplete: true`, allowing the client to request another filtered list as you type. Workspace symbol search returns a bounded set. For a longer identifier, completion filtering uses its trailing bounded fragment.
- Why. Filtering before capping keeps relevant completions available while bounding list transport and display work.
- Outlook. No change is planned. External language servers choose their own result limits.

### Spellcheck exclusions

- Limits. Spellcheck skips lines and supplied text regions strictly longer than **16,384 code units**. Tokenization also skips non-whitespace chunks strictly longer than **256 code units**.
- Worker deadlines. Each check or suggestion attempt has **5 seconds** by default. `SpellcheckService` can override `requestDeadlineMs` when constructed. See [worker recovery](architecture/worker-topology.md#spellcheck-worker).
- Source. `MAX_SPELLCHECK_LINE_LENGTH` and `MAX_STRUCTURED_LENGTH` in [tokenizer.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/spellcheck/src/tokenizer.ts#L26), with line and region checks in [controller.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/spellcheck/src/controller.ts#L191).
- What you see. Skipped text has no spelling diagnostics from this package. Other regions remain checked.
- Why. Generated and minified text should not force large text reads and repeated token scans on each keystroke.
- Outlook. No change is planned.

## Clipboard, paging and collaboration

### Rich-text clipboard output

- Limits. Styled copy accepts at most **65,536 source code units**, including separators, and at most **1,048,576 UTF-8 bytes** of generated HTML. Exceeding either bound returns no rich-text payload.
- Source. `MAX_RICH_TEXT_SOURCE_LENGTH`, `MAX_RICH_TEXT_OUTPUT_BYTES`, `richTextForCopy` and `BoundedMarkup` in [richText.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/editor/richText.ts#L10).
- What you see. Copy still provides plain text. The oversized selection loses clipboard colors and formatting.
- Why. HTML can be several times larger than the source, and clipboard preparation runs synchronously during the copy gesture.
- Outlook. No change is planned.

### Experimental paged viewer

- Defaults. `PAGED_PROOF_OPTIONS` allows two views, two in-flight source reads and two in-flight index lookups, 64 KiB pages, an 8 MiB cache, and 4,096 discovered checkpoints. One request reserves up to 1 MiB of input and 32 source calls. A window contains at most 128 fragments and 524,288 UTF-16 units, including line breaks. The same text limit applies to a copy.
- Source. [Paging options](../packages/paged/src/types.ts) and [contract](../packages/paged/docs/contract.md).
- What you see. A window stops at a limit and returns a continuation. A giant line can continue in another window. A copy can return a limit outcome. Distant exact line and UTF-16 positions need an index or previously discovered mapping.
- Why. Read and output limits keep work bounded even when a source has no known size or contains a long line.

### Collaboration message framing

- Limits. One framed message carries at most **8,388,608 bytes**. Frames are at most **16,384 bytes**, including a **68-byte header**, and a transfer can contain at most **65,536 frames**. The negotiated SCTP limit can reduce frame size; values at or below the header size cannot carry a payload.
- Source. `MESSAGE_LIMIT`, `CHUNK_LIMIT`, `HEADER`, `frameMessage` and `FrameReceiver` in [framing.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/collaboration/src/framing.ts#L1).
- What you see. Oversized messages and invalid transfer bounds throw. A large document therefore needs a protocol that uses several bounded messages; the limit applies per message.
- Why. Ordered, digest-checked transfers keep incomplete-transfer memory bounded and respect data-channel message sizes.
- Outlook. No change is planned for this per-message cap.

### Collaboration session membership

- Limit. A collaboration session admits at most **8 peers**, including the local peer.
- Source. The constructor adds the local member, and `connect` refuses a new member when `members.size >= 8`, in [session.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/collaboration/src/session.ts#L170).
- What you see. Connecting a ninth member throws a `RangeError` with the message "A session supports up to eight peers." Reconnecting an existing member does not take another slot.
- Why. The transport uses a small peer mesh. Room size needs a bound on connections and protocol work.
- Outlook. Rooms over eight peers are out of scope. No change is planned.

### Collaboration presence

- Limits. Presence tracks at most **256 peer clock entries**, accepts at most **32 selections per presence state**, and requires peer and document identifiers of at most **256 code units**.
- Source. `MAX_PEERS`, `MAX_SELECTIONS`, `MAX_ID`, clock admission and presence validation in [presence.ts](https://github.com/ShaulLavo/singapore/blob/main/packages/collaboration/src/presence.ts#L40).
- What you see. New peer clock entries beyond the cap and invalid remote selection states are ignored. Invalid local presence input and constructor identifiers throw. This bounds presence display and validation; it is not a statement of supported concurrent document editors.
- Why. Incoming presence is remote input. Its maps, selection arrays and identifiers need memory bounds.
- Outlook. No change is planned for these bounds.

## Scope of this inventory

This page deliberately leaves out cache-entry counts that only cause recomputation, animation budgets and UI dimensions. Initial worker source synchronization uses chunks; chunk size alone does not establish a document ceiling. The paged viewer and collaboration framing above have explicit rejection or truncation branches, so their limits are listed.

A successful large-file open is also not a hard limit or a promise of interactive typing. Use the [large-file guide](https://singapore.shaulavo.dev/docs/guides/large-files/) and the [retained browser comparison](https://github.com/ShaulLavo/singapore/blob/main/docs/performance/browser-compare-2026-10-08.md) to choose measurements for your integration. Add new confirmed limits here with the exact source and the behavior beyond the boundary.
