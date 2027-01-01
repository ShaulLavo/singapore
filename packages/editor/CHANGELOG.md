# @singapore-editor/core

## 0.2.27

### Patch Changes

- bc6b78f: Keep collaborators, workers and synced text correct when a change deletes or replaces an emoji next to a similar one.
- Updated dependencies [bc6b78f]
  - @singapore-editor/textbuffer@0.2.14
  - @singapore-editor/core@0.2.23

## 0.2.26

### Patch Changes

- fb70a53: Keep carets, selections and tracked ranges on their own text when text next to them is deleted, so typing and Replace All in a selection no longer reach text that was typed later.

  `EditorTrackedRanges` has a `dispose()` method for the owner that replaces a set of ranges.

- Updated dependencies [fb70a53]
  - @singapore-editor/core@0.2.22
  - @singapore-editor/textbuffer@0.2.13

## 0.2.25

### Patch Changes

- a8e2e6c: Keep the selected letters when moving a line to the end of a document without a trailing newline.
- Updated dependencies [8ec0114]
- Updated dependencies [6c05810]
  - @singapore-editor/textbuffer@0.2.12
  - @singapore-editor/core@0.2.21

## 0.2.24

### Patch Changes

- 21a1b14: Only the editor with keyboard focus shows a caret. Switching panes hides the old caret and starts the new one in its visible phase, even if the cursor position did not change.
- f62fe04: Keep keyboard focus on inline links when the editor width changes without changing their rendered fragment.

## 0.2.23

### Patch Changes

- 242c71f: WebKit no longer closes the page when a type error lands on a word that also has a semantic color, or when several highlighted backgrounds overlap on one line. Overlapping highlights now stack in the same order in every browser.

## 0.2.22

### Patch Changes

- 77f9f2d: Start highlighting newly visible rows immediately when scrolling past a prepared screen, even if the timer for nearby rows is overdue.
- cbea92c: **Breaking change.** Import `Editor` and `EditorPlugin` from the root DOM or Singapore package. The experimental `/base` exports have been removed. Both roots use the same constructor, plugin type and settings. Pass a borrowed session to `editor.attachSession(session)`.

  Code, Markdown, composer and diff presets now return ordinary options. Pass `new Editor(host, codeEditor())` or spread the preset into component props. Replace `kit`, `features` and `defineEditorFeature` with plugin arrays and `definePlugin`. Add language, minimap and language-service plugins to the same array. Use `find()` from the Find package.

  Use `editor.get(token)` and `scope.view.get(token)` in place of `getFeature`. Find owns its controls. Use `editor.get(find)?.open()` instead of `editor.openFind()`. React and Solid can look up those controls on the mounted editor or toggle Find with `commands.dispatchCommand('find')`. Plugin authors can expose per-view controls with `scope.provideCapability` and insert text at all carets with `scope.insertText`.

  Folding is opt-in. Install `folding()` for fold controls or `folding({ gutter: false })` for commands alone. The code preset and existing `createFoldGutterPlugin()` install the folding controller automatically. Setting `folding: true` alone no longer enables it.

  Sticky headers and indent guides automatically share syntax and indentation ranges. They work without a separate folding plugin. Only a folding owner can collapse rows. Removing it shows the rows and keeps the guides active.

  The composer passes the submitted text as its first argument. Read the intent from `context.intent`. The diff preset accepts `{ original, modified }` as well as an explicit source.

  Move `splitLayout.paneOptions.modified` to the host editor options. The original pane follows host typography and theme changes. Customize its appearance and accessible label in `splitLayout.paneOptions.original`.

  The root editor accepts nested plugin lists and conditional entries. Use `update` to change individual settings or replace the list, and `add` to own a separate group with `replace` and `dispose`. The editor and framework bindings accept `readOnly` and `ariaLabel`. The editor also exposes `getText`, `undo`, `redo` and `setLanguage`.

  `reconfigure`, `setPlugins`, `addPlugin` and `removePlugin` have left the editor instance. An update keeps settings you omit. Clear a setting explicitly with `undefined`. If several groups share a plugin, releasing one handle keeps the other installations active.

  Replace the individual setters for typography, theme, gutters, height, wrapping, indentation, Tab focus and character display with `editor.update({ fontSize, theme, wordWrap })` or any subset of those settings. Use `height` in place of `setScrollMode`. The effective wrapping and Tab focus states are available through `isWordWrapEnabled()` and `isTabMovesFocusEnabled()`.

  Import `lineNumbers` from the umbrella package and `typescript` from the TypeScript grammar subpath. A single language plugin selects the language for unnamed text. Supply `languageId: null` to keep it plain. Text provided with `defaultText` now starts syntax highlighting immediately. Paint capture loads with its plugin.

  Use `definePlugin` to create per-view behavior with live options and owned subscriptions. Conflicting requests for the same definition produce a diagnostic and release only the disputed installation. Inspect current conflicts and active plugins with `editor.inspect()`.

  If a factory, setup function or live option watcher throws, `PLUGIN_FAILED` identifies the plugin and phase. Other plugins stay active. A `requiresReadOnly` declaration protects the view before setup and throughout a conflict or failure. The Markdown preview uses this protection even before text arrives.

  Add a namespaced action with `scope.command({ id, title, shortcut, run })`. Commands default to mutating and respect read-only holds. Set `mutates: false` for a read-only action. Conflicting default shortcuts report `SHORTCUT_CONFLICT` with the command IDs. Explicit host bindings remain available.

  Use `insertText` at the selection, `replaceText` to replace a shared draft with undo, and `setText` to open unrelated text. The root editor and the React and Solid command controllers now return booleans for `edit`, `insertText` and `replaceText`.

  `onDiagnostic` reports missing grammars, collapsed hosts and blocked programmatic writes. Syntax providers can advertise support through `supportsLanguage` without loading a grammar. Tree-sitter uses its language registry for this check.

  Use `onTextChange(text)` for local edits and `onStateChange(state, change)` for loads, selection changes and other editor state. The browser's old `onChange` state handler remains available during migration. Controlled JSX still uses `onChange(text)`. React and Solid no longer echo an imperative `setText` load through the text callback. Use `replaceText` for a local edit.

  When a controlled value rewrites the last keystroke, the next key follows the replacement. This also works when uppercasing one character produces two, as with `ß` and `SS`.

  Dragging a word selection across the top row now keeps following the finger. Wrapped rows retain fractional text widths so the space for the end caret no longer adds an unnecessary pixel of horizontal scrolling.

  The Minimap and TypeScript LSP packages expose `minimap()` and `typescriptLsp({ uri })` for declarative plugin lists. Both create their own state per editor. The existing factories are still available for integrations that manage an instance directly.

  The language catalog now uses upstream grammar packages only at build time. Its published WebAssembly and queries work without installing native grammar bindings in consuming applications.

  The Markdown and Tree-sitter packages now ship the parser code, declarations and notices they need. Apps can install Singapore without fetching Git dependencies or changing pnpm's default settings. The internal `parseProjectedTree` helper uses the `Edit` constructor from its caller's parser.

  The Markdown plugin selects Markdown for unnamed text and advertises the language while its parser loads. The editor no longer warns about missing syntax during that load or for explicit `plaintext`.

  Import `syntaxHighlighting` from the root browser or DOM package. It can borrow a highlighting service or accept a per-view source factory. Viewport requests exclude hidden ranges and cancel when superseded.

  Use `setSelections` for multiple carets or ranges. Each entry has an `anchor` and an optional `head`. The first range is primary and controls scrolling and native input. Use the same primary-first order for the post-edit selections in `editor.edit(edits, { selections })`. `editor.getSelections()`, plugin view snapshots and `selectionInput` return that active range first, followed by the remaining ranges in document order. The session keeps its selections in document order.

  Install `multiCursor()` for Alt-click, rectangular selections and commands to add cursors or select occurrences. The root `basicSetup` array includes line numbers, folding and multiple cursors. The code preset extends that array.

  Replace `editor.setInlineMap` and `editor.setInlineReplacementProvider` with `inlineReplacements(provider, options)` in the plugin list. Inside `definePlugin`, use `scope.inlineReplacements`. Each provider owns its own ranges and is released on removal.

