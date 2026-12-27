# Tree-sitter Syntax System

## Decision

Tree-sitter is the default syntax and VS Code theme highlighting engine, delivered through `@singapore-editor/tree-sitter` and `@singapore-editor/highlighting`. VS Code themes resolve directly against Tree-sitter parses through `@shaulavo/tree-sitter-scope-compat` inside the same worker, with Wave 1 native C scope packs and a universal capture fallback. Core editing remains plain when no syntax provider is registered. Shiki lives in the separate optional `@singapore-editor/shiki` package at zero cost to callers that do not import it.

A plain editor keeps document analysis, host tokens, and initial-paint publication
available without loading the full syntax controller. Tree-sitter loads the controller
when a plugin registers a provider with the DOM editor. A prepared document can
supply a ready controller factory before attachment. The portable worker operation
helpers create operation descriptors for providers and workers. The packed bundle
check verifies which code ships with the plain browser editor.

Tree-sitter provides a single structural model for:

- syntax highlighting through highlight queries
- folds
- structural selection expand/shrink
- bracket and tag matching
- indentation
- language injections
- outline-style symbol extraction
- future semantic decorations and code-intelligence hooks

## Runtime requirements

Tree-sitter and the same-memory Markdown extension require `WebAssembly.Memory.prototype.toResizableBuffer()`. The supported floors are Chromium 144, Firefox 145, Safari 26.2, Node 26.0.0, and Bun 1.2.22. Repository development uses the pinned Bun version and Node 26 on `PATH`; Vitest and grammar generation run in Node.

## Language selection

Supply a language id or alias and, when the dialect depends on the file, a
filename. A plain editor can use `editor.setText(source, { languageId: 'ts', filename: 'View.tsx' })`.
`openDocument`, `attachSession`, and `highlighting.highlight` also accept `filename`.
When a document omits it, the resolver can still infer a dialect from a path-shaped document id.

JSX uses the JavaScript parser and the JSX scope pack. TSX, F# signatures (`.fsi`),
and OCaml interfaces (`.mli`) use their own parsers when registered. Explicit
dialect aliases such as `typescriptreact` and highlighter language overrides take
precedence over filename inference.

## Core Invariant

The piece table remains the canonical document model. A Tree-sitter parse is a derived projection over one `PieceTableSnapshot`.

Selections are stored as anchors, not Tree-sitter nodes. Tree-sitter can create, expand, shrink, and classify selections, but the resulting ranges must cross the API boundary as anchor-backed ranges.

This preserves correctness when:

- parsing is stale
- syntax is temporarily invalid
- no grammar exists for the file
- edits arrive faster than worker parsing
- undo/redo switches snapshots
- multi-cursor selections cross syntax boundaries

## Worker Ownership

Tree-sitter is owned by the optional runtime package and runs behind a syntax backend. The default backend is a local browser worker. Parser creation, grammar loading, parsing, incremental reparsing, query execution, injected-language parsing, and syntax-tree traversal all run off the main thread.

The main thread may render syntax results, but it must not synchronously parse or query during typing. It should only consume compact, snapshot-tagged worker outputs:

- highlight decorations
- fold ranges
- structural-selection ranges
- indentation hints
- bracket/tag match ranges
- outline or symbol summaries

Each parse result is tied to a document snapshot/version. Consumers must be able to reject syntax results whose base snapshot is older than the visible document state.

### Long requests

A page without shared memory can send a cancellation message. The worker can read that message only when it returns to the message loop. Long queries yield between slices.

- A range query against a parsed document runs in slices of about 8,192 units. The worker [checks a 2 ms budget](../../packages/tree-sitter/src/treeSitter/workerDocumentAnalysis.ts) between slices and yields when the budget expires. Several unfinished requests can resume in turn. The answer is the same as one query over the whole range. A node that crosses a slice boundary is reported by the slice that contains its start. Brackets and errors come from one walk over the whole range that pauses and resumes. A query whose document was closed or edited meanwhile stops at its next slice. If its snapshot was replaced by another parse of the same text, it starts over on the replacement.
- A slice never ends inside a token. A boundary that falls in one moves to the token's end, so a token longer than many slices (a minified line's string, a huge identifier) is matched, and its predicates are read, once and not once per slice.
- Folds are listed in one order however the range was sliced: by lines, then by offsets, then by node type and language.
- A close is announced to the worker at once, ahead of the session's unfinished requests, and the close itself follows when they have settled. Without shared memory the announcement is the only way a running query learns its document is gone.
- A closed document is forgotten at once, and its trees are freed after the first 20 ms in which no request arrived, a few milliseconds at a time. The document opened in its place is queued right behind the close, and its first colors need a handful of short requests: they run before the release, and what follows them runs between its steps. The wait counts request arrivals, with a bound of 100 rounds.