- 94e623d: Empty editors and composers accept the first keystroke, paste or IME commit without an initial `setText('')` call. You can undo that edit. Syntax and language services receive the first real text when it arrives.

  Registering an edit author explicitly opens the buffer it owns. The first controlled value and later typing keep that registration until the document is replaced.

  Calling `clear()` returns to an empty input. Clearing or replacing the document cancels pending drags and composition edits. Calling `detachSession()` leaves the last snapshot in place with editing disabled. Solid restores the document before applying the selection on remount.

  React and Solid wait for a pending document before applying controlled selections. Each new document receives its own selection even when the offsets match the previous document. Controlled text updates also move the painted caret to its new offset without disturbing a selection elsewhere on the page.

  Solid applies settings before a new document and its selection, regardless of the order of updates in a batch. Browser-only document accessors stay lazy during server rendering. Both bindings apply the latest pending controls after a composition completes.

  Replacing a document cancels any selection waiting for that composition. Rendering the same range again leaves the new caret alone, including when a subscription creates a fresh object. To select the same range explicitly, call `editor.setSelection(anchor, head)`.

- 66cdb70: Add optional synchronous highlighting for JavaScript, JSX, TypeScript, TSX, Rust, Python, C, C++, Zig, Go, Java, C#, CSS, JSON and JSONC. Use `createLexicalPlugin()` alone or `createLexicalPlugin({ mode: 'preview' })` alongside Tree-sitter or Shiki. Import selected languages from `@singapore-editor/lexical/languages` for smaller bundles or pass `lexicalSource(language)` to `syntaxHighlighting` on the same editor.

  Import `createVscodeLexicalTheme` from `@singapore-editor/lexical/vscode` to use the same VS Code token rules for synchronous snippets, the standalone plugin and the preview before Tree-sitter.

  Allow standalone highlighting on read-only diffs and preview colors while a split diff waits for its original syntax. Supply `viewportHighlight: { languageId, filename }` to color excerpts independently of the document parser. Use `editor.releaseHostTokens()` to return coloring to installed plugins without replacing the text. Markdown previews can supply `previewCode` to color fenced code until `highlightCode` answers. Repainting syntax spans now preserves the focused textarea's caret.

- bc331ac: Markdown Preview now renders a read-only article. Use Source, Reveal or Visual for writing. Supply new content with `setText`, `syncText` or a shared buffer. The plugin and Markdown preset accept stream state, code highlighting and image resolution options. Images require explicit approval.

  DOM plugins can mount a content view, observe `rowsSuspended` and opt into automatic suspension with `requiresRows`. View contributions can use `getRowTopForOffset` to locate an offscreen source row without moving the caret or scrolling. Tree-sitter exposes a revision-bound Markdown presentation reader.

- 12fdc4c: Reduce work during typing, startup and scrolling in the browser editor. Share unchanged display rows across edits, skip line bodies when computing indentation folds and keep unused syntax providers out of plain builds. Store newline offsets in compact pages for large immutable text.

  Start loading the active syntax provider while building the buffer. Send the bounded opening prefix to the syntax worker before transferring a large document in parts. Complete analysis still uses the full revision.

- dd46c56: Use cached colors on the first paint pass when scrolling back to previously viewed rows. Keep pending syntax queries that cover the screen, cancel obsolete look-aheads that delay jumps, and send matching colors to the minimap worker before it draws a scroll frame.

  Prepare the destination's colors during minimap drags. Tree-sitter now seeks to the start of a requested range when checking brackets and errors, saving a walk over earlier statements in large files.

  Preview missing minimap colors from matching text on screen while dragging. Exact highlights replace the preview as they arrive.

- c05c90a: Restore syntax highlights immediately when scrolling back through a large file. The editor keeps colors for previously highlighted ranges even after it releases their structural data. Changing the text, parse or theme clears the saved colors.
- 9dca05e: Keep the scroll position when a pane hides between a scroll event and the next frame. Dragging a divider closed and reopening a tab now returns to the same lines.
- 7b73c62: Keep the destination line visible when an editor tab opens and jumps to a location before the browser measures it.
- c75e8b2: Show Markdown fences as typed when a new `*`, `_`, `~` or backtick joins them, so the caret does not skip a column before the next parse.
- Updated dependencies [25ab86e]
- Updated dependencies [cbea92c]
- Updated dependencies [3c4731b]
- Updated dependencies [12fdc4c]
- Updated dependencies [ef5bfee]
- Updated dependencies [03326fd]
  - @singapore-editor/core@0.2.20
  - @singapore-editor/textbuffer@0.2.11

## 0.2.21

### Patch Changes

- fc51b93: Cache resolved lazy syntax controller loaders per binding so subsequent editors install the syntax controller synchronously and adopt ready retained syntax on their first render, and adopt ready retained structural analysis during syntax session reload.

## 0.2.20

### Patch Changes

- 99f7140: Use `preparedVisibleRange()` in `EditorViewportSyntax.syntaxRangeAroundMountedRows()` while `view.isRenderingAtomically` is true so newly mounted and remounted editors synchronously adopt cached range tokens from a shared `EditorDocumentAnalysis` on attach without an uncolored first-frame flash.

## 0.2.19

### Patch Changes

- Updated dependencies [26fca74]
  - @singapore-editor/textbuffer@0.2.10
  - @singapore-editor/core@0.2.19

## 0.2.18

### Patch Changes

- 8ad1c6f: Clear published syntax tokens alongside view tokens during `restartSyntax()` so transitioning an open document to plain syntax cannot resurrect stale tokens on subsequent edits.
- 56cfacb: Add atomic syntax theme replacement (`onDidCommitTheme`) and explicit syntax color revisions across document analysis and editor views for unified viewport-first Tree-sitter highlighting.
- Updated dependencies [56cfacb]
  - @singapore-editor/core@0.2.18

## 0.2.17

### Patch Changes

- 480088f: Render bold, italic, struck-through, and code spans in the Markdown editor while keeping their source editable. Markdown shares the active Tree-sitter worker, and inline replacement providers can compose on the same document.
- Updated dependencies [480088f]
  - @singapore-editor/core@0.2.17

## 0.2.16

### Patch Changes

- Capture a save checkpoint and mark that revision clean after the write completes. Later edits stay dirty, and shared views receive the checkpoint change without an extra content notification.
- Keep caret motion and Backspace on grapheme boundaries across pieces, including regional-indicator runs.
- Require clipboard metadata for whole-line and multicursor paste. External text matching a previous copy pastes as plain text.

## 0.2.15

### Patch Changes