The session numbers its range requests. Each caller is answered with the range it asked for, and `getResult()` keeps the answer to the request made last, whichever reply arrives last.

## Incremental Parse Pipeline

On a viewport-first open, a fresh worker source can start with the first
65,536 UTF-16 units. The existing bootstrap parse still starts at offset zero
and uses the same lookahead, recovery and coverage checks. In particular, a
prefix cut is not evidence that a construct ends there. A distant query or
complete analysis requests the entire revision. See [source delivery](../architecture/worker-topology.md#opening-a-large-source)
for pin lifetime and the handoff to the complete document.

1. Worker receives an edit batch against snapshot `S`.
2. Piece table produces snapshot `S+1`.
3. The syntax system translates the edit batch into Tree-sitter input edits.
4. Tree-sitter incrementally reparses against `S+1`.
5. Queries run for invalidated or visible ranges first.
6. Query results are emitted as syntax decorations or structural ranges tagged with their base snapshot.

The editor dispatches syntax refreshes immediately (0 ms deferred single-flight) after each edit, coalescing edits that arrive while a parse is already in flight into one trailing request that runs as soon as the active flight settles. Applying an edit's syntax reply waits until after the keystroke's frame has painted so Chromium's CSS Highlight repaint does not extend keystroke-to-frame latency. Refreshing after an edit does not ask again for a warmed or prefetched range beyond the shown rows.

An edit looks for injections only in the root's changed ranges and the edit itself, closed over the
top-level root children they touch in both the old and new trees (including trailing EOF edits),
when the language's injection query keeps every match inside one top-level node
(`injectionsStayInRootChildren`, which also holds when the language has no injection query): every
compiled pattern must be rooted, which rules out sibling groups and quantified alternations, and
its root may be neither the document's root type nor a wildcard. Any other query can pair a changed
statement with a distant one and is scanned over the whole document.
Injection layers outside those ranges keep their edited trees, reading the new text, when every
edit ends on a row above them, and are reparsed when an edit moved the column they start at;
descendants of reparsed or dropped parents are disqualified and rediscovered cleanly.
When all root queries stay within root children (`queriesStayInRootChildren`), no full-document
fallback ran, and the degraded state did not change, the parse ack carries a narrow `invalidation`
range list (covering affected root children and any reparsed, dropped, failed, or newly discovered
injection layers) so the editor can project and reuse unaffected cached range answers without
re-querying the worker.

An edit answers with its complete reparse, with one exception that reuses the open. Answering the
visible range from a parse of a window around the edit was tried and dropped: no window that
starts mid-file is safe for an LR grammar, since a block comment can run past any lookahead and a
call's `(` can follow its name by any number of lines.

The exception is a document that opened viewport first. There an edit that starts inside the
bootstrap prefix gets one parse slice (8 ms) for its incremental reparse. An edit that needs more,
such as a backtick or `/*` that changes how the rest of the file reads, is staged the way an open
is: the edit answers partial, visible ranges inside the prefix are colored from a prefix parse
that starts at offset zero, and the complete analysis resumes the paused incremental reparse and
carries the old snapshot's injection layers. A preview answers a range only when nothing from
offset zero to the end of the range has a recovery error, so a range below the opener of a block
comment or string that runs past the cut waits for the complete tree. A partial answer repaints
tokens only: the folds, brackets and injected spans on screen stay until the complete answer
replaces them, and a revision that keeps the text does not cancel that complete analysis. An edit
made before the complete analysis lands is analysed like an open, from a fresh prefix and a parse
from scratch.

### Range requests while scrolling

Each viewport change asks for the visible rows' uncached text and for a look-ahead window around them. The window extends 64,000 characters in the scroll direction and 32,000 behind (up to 192,000 ahead on a fast scroll). A view releases its previous look-ahead when it replaces the window or starts a visible query outside it. An overlapping look-ahead can still supply colors while that query runs. The next look-ahead waits for the visible answer.

Document analysis applies the same cancellation rules to visible rows, look-aheads and background tiles. If all callers leave before dispatch, the query never reaches the worker. An in-flight query stays joinable for up to 150 ms. Starting a different range cancels it sooner if no caller remains. A cancelled query waiting for the complete analysis does not restart when that analysis lands.

When the last caller's signal aborts a posted range, the client sets its shared cancellation flag if available. Otherwise it sends `supersedeDocument` with the original request ID and runtime session. The worker stops that query at its next cancellation check. Other queries on the same snapshot can finish. The [scrolling design](viewport-highlighting.md) explains the measurements and the limits of cooperative cancellation.

Open implementation details:

- exact Tree-sitter input adapter for piece-table reads
- websocket backend protocol beyond the local worker backend
- parser package loading policy for third-party language plugins
- query asset format beyond raw highlight/fold/injection query strings
- cancellation or superseding behavior for stale parses

The current parsed snapshot retention, source chunk accounting, and worker restart policy are
recorded in [Worker Topology](../architecture/worker-topology.md#tree-sitter-syntax-worker).

## Highlighting

Tree-sitter highlight queries are the long-term source of syntax highlighting.

Highlight output should be represented as dense decorations with offsets or line-scoped ranges. It must not allocate an anchor per token. The renderer may continue using the CSS Highlight API, but the source of ranges should be Tree-sitter query output.

### Lexical first paint

The optional [lexical plugin](../../packages/lexical/README.md) can show colors in
the first text frame. A plain editor can use it
without starting the analysis controller or a worker. The plugin also works with
`setText(text)` and no document id. Explicitly supplied host tokens take priority.
`editor.setTokens([])` supplies a plain result. `editor.releaseHostTokens()` releases
that result and lets the installed plugins recolor the existing text without
replacing the buffer or resetting the selection and scroll position.

For excerpts or diff rows, pass `viewportHighlight: { languageId, filename }`
to `setText`, `configureDocument` or `attachSession`. The synchronous highlighter
receives the source language and filename. Leave the document's own `languageId`
null to keep the parser from treating interleaved rows as a whole source file.

With a syntax or highlighter provider, the [viewport hook](../../packages/editor/src/editor/language/viewportSyntax.ts)
asks for the gaps left after restoring cached colors. It uses the mounted text
chunks, including horizontal windows on long lines. The controller composes those
colors for display only. Both painters use the same store. After an edit, projected
colors outside the edited rows can stay on screen while the worker catches up.

A viewport highlighter can declare `maxInputLength` in UTF-16 units. When the
mounted chunks exceed it, the editor requests just the visible rows. The
highlighter still bounds its own reads if the screen itself exceeds that limit.
`EditorViewSnapshot.viewportHighlightMode` distinguishes standalone colors
from a preview and is absent when the paint contains no viewport contribution.

The preview never answers a worker request, settles readiness, publishes structural
facts or enters the copy or range caches. A range answer replaces its entire
interval, including plain text. A full answer replaces the whole preview. The worker
keeps its usual error and degraded statuses.

For an imported theme, pass the original `VscodeTheme` to both the parser and
[`createVscodeLexicalTheme`](../../packages/lexical/README.md#vs-code-themes).
The optional adapter resolves a palette of short scope stacks per language.
It sees each token before packing can merge adjacent runs. This preserves
distinctions such as a quote inside a string and an operator next to a bracket.
The worker can still refine colors when context or embedded languages matter.

The [catalog](../../packages/lexical/src/catalog.ts) maps the editor's language
and filename to a synchronous scanner. Each scanner emits UTF-16 runs using the
built-in palette by default. Apps can [select a subset](../../packages/lexical/README.md#select-languages)
without pulling in the complete catalog. The [viewport cache](../../packages/lexical/src/viewport.ts) compares each
block's scanner, text and incoming lexical state. An edit that changes a multiline comment
or a template can invalidate subsequent blocks even when their text is unchanged.
An overlapping scroll can resume at a saved block boundary on the same snapshot.
See [known limits](../limitations.md#lexical-highlighting) for distant jumps.

After a workspace build, run `bun run --cwd packages/lexical bench:compare` to
compare the first 4,096 UTF-16 units of each sample with colors from a full
Tree-sitter parse. It counts non-whitespace units styled by either engine and
compares the resolved styles. The timings cover warmed lexical scans only.
Use `--vscode themes.json` to compare [visible foregrounds](../performance/lexical-vscode.md)
under one or more VS Code definitions. See [agreement and cost by language](../performance/lexical-languages.md) and
the [initial comparison with other scanners](../performance/lexical-highlighting.md).

### Range answers

A range-mode editor asks for the text it shows and keeps the answers in `EditorSyntaxController`,
which separates document parse state from viewport coverage. Visible viewport state is composed
across the cached strips that cover the viewport (subtracting superseded intervals so stale
tokens, brackets, folds, or injections never leak, and re-querying authoritative records when a
consumer such as Markdown requires them). Terminal failures (`range-unavailable`, budget
cancellation, terminal partial answers, or rejections) record the unavailable strip so the editor
settles cleanly instead of staying stuck in `loading`. Off-screen look-ahead (`prefetch` / `warm`)
answers are bounded to one unpromoted prefetch entry and never overwrite visible token ownership
or copy tokens until a viewport intersects them.

### Color history

By default, a range-mode editor [saves colors for mounted text](viewport-highlighting.md)
as it displays them, including the first rows,
partial answers and the displayed part of a look-ahead. Replacing a look-ahead can
discard its unseen text. A newer answer updates the saved colors, including any spans
it leaves plain.

On a return scroll the view restores [recent complete answers](../limitations.md#recent-syntax-highlights)
first, then fills gaps from the saved colors. These colors can paint and be copied
immediately. They leave the visible query pending until the worker supplies folds,
brackets and records. Edits, new parses and theme replacements clear both stores.
The editor deletes a page when its last token disappears. A missing page therefore
cannot distinguish an entirely plain answer from text the worker has never queried.

### Range answers after edits

When an edit arrives, brackets and injections clear synchronously so stale structural anchors are
not shown while reparsing. If the new parse ack provides narrow `invalidation` ranges, surviving
cached strips outside those ranges are projected in base-snapshot coordinates and promoted directly
into the new parse generation, skipping a redundant worker range query when the viewport stays
covered. Any remaining carried answers stand in visually until replaced by the new parse.

A document with no colors yet is asked for the rows on screen first, and for the visible range (those rows plus the text kept ready around them) right after. The first answer only puts tokens on screen. It does not settle the document's highlight: the status stays `loading`, no initial-paint event is sent, and folds, brackets and injected spans are left alone until the answer that covers the visible range arrives, as before. A request that a newer one supersedes while its rows are on their way does not go on to ask for the range around them. The extra request is skipped when the rows on screen are within 4,096 characters of the visible range.

Edits dispatch syntax refreshes via 0 ms single-flight coalescing both before and after the first highlight lands: same-turn edits coalesce before posting to the worker, and edits arriving while a flight is active overwrite a single trailing slot instead of queueing one request per keystroke. Text-derived feature and decoration contributions remain debounced separately during rapid typing.

The editor clips each answer's colors to the parts of the range it owns. When an edit or a
newer analysis clears the cache, the view keeps those colors until their range leaves the frame
or the replacement arrives. If a host supplied tokens, the editor overlays the surviving ranges
on the host's original tokens, adjusted for edits. A host token that spans many viewports returns
in one piece when the view moves on. Whole-document answers survive scrolling.

### Read-only slices

`createTreeSitterSliceHighlighter` uses the same worker, root grammar, highlight query, and token styles. It accepts a plain string and returns UTF-16 spans relative to that string. A caller can include adjacent text it already holds and choose which spans to paint. Pass the input verbatim, including CRLF and any real line breaks at fragment boundaries. The slice highlighter has no source reader or document session.

Set `startsAtSourceStart` and `endsAtSourceEnd` from the actual source boundaries. Analysis starts with the root grammar's initial state. An answer that starts at the source origin has `known-start` quality. Any other answer is `provisional` and can color tokens inside a continued comment, template, or TSX construct differently from a resident editor. The reported end flag distinguishes a partial suffix from source EOF. Grammar recovery near either cut can still affect the colors. The slice uses root-language captures, including those around embedded constructs. It does not parse injected languages.

Configure one highlighter per viewport and language or query generation. Each highlighter retains successful results for one source revision, keyed by location, both boundary flags, and the exact submitted text. `lookup` returns a retained result synchronously. `highlight` chooses the current slice and supersedes older unfinished requests. Passing a new source or revision clears the cache. Token styles refer to the editor palette through CSS variables, so a theme can change the displayed color without a new parse.

`prewarm` loads the grammar and query without any text. The slice path uses the patterns that fit its [predicate limits](../limitations.md#tree-sitter-slice-highlighting). It skips a pattern if any of its predicates fall outside those limits. The shipped JavaScript, TypeScript, TSX, Python, Rust, Java, PHP, Svelte and SQL queries have usable slice patterns. Some captures may be absent, such as SQL's distinction between numeric and string literals. If no usable patterns remain, a grammar is missing or analysis exceeds a limit, callers can keep displaying the original text. A slice answer describes only its submitted span. It never schedules a complete parse.

The [paged TypeScript example](../../examples/stress/paged-code.html) colors the loaded fragments and the overscan rows they already include. It submits their exact text, caps the analysis input at 8,192 UTF-16 units, and paints clipped token ranges on the visible fragments. Go to byte works before the source size is known. A cold jump can display plain text while new colors are pending. A failed jump leaves the mounted text eligible for its original colors.

Run the Chromium proof from the repository root after building the example dependencies. It reports request-to-color timing, worker phases, source bytes requested, cache hits, and retained token buffers.

```sh
bun run stress:build
bun run --cwd examples/stress bench:paged --modes highlighted --output paged-syntax.json
```

## Structural Selection

Structural selection is syntax-driven and anchor-backed.

Examples:

- select smallest named node at cursor
- expand to containing expression/block/function/class
- shrink through the previous expansion stack
- select sibling node or list item
- select Tree-sitter leaf/token range

The selection model stores `SelectionSet<Anchor>`. Tree-sitter nodes are transient helpers for
computing the next selection range.

Structural-selection commands normalize the set before sending ranges to the backend, then derive
both request order and source metadata from that same normalized sequence. Returned ranges retain
the source selection's id, direction, and affinity. The result is normalized honestly rather than
being marked normalized by construction; when backend ranges converge, expansion stacks are rebound
to the surviving selection ids and their tops are aligned with the normalized ranges. A result-count
mismatch is stale rather than a partially paired response.

## Folds

Fold ranges should be derived from Tree-sitter queries where a grammar is available. Manual folds and fallback indentation folds can coexist, but syntax folds are the primary path.

Fold ranges should cross into the display transform layer as anchor-backed ranges so FoldMap remains snapshot-aware.

## Injections

Language injections are part of the syntax system, not a separate tokenizer path.

Injected parse trees must retain parent snapshot identity and produce highlights/decorations in buffer coordinates so rendering and selection stay unified.

## Acceptance Criteria

| Deliverable               | Acceptance Criteria                                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------------------------- |
| Worker-owned runtime      | Parser creation, parsing, query execution, tree traversal, and injections all run off the main thread |
| Language registry         | Loads parser + queries from registered language plugins by explicit language id inside workers        |
| Piece-table input adapter | Tree-sitter can read document text without flattening whole files on every parse                      |
| Incremental edit bridge   | Batched edits update the previous parse tree correctly                                                |
| Parse snapshots           | Parse results are tagged with document snapshot/version and stale results are rejected                |
| Highlight queries         | Tree-sitter query captures produce editor decorations compatible with CSS Highlight rendering         |
| Structural selection      | Expand/shrink/select-token produce anchor-backed selections                                           |
| Fold queries              | Syntax folds feed FoldMap as anchor-backed ranges                                                     |
| Injection support         | Embedded languages produce correct ranges in parent buffer coordinates                                |
| Benchmarks                | 10K, 50K, 100K-line parse/update/query timings and memory                                             |
| Fallback behavior         | Unknown language or failed parse leaves plain editing, selections, and rendering functional           |