- Switch default syntax highlighting to Tree-sitter scope-compat, add 33 Tree-sitter language grammars, upgrade `@shaulavo/hotkeys` to `0.0.5`, fix hover tooltip transitions, and harden LSP transport cleanup.

  - `@singapore-editor/core` removes the `./shiki` entry point and the `shiki` and `@shikijs/engine-oniguruma` runtime dependencies. Use `@singapore-editor/shiki@0.1.1` with `@singapore-editor/core@0.2.15` as the replacement. Root and `./rendering` now export `VSCODE_THEMES`, `editorThemeFromVscodeTheme`, and VS Code theme types. `./rendering` also exports `EDITOR_VSCODE_SYNTAX_SCOPE_MAPPINGS`. `./syntax` exports `createPackedEditorTokenWriter`, `writePackedEditorToken`, and `finishPackedEditorTokenWriter`, while `./internal/document-worker` exports `HighlighterOperationContext` and `EditorHighlighterRuntime`. `src/style.css` scopes `isolation: isolate` on `.editor-virtualized-row` to `data-editor-scroll-mode='content'`. Capture styles now map `diff.delta`, `diff.minus`, and `diff.plus`. The package resolves `@shaulavo/hotkeys` to `0.0.5` and updates `EditorOptions`, `EditorHotkeysHost`, and keymap presets to `HostedBrowserDispatcher`, `HostedFocusNode`, `Platform`, and `HotkeySequence`. `createTestViewContributionContext` also synthesizes `rowAtPoint` when callers pass `textOffsetFromPoint`.
  - `@singapore-editor/tree-sitter` adds `@shaulavo/tree-sitter-scope-compat` and exports `createTreeSitterHighlighterProvider`, `createTreeSitterHighlighterPlugin`, `treeSitterHighlightLanguageForDocument`, and `DEFAULT_TREE_SITTER_MAX_TOKENIZATION_LINE_LENGTH` to paint VS Code themes on the Tree-sitter worker. It adds `.mli` and `.fsi` signature grammar inference, top-level Vue SFC `<script>` and `<style>` injections, cold Markdown and MDX fence grammar loading, multi-layer retention cleanup, and prototype-key guards. It also updates its `web-tree-sitter` pin to `github:ShaulLavo/tree-sitter-x#41e3eaf4bb33cadfeb31defd7734681c238a4d1b`.
  - `@singapore-editor/tree-sitter-languages` expands from 25 to 58 language definitions by adding 33 grammars: `bibtex`, `clojure`, `dart`, `diff`, `dockerfile`, `elixir`, `fsharp`, `fsharp-signature`, `gleam`, `graphql`, `haskell`, `ini`, `jsonc`, `julia`, `kotlin`, `latex`, `makefile`, `nix`, `objective-c`, `objective-cpp`, `ocaml`, `ocaml-interface`, `powershell`, `prisma`, `r`, `ruby`, `scala`, `swift`, `terraform`, `typst`, `vue`, `xml`, and `zig`. The update ships the matching grammar dependencies, local WASM builds, highlight and Vue injection queries, and license notices.
  - `@singapore-editor/highlighting` replaces Shiki with `@singapore-editor/tree-sitter` on one shared worker. It removes the `shiki` dependency and `shikiWorker` option, replaces `HighlightingServiceSnapshot.shiki` with `treeSitter`, and derives aliases from `TREE_SITTER_LANGUAGE_METADATA` while leaving `javascript`, `typescript`, `ocaml`, and `fsharp` to extension inference.
  - `@singapore-editor/plugin-ui` fixes hover tooltip switching across neighboring tokens. Hover targets now use Unicode identifier ranges, full code-point spans, and distinct marker ranges. `TooltipController` adds `pointerRetention` with the `TooltipPointerRetention` type, diagonal approach-corridor tracking, and outside-editor pointer tracking that keeps an active hover alive until delayed hide fires.
  - `@singapore-editor/panes` resolves `@shaulavo/hotkeys` to `0.0.5`, updates `ResizablePaneGroupOptions` to accept `HostedBrowserDispatcher` and `HostedFocusNode`, and passes `paneHandlePack` directly to `createBrowserDispatcher`.
  - `@singapore-editor/lsp` hardens WebSocket and Worker transport cleanup so listener detaches, close handlers, and socket or worker teardown all run even if an earlier step throws. Close dispatch skips listeners removed during dispatch, WebSocket open, error, close, and abort transitions settle once, and `createWebSocketLspTransport` constructs `WebSocketLspTransport` only after the socket opens.
  - `@singapore-editor/collaboration`, `@singapore-editor/find`, `@singapore-editor/lsp-plugin`, `@singapore-editor/markdown`, `@singapore-editor/minimap`, `@singapore-editor/paged`, and `@singapore-editor/typescript-lsp` flatten nested control flow and reorganize internal source modules under the repository lint rules. `@singapore-editor/typescript-lsp` also collects referenced libraries directly into a `Set`.

## 0.2.14

### Patch Changes

- 9e610a1: Paint `.editor-virtualized-selection-layer` and restored provisional viewport selections at `z-index: -1` inside an isolated `.editor-virtualized-row` stacking context so opaque `selectionColor` and `inactiveSelectionColor` values render above row backgrounds and strictly behind code text, CSS highlights, inline widgets, and hidden-character markers. Layer `.editor-virtualized-caret-layer` at `z-index: 1` so carets remain visible above row backgrounds and opaque selections.

## 0.2.13

### Patch Changes

- Avoid duplicate full-document wrap rebuild on `setWrapEnabled(true)` and omit sourcemap `sourcesContent` in published builds.

## 0.2.12

### Patch Changes

- Virtualize content-height editors and update the hotkeys dependency.

## 0.2.11

### Patch Changes

- Make forward Delete remove the next grapheme at carets while preserving caret identity and undo history.

## 0.2.10

### Patch Changes

- Keep hidden-input selection reads bounded and finish plugin cleanup after a disposer fails.

## 0.2.9

### Patch Changes

- Updated dependencies []:
  - @singapore-editor/textbuffer@0.2.9

## 0.2.8

### Patch Changes

- [#1105](https://github.com/ShaulLavo/fregat/pull/1105) [`01157ea`](https://github.com/ShaulLavo/fregat/commit/01157ea95298f194a8fa8e9f67a17fb6b3cab89d) - Fixed `Editor` font changes reporting ResizeObserver loop errors when an overlay adjusts the text viewport.

- [#1130](https://github.com/ShaulLavo/fregat/pull/1130) [`2efacca`](https://github.com/ShaulLavo/fregat/commit/2efacca2529252417548ede3694d58f520c782bd) - Fixed fractional row, caret, and gutter positioning when scrolling large documents beyond the browser's native height limit.

- [#1107](https://github.com/ShaulLavo/fregat/pull/1107) [`f88c132`](https://github.com/ShaulLavo/fregat/commit/f88c1329594cc6d6e1e64a711727e319c7709c88) - Added `scrollMode: 'content'` and `setScrollMode('content')` for editors that grow with their content and use page scrolling. Caret and search reveal scroll outside ancestors, and oversized content layouts report a bounded refusal. Fixed wrapped row heights after a web font loads.

- [#1225](https://github.com/ShaulLavo/fregat/pull/1225) [`eb6bbed`](https://github.com/ShaulLavo/fregat/commit/eb6bbed11023d2c59a281a5772bb649976bbf5a8) - Fixed document snapshot syntax colours changing text shaping across token boundaries, and preserved captured kerning and ligature settings. Added `preparePaintSnapshotHighlights` and `activatePaintSnapshotHighlights` to `@singapore-editor/core/paint`: prepare visibility in an inline head bundle before streamed markup, then activate each root synchronously; failures reveal readable content and `mountPaintSnapshot` activates automatically. Emitted text and layout remain readable with JavaScript disabled, while malformed or repeated source slices are refused before allocating highlights.

- [#1223](https://github.com/ShaulLavo/fregat/pull/1223) [`85cc87e`](https://github.com/ShaulLavo/fregat/commit/85cc87ed98a35c21ff430e757a75f2d2721604a8) - Fixed `Editor.captureSnapshot({ scope: 'document' })` refusing syntax colours supplied through CSS variables. Capture now saves foreground and background colours resolved against the editor's active theme, isolated from unrelated page selectors. Invalid colours and unresolved variables return an unsupported capture.

- [#1117](https://github.com/ShaulLavo/fregat/pull/1117) [`0c1b7fb`](https://github.com/ShaulLavo/fregat/commit/0c1b7fb03285785082f4d7b62ce991fbd487dcf4) - Fixed syntax colours disappearing in WebKit when an editor mounted under a hidden host becomes visible. Create hidden editors with `presentationReady: false` and call `setPresentationReady(true)` after revealing their host to restore the existing syntax paint.

- [#1176](https://github.com/ShaulLavo/fregat/pull/1176) [`f0e5906`](https://github.com/ShaulLavo/fregat/commit/f0e59061c8d2b189d82f9bc8e52590ba98668da1) - Added `mergeReview` to `createCollaborationPlugin` for confirmed concurrent-edit highlights, author-version hovers, local dismissal and bounded resolutions that reach every peer. Added `onMergeReview(unit, versions)` for host actions.

  Added `createTreeSitterReviewSyntax` for demand-only review reads from immutable document snapshots, and `mergeUnit` touching selection for intersected syntax units. Author projections reuse the confirmed syntax tree through `projectMergeUnits` and preserve nested injected languages, including code fences. Added `createEditorSnapshotBuffer` and `DocumentDelivery` to the internal document-worker entry point for snapshot reader integrations.

  Fixed completed merge resolutions reappearing as new review actions. Added `ConfirmedWindow.isAfter` for retained causal ancestry, and restricted review detection to remote confirmations with deferred demand for concurrent pending acknowledgements.

  Added `TooltipPart.presentation: 'controls'` for content-sized shared hovers with pane-bounded placement and a visible button footer. Review actions remain visible while long version comparisons scroll. Fixed host focus outlines appearing around comparison content; keyboard focus remains visible on buttons, and content sections use tone-only separation.

- [#1227](https://github.com/ShaulLavo/fregat/pull/1227) [`60d3c72`](https://github.com/ShaulLavo/fregat/commit/60d3c723c842180fd3fa3c6e8f8f7970f1330307) - Fixed syntax colours on inline widgets in WebKit so plain text beside Markdown links keeps its foreground colour. Fixed `captureSnapshot({ scope: 'document' })` to preserve inline widget token colours and capture editors with no gutter.

- [#1154](https://github.com/ShaulLavo/fregat/pull/1154) [`31010b1`](https://github.com/ShaulLavo/fregat/commit/31010b183be61ad044eb57438a58c91dd1c8de79) - Fixed editors mounted in same-origin iframes so `setText()`, native selection reconciliation, and textarea input work in the editor's own document. Row boundary checks, caret hit testing, embedded control checks, and `dispose()` also work after the iframe is removed.

- [#1217](https://github.com/ShaulLavo/fregat/pull/1217) [`590379e`](https://github.com/ShaulLavo/fregat/commit/590379e72a231dc9cdca814c84a3eba64cedb1a6) - Added `Editor.captureSnapshot({ scope: 'document' })` and the `@singapore-editor/core/paint` entry to capture complete content-layout documents and replay their text, styles, links and gutters at a new width. Unsupported preview content returns an explicit refusal.

  Added stable heading anchors to Markdown preview and preserved heading names and anchors in document paint.

- [#1186](https://github.com/ShaulLavo/fregat/pull/1186) [`2b9aeac`](https://github.com/ShaulLavo/fregat/commit/2b9aeaceb70c88c77ff0bc85b4bf3fbef3d52b9b) - Fixed wrapping, horizontal scrolling and text extents for proportional `fontFamily` values such as FreeSans. Mounted plain ASCII/tab rows below 5,000 UTF-16 code units retain native kerning, ligatures and insertion positions; longer rows stay editable with bounded approximate geometry. Tab stops now follow the current browser’s native half-character minimum, including editors initialized while hidden.

- [#1123](https://github.com/ShaulLavo/fregat/pull/1123) [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390) - Fixed character wrapping without glyph measurements to restart tab stops on each displayed row. Rows containing tabs now fit column widths that fall between tab stops.

- [#1123](https://github.com/ShaulLavo/fregat/pull/1123) [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390) - Fixed wrapped text overflowing narrow containers with gutters, wide fallback glyphs or fractional widths. Wrapping reserves space for the caret and hanging trailing spaces preserve their source positions without widening the scrolling area.

- [#1123](https://github.com/ShaulLavo/fregat/pull/1123) [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390) - Fixed word wrapping to keep emoji and combining sequences together. Wrapped row breaks now stay the same when text arrives in separate storage chunks.

- [#1123](https://github.com/ShaulLavo/fregat/pull/1123) [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390) - Fixed measured word wrapping to split an oversized word after moving it to a fresh row. Words now stay within the wrapping width when the preceding row ends at a space.

- [#1123](https://github.com/ShaulLavo/fregat/pull/1123) [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390) - Fixed source offsets when rewrapping keeps a row's text unchanged. Trailing whitespace markers now include spaces split across wrapped rows while leaving interior spaces unmarked.

- [#1123](https://github.com/ShaulLavo/fregat/pull/1123) [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390) - Fixed tab advances after a soft wrap to use the tab stops of the displayed row. Word-wrapped text containing tabs now fits the same width as its painted rows.

- [#1123](https://github.com/ShaulLavo/fregat/pull/1123) [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390) - Breaking: `InlineReplacementRender` receives the display text and its starting offset within the replacement. Update direct renderer calls to pass that text and `0` for a complete replacement. Added `wrap: 'text'` to split textual replacements into independently rendered row fragments while ordinary widgets keep their existing wrapping behavior.

- [#1119](https://github.com/ShaulLavo/fregat/pull/1119) [`c254ada`](https://github.com/ShaulLavo/fregat/commit/c254ada9561d41b3696d41ec3e6dd599892bf079) - Fixed deep scrolling and gutter alignment in Firefox for documents taller than the browser's sticky-position limit, including when content loads or grows after switching to virtualized mode. The editor discovers the browser limit when visible virtualized content exceeds four million pixels, preserving measurement-free construction with supplied `textMetrics` and layout-free unfocused opens of ordinary documents and retrying discovery after temporarily unmeasurable layout becomes available.

- [#1226](https://github.com/ShaulLavo/fregat/pull/1226) [`5ca1d34`](https://github.com/ShaulLavo/fregat/commit/5ca1d349ab0ec22a1951cc3ba1048b028b7f8f5a) - Breaking: Added `characterWidth` to each row in `SavedDocumentPaint`; include the effective font's zero-glyph advance when constructing document paint, and regenerate saved document snapshots. Fixed word wrapping for larger headings and other presentation-styled rows, with matching document snapshot replay and support for editors with no gutter. Styled rows rewrap after theme changes, stylesheet changes and late font loads, with a caret-width reserve measured in the row's font.

- [#1097](https://github.com/ShaulLavo/fregat/pull/1097) [`671416f`](https://github.com/ShaulLavo/fregat/commit/671416f1c1f3fd150b4bb797b915933ceb7f9cfb) - Added `tokenStoreBackingBytes` to `documentAnalysis.inspectRetention()` and its entry reports to count shared packed buffers once, including lazy token end indexes after allocation; worker heaps and WASM remain unmeasured.

  Added `documentAnalysis.inspectLeases()` for count-based cleanup that reads lease metadata without inspecting token results.

- [#1103](https://github.com/ShaulLavo/fregat/pull/1103) [`9488cc4`](https://github.com/ShaulLavo/fregat/commit/9488cc4dba071e4e995de4cb3fd0485f6e8c510a) - Fixed `changesSinceDocumentSyncPoint` and `changesBetweenDocumentSyncPoints` returning `null` edits when a later deletion or replacement overlapped an earlier edit. They now return the combined edits, so consumers keep updating incrementally.

- [#1116](https://github.com/ShaulLavo/fregat/pull/1116) [`7b04e6e`](https://github.com/ShaulLavo/fregat/commit/7b04e6e32d054a9045ba5a7f9108cd0db354f56e) - Fixed the editor's hidden font measurement probe extending the native scroll height in Firefox. The retained probe now stays at the top of the scroll container.

- [#1245](https://github.com/ShaulLavo/fregat/pull/1245) [`67c4603`](https://github.com/ShaulLavo/fregat/commit/67c4603448625f31c59175738df0eae89132c869) - Fixed the current-line background to cover every wrapped row of the logical line in both the text and gutter, including when the caret is on a continuation row.
- Updated dependencies []:
  - @singapore-editor/textbuffer@0.2.8

## 0.2.7

### Patch Changes

- [#1047](https://github.com/ShaulLavo/fregat/pull/1047) [`14961f2`](https://github.com/ShaulLavo/fregat/commit/14961f2ec73d2f4d77fbeda18d5ab9a9ac2e5844) - Expose mounted rows in document reading order through accessibility ownership, preserving recycled row DOM positions during scrolling.

- [#1026](https://github.com/ShaulLavo/fregat/pull/1026) [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e) - Keep collaborative batches atomic, preserve native edit ordering and Unicode replacements, and defer remote reconciliation behind mutation leases. Respect skipped history and report selective Undo/Redo availability. Recover losing-branch origins before replay and retain shared immutable history records. Validate shared-buffer ownership before attachment and clean up example departures and failed setup.

- [#1086](https://github.com/ShaulLavo/fregat/pull/1086) [`dc7cbcf`](https://github.com/ShaulLavo/fregat/commit/dc7cbcf53ca16c6f2a5a9ceebe92f4e9ec973f13) - Improved syntax queries by reading only the source range requested by each predicate and reusing node text within a query. Parser reads keep their existing chunking and Unicode handling. Fixed standalone installations so Markdown shares the host parser runtime with both isolated and hoisted dependencies.

- [#1062](https://github.com/ShaulLavo/fregat/pull/1062) [`be29143`](https://github.com/ShaulLavo/fregat/commit/be291434dbf24dc53e2a93d3727685c445dd0896) - Fixed `typeScript()`, `javaScript()` and `html()` to include lazy-loaded JSDoc and regular-expression grammars for embedded syntax highlighting; ordinary comments keep their comment style. `TreeSitterSyntaxSession` loads injection grammars when the document requests them and covers every discovered injection, with explicit degraded status when the nesting limit is reached. `treeSitterCapturesToEditorTokens` uses optional `injectionDepth` capture metadata to preserve nested syntax colors.

- [#1078](https://github.com/ShaulLavo/fregat/pull/1078) [`0a40acf`](https://github.com/ShaulLavo/fregat/commit/0a40acfcea619490f086617466b60cff2f6a2dc3) - Keep collaborative undo branches in the editor history graph. Switch branches with one author-selective effect command, restore character-ID selections and jump locations, and persist history against its document and character identities. Continue allocating fresh edit and character IDs when a document reopens, including allocations preserved in rejected history records, and recover local history after rejected commands. Reconstruct restored history viewer change sizes from the live identity-space branch previews.

- [#1026](https://github.com/ShaulLavo/fregat/pull/1026) [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e) - Bind collaborative sessions to native editor input, identity-aware snapshots, author-selective undo and atomic remote updates. Add an invitation-link example using encrypted same-origin and WebRTC transports.

- [#963](https://github.com/ShaulLavo/fregat/pull/963) [`b87998c`](https://github.com/ShaulLavo/fregat/commit/b87998cb5866e069eb5588aa5648b93d090fdb02) - Expose exact plugin transactions with origins and author tags, history-aware edit application, and atomic snapshot reconciliation with selection and composition handling.

- [#1027](https://github.com/ShaulLavo/fregat/pull/1027) [`461b848`](https://github.com/ShaulLavo/fregat/commit/461b848c6caeab2f3bf31a5ba007680066f1bf94) - Keep the end of very tall documents visible and editable by positioning painted rows, gutters and carets within the native scroll range. Preserve logical document positions for selection snapshots and hit testing.

- [#995](https://github.com/ShaulLavo/fregat/pull/995) [`665f08d`](https://github.com/ShaulLavo/fregat/commit/665f08d283bb0a5a98dca4f9dbaf0c06033c5c3b) - Keep the final rows of large documents visible when scrolling beyond the browser's native height limit.

- [#1043](https://github.com/ShaulLavo/fregat/pull/1043) [`60b056a`](https://github.com/ShaulLavo/fregat/commit/60b056a2750a4ac5f6f9c0411d35a6ede467a378) - Add `gutterScroll: 'content'` to scroll all gutter lanes horizontally with the text in reading views. The default keeps gutters fixed at the viewport edge. Switch a live editor with `setGutterScroll`.

- [#1021](https://github.com/ShaulLavo/fregat/pull/1021) [`b035dc6`](https://github.com/ShaulLavo/fregat/commit/b035dc69d20bfa9b3cddd523d958b38d7b741d9e) - Fixed syntax highlights disappearing after a cancelled or incomplete range query. The editor keeps the last painted highlights and lets later range queries retry the backend.

- [#894](https://github.com/ShaulLavo/fregat/pull/894) [`f6e371c`](https://github.com/ShaulLavo/fregat/commit/f6e371c5b5722c9564db3f86e99c4086ff168693) - Fixed editor retention checks sampling the viewport before the final scroll update. The editor now includes that update in its tracked pending work.

- [#899](https://github.com/ShaulLavo/fregat/pull/899) [`3121607`](https://github.com/ShaulLavo/fregat/commit/31216072f9ec0bf4d203718507642ba1d77efa66) - Added the `DEFAULT_OVERSCAN` export, the default number of rows the editor renders beyond the visible area.

- [#1026](https://github.com/ShaulLavo/fregat/pull/1026) [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e) - Preserve confirmed remote text when detaching during a mutation lease. Execute author-selective Undo and Redo from every view sharing the buffer, and distinguish example peers across tabs. Initialize text before binding views, mount their paint layers before admitting saved paint, and run editor binding browser tests in their native-input configuration.

- [#988](https://github.com/ShaulLavo/fregat/pull/988) [`c05b4fd`](https://github.com/ShaulLavo/fregat/commit/c05b4fd700300756f704d2d5e009dc7bbcd4798f) - Keep the editor viewport within a sized block host. Large documents stay virtualized when the host uses block layout, preventing excessive row and syntax-highlight allocations. Keep cursor movement accurate when bidirectional text is clipped by the viewport.

- [#1021](https://github.com/ShaulLavo/fregat/pull/1021) [`b035dc6`](https://github.com/ShaulLavo/fregat/commit/b035dc69d20bfa9b3cddd523d958b38d7b741d9e) - Paint bounded provisional syntax for large documents while complete analysis continues in cancellable worker slices. Replace provisional highlights when complete analysis arrives.
- Updated dependencies [[`0a40acf`](https://github.com/ShaulLavo/fregat/commit/0a40acfcea619490f086617466b60cff2f6a2dc3), [`ed8e3ab`](https://github.com/ShaulLavo/fregat/commit/ed8e3ab264586714b15a2589e7c74cb7af241154), [`e39fb2f`](https://github.com/ShaulLavo/fregat/commit/e39fb2ff7be76068a4af41fc0907379d630ea619), [`ac0aae9`](https://github.com/ShaulLavo/fregat/commit/ac0aae9fb4fa9c76661c7640a0dbb88ac53871cc), [`8604785`](https://github.com/ShaulLavo/fregat/commit/8604785002880294450acc2d86831b7d58bb51ad)]:
  - @singapore-editor/textbuffer@0.2.7

## 0.2.6

### Patch Changes

- 5670c3d: Own source delivery and contribution lifetimes in document analysis. Use typed structural and highlighter operations with immutable worker reads, preserve exact pinned work, and reject partial diff sources before syntax preparation.
- @singapore-editor/textbuffer@0.2.6

## 0.2.5

### Patch Changes

- 832e149: Keep current highlight readiness pending across provider and theme replacement overlaps until the current result is accepted, while preserving rebased styles.
- fd035f2: Prepare the ordered provider theme with retained highlighter results so compatible ready documents attach synchronously without another constructor theme request.
- 51d2a71: Keep word-wrap choices in retained logical editor views across native editor remounts.
- @singapore-editor/textbuffer@0.2.5

## 0.2.3

### Patch Changes

- 9d726b3: Release optional active syntax range history using each view's actual token and fold contributors. Preserve shared requests and warm current-frame readiness while preventing canceled optional replies from restoring discarded caches.
- 33e949e: End rendering when height, gutter, or inline widget callbacks dispose their editor. Release late cells and widgets, finish owned cleanup after callback errors, and preserve live atomic viewport completion.
- 4e053fc: Track displayed structural ranges and preparation pins separately from cancelable query waiters. Release original preparation interest during view handoff, report promoted pending stages as stale, and stop failed highlighter replacement after terminal reentrant disposal.
- d297a23: Notify retention subscribers after analysis entry, lease, display demand and query changes settle. Detach subscriptions before terminal provider disposal.
- 5365760: Preserve optional syntax warming suppression across compatible view attachments after discarded history is retired.
- @singapore-editor/textbuffer@0.2.3

## 0.2.2

### Patch Changes

- 219bebd: Inspect retained analysis sessions and reclaim inactive configurations while preserving active leases, document text and Undo history.
- 8d4694a: Route Editor commands through the shared hotkeys focus tree, export preset data, and preserve standalone widget and text replay behavior.
- 0f6a1ed: Remove an unresolved transitive dependency from the Editor browser test preoptimization list.
- dd900b4: Paint ready shared Shiki analysis in existing editor views without an additional edit debounce.
- 2fc90ad: Expose exact deduplicated token-store backing and fenced Shiki worker resource counts, with unmeasured allocations identified separately.
- 7f18c08: Preserve structural providers' range readiness when reusing document analysis, and attach completed full token results synchronously while range queries are unavailable.
- 508fa33: Expose fenced Tree-sitter worker resource counts and public retention types. Count Shiki tokenizer storage directly during inspection.
- @singapore-editor/textbuffer@0.2.2

## 0.2.1

### Patch Changes

- 8bd0e75: Stabilize delayed-readiness first-paint browser checks by awaiting the editor's highlight-settlement signal.
- @singapore-editor/textbuffer@0.2.1
