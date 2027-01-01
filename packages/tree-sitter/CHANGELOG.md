# @singapore-editor/tree-sitter

## 0.2.31

### Patch Changes

- Updated dependencies [bc6b78f]
  - @singapore-editor/dom@0.2.27
  - @singapore-editor/core@0.2.23

## 0.2.30

### Patch Changes

- Updated dependencies [fb70a53]
  - @singapore-editor/core@0.2.22
  - @singapore-editor/dom@0.2.26

## 0.2.29

### Patch Changes

- Updated dependencies [a8e2e6c]
- Updated dependencies [6c05810]
  - @singapore-editor/dom@0.2.25
  - @singapore-editor/core@0.2.21

## 0.2.28

### Patch Changes

- Updated dependencies [21a1b14]
- Updated dependencies [f62fe04]
  - @singapore-editor/dom@0.2.24

## 0.2.27

### Patch Changes

- Updated dependencies [242c71f]
  - @singapore-editor/dom@0.2.23

## 0.2.26

### Patch Changes

- c05c90a: Stop abandoned range queries in the Tree-sitter worker on pages without shared memory. This reduces the wait for syntax highlighting after a fast scroll.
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

- bc331ac: Markdown Preview now renders a read-only article. Use Source, Reveal or Visual for writing. Supply new content with `setText`, `syncText` or a shared buffer. The plugin and Markdown preset accept stream state, code highlighting and image resolution options. Images require explicit approval.

  DOM plugins can mount a content view, observe `rowsSuspended` and opt into automatic suspension with `requiresRows`. View contributions can use `getRowTopForOffset` to locate an offscreen source row without moving the caret or scrolling. Tree-sitter exposes a revision-bound Markdown presentation reader.

- 12fdc4c: Reduce work during typing, startup and scrolling in the browser editor. Share unchanged display rows across edits, skip line bodies when computing indentation folds and keep unused syntax providers out of plain builds. Store newline offsets in compact pages for large immutable text.

  Start loading the active syntax provider while building the buffer. Send the bounded opening prefix to the syntax worker before transferring a large document in parts. Complete analysis still uses the full revision.

- dd46c56: Use cached colors on the first paint pass when scrolling back to previously viewed rows. Keep pending syntax queries that cover the screen, cancel obsolete look-aheads that delay jumps, and send matching colors to the minimap worker before it draws a scroll frame.

  Prepare the destination's colors during minimap drags. Tree-sitter now seeks to the start of a requested range when checking brackets and errors, saving a walk over earlier statements in large files.

  Preview missing minimap colors from matching text on screen while dragging. Exact highlights replace the preview as they arrive.

- Updated dependencies [25ab86e]
- Updated dependencies [77f9f2d]
- Updated dependencies [cbea92c]
- Updated dependencies [94e623d]
- Updated dependencies [66cdb70]
- Updated dependencies [bc331ac]
- Updated dependencies [12fdc4c]
- Updated dependencies [dd46c56]
- Updated dependencies [c05c90a]
- Updated dependencies [9dca05e]
- Updated dependencies [7b73c62]
- Updated dependencies [c75e8b2]
  - @singapore-editor/core@0.2.20
  - @singapore-editor/dom@0.2.22

## 0.2.25

### Patch Changes

- Updated dependencies [fc51b93]
  - @singapore-editor/dom@0.2.21

## 0.2.24

### Patch Changes

- Updated dependencies [99f7140]
  - @singapore-editor/dom@0.2.20

## 0.2.23

### Patch Changes

- @singapore-editor/core@0.2.19
  - @singapore-editor/dom@0.2.19

## 0.2.22

### Patch Changes

- Updated dependencies [8ad1c6f]
- Updated dependencies [56cfacb]
  - @singapore-editor/dom@0.2.18
  - @singapore-editor/core@0.2.18

## 0.2.21

### Patch Changes

- 07ee793: Treat `AbortError` from released document source scopes as normal worker cancellation rather than logging an optional-phase failure warning.

## 0.2.20

### Patch Changes

- 480088f: Render bold, italic, struck-through, and code spans in the Markdown editor while keeping their source editable. Markdown shares the active Tree-sitter worker, and inline replacement providers can compose on the same document.
- Updated dependencies [480088f]
  - @singapore-editor/core@0.2.17
  - @singapore-editor/dom@0.2.17

## 0.2.19

### Patch Changes

- Release together with core 0.2.16 so workspace dependencies and peer pins resolve to one editor runtime. Core can mark the snapshot written by a save as clean while later edits stay dirty.
- dd9fedd: Added `highlight` counts (`documentCount`, `packCount`, and `themeCount`) to `TreeSitterWorkerRetentionSnapshot` so `inspectRetention()` reports live and released imported-theme highlighting sessions without eagerly loading scope-compat support.
- Updated dependencies
  - @singapore-editor/core@0.2.16

## 0.2.18

### Patch Changes

- Register `.scss` syntax support across the Tree-sitter grammar catalog and highlighter.

  - `@singapore-editor/tree-sitter-languages` adds the `scss` grammar for `.scss` files, built at ABI 14 from unchanged MIT `serenadeai/tree-sitter-scss` sources with a local adapted highlight query.
  - `@singapore-editor/tree-sitter` maps `scss` to `source.css.scss` and `.scss` in the existing Zed-plus capture fallback so imported VS Code themes color SCSS documents and `<style lang="scss">` blocks.
  - `@singapore-editor/highlighting` resolves `scss` through `TREE_SITTER_LANGUAGE_METADATA` in `highlightingGrammar` and `HIGHLIGHTING_DOCUMENT_LANGUAGES`.

## 0.2.17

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

- Updated dependencies
  - @singapore-editor/core@0.2.15

## 0.2.16

### Patch Changes

- Updated dependencies [9e610a1]
  - @singapore-editor/core@0.2.14

## 0.2.15

### Patch Changes

- Use `process.getBuiltinModule("node:fs/promises")` in bundled worker runtimes so Bun and Node Worker hosts load emitted `.wasm` files without hitting Vite browser-external stubs.

## 0.2.14

### Patch Changes

- Reuse unchanged Markdown fence trees on incremental edits, emit binary `.wasm` worker assets, and omit sourcemap `sourcesContent`.

## 0.2.13

### Patch Changes

- Highlight bounded text slices with Tree-sitter.

## 0.2.12

### Patch Changes

- Update packed Singapore dependency versions for the core forward Delete fix.

## 0.2.11

### Patch Changes

- Include document-source sharing and restart cases in the packed browser-test command.

## 0.2.10

### Patch Changes

- Update internal package pins for the core audit fixes.

## 0.2.9

### Patch Changes

- Updated dependencies []:
  - @singapore-editor/core@0.2.9

## 0.2.8

### Patch Changes

- [#1153](https://github.com/ShaulLavo/fregat/pull/1153) [`3903cbe`](https://github.com/ShaulLavo/fregat/commit/3903cbe89bfd62e0c37553bc226059919a8c90b8) - Added `TreeSitterWorkerOwner.mergeUnit()` to find the enclosing syntax unit, its signature and whether its parent allows unordered children. Added merge-unit queries for TypeScript, TSX, JavaScript, JSON, CSS, Markdown, Python, Rust and Go, with complete-line fallback when syntax units are unavailable. Merge-unit ranges enclose requested line separators, use the deepest registered injected language, and preserve local import aliases and every grouped Go field name.

- [#1178](https://github.com/ShaulLavo/fregat/pull/1178) [`958e7df`](https://github.com/ShaulLavo/fregat/commit/958e7df9bcab0ded8273b6dc00049a8642b87486) - Improved `ConfirmedWindow.pairs(batch)` and `MergeReviewDetector.detect()` to reduce the cost of reviewing confirmed edits. Added an optional base snapshot argument to `MergeReviewSyntax` so projected versions can reuse retained syntax.

  Added `TreeSitterWorkerOwner.projectMergeUnits()` and `createTreeSitterInputEdits()` to review projected versions with bounded parent-context parsing and incremental fallback. Fixed damaged-line error lookups scanning unrelated syntax while keeping highlighting trees unchanged.

  Fixed projected merge-unit requests retaining new syntax trees and sources after cancellation or query failure. Highlighting eviction now releases only projections of its own snapshot, so unrelated review sessions add no cleanup work.

- [#1164](https://github.com/ShaulLavo/fregat/pull/1164) [`9dc5a14`](https://github.com/ShaulLavo/fregat/commit/9dc5a14f8595f34a78af996f5fa665a880467ce7) - Added `MergeReviewDetector` through `@singapore-editor/collaboration/merge-review` with per-range syntax groups to report confirmed concurrent edits sharing syntax units, breaking a clean parse, duplicating a signature, or leaving stranded text. Added `TextbufferEngine.effectActive()` to identify active edits. Improved `TreeSitterWorkerOwner.mergeUnit()` with cancellable Markdown work, cached parent eligibility, and optional error/token analysis for review readers.

- [#1090](https://github.com/ShaulLavo/fregat/pull/1090) [`57caf44`](https://github.com/ShaulLavo/fregat/commit/57caf442e11406603fc42df2d43c7c0682bfede8) - Improved full-document and range syntax analysis by using the parser's subtree error flag to skip repeated missing-node checks on error-free trees. Bracket traversal and diagnostics for malformed source are preserved.

- [#1181](https://github.com/ShaulLavo/fregat/pull/1181) [`8c0cfab`](https://github.com/ShaulLavo/fregat/commit/8c0cfab1b08ce87a87cf00c3a5d9e9c2f2bf026f) - Fixed the bundled parser runtime's `TreeCursor.gotoFirstChildForIndex` and `TreeCursor.gotoFirstChildForPosition` methods to select the requested child and report success correctly, including the first child and late children in large documents.

- [#1176](https://github.com/ShaulLavo/fregat/pull/1176) [`f0e5906`](https://github.com/ShaulLavo/fregat/commit/f0e59061c8d2b189d82f9bc8e52590ba98668da1) - Added `mergeReview` to `createCollaborationPlugin` for confirmed concurrent-edit highlights, author-version hovers, local dismissal and bounded resolutions that reach every peer. Added `onMergeReview(unit, versions)` for host actions.

  Added `createTreeSitterReviewSyntax` for demand-only review reads from immutable document snapshots, and `mergeUnit` touching selection for intersected syntax units. Author projections reuse the confirmed syntax tree through `projectMergeUnits` and preserve nested injected languages, including code fences. Added `createEditorSnapshotBuffer` and `DocumentDelivery` to the internal document-worker entry point for snapshot reader integrations.

  Fixed completed merge resolutions reappearing as new review actions. Added `ConfirmedWindow.isAfter` for retained causal ancestry, and restricted review detection to remote confirmations with deferred demand for concurrent pending acknowledgements.

  Added `TooltipPart.presentation: 'controls'` for content-sized shared hovers with pane-bounded placement and a visible button footer. Review actions remain visible while long version comparisons scroll. Fixed host focus outlines appearing around comparison content; keyboard focus remains visible on buttons, and content sections use tone-only separation.

- [#1209](https://github.com/ShaulLavo/fregat/pull/1209) [`d14c74e`](https://github.com/ShaulLavo/fregat/commit/d14c74ee69c4d70a50bdce678d1980f8f9f563c2) - Improved `MergeReviewDetector` memory use when reviewing concurrent replacement edits. Improved merge-review syntax queries in large documents that contain parse errors.

- [#1218](https://github.com/ShaulLavo/fregat/pull/1218) [`6619ccf`](https://github.com/ShaulLavo/fregat/commit/6619ccf6858c74fc2452fe976e0b6f5cf0b4a5ad) - Improved merge review with bounded worker batches that let highlighting interleave, preserve snapshot retention, and observe both batch and entry cancellation. Added `TreeSitterReviewSyntax.batch` for reading current and projected snapshots together and the `readOnly` parse option to skip edit-parser warm-up for immutable snapshots. Read-only parsing reuses mutable snapshots without changing their intent; mutable parsing and editing rebuild immutable bases.
- Updated dependencies [[`01157ea`](https://github.com/ShaulLavo/fregat/commit/01157ea95298f194a8fa8e9f67a17fb6b3cab89d), [`2efacca`](https://github.com/ShaulLavo/fregat/commit/2efacca2529252417548ede3694d58f520c782bd), [`f88c132`](https://github.com/ShaulLavo/fregat/commit/f88c1329594cc6d6e1e64a711727e319c7709c88), [`eb6bbed`](https://github.com/ShaulLavo/fregat/commit/eb6bbed11023d2c59a281a5772bb649976bbf5a8), [`85cc87e`](https://github.com/ShaulLavo/fregat/commit/85cc87ed98a35c21ff430e757a75f2d2721604a8), [`0c1b7fb`](https://github.com/ShaulLavo/fregat/commit/0c1b7fb03285785082f4d7b62ce991fbd487dcf4), [`f0e5906`](https://github.com/ShaulLavo/fregat/commit/f0e59061c8d2b189d82f9bc8e52590ba98668da1), [`60d3c72`](https://github.com/ShaulLavo/fregat/commit/60d3c723c842180fd3fa3c6e8f8f7970f1330307), [`31010b1`](https://github.com/ShaulLavo/fregat/commit/31010b183be61ad044eb57438a58c91dd1c8de79), [`590379e`](https://github.com/ShaulLavo/fregat/commit/590379e72a231dc9cdca814c84a3eba64cedb1a6), [`2b9aeac`](https://github.com/ShaulLavo/fregat/commit/2b9aeaceb70c88c77ff0bc85b4bf3fbef3d52b9b), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`c254ada`](https://github.com/ShaulLavo/fregat/commit/c254ada9561d41b3696d41ec3e6dd599892bf079), [`5ca1d34`](https://github.com/ShaulLavo/fregat/commit/5ca1d349ab0ec22a1951cc3ba1048b028b7f8f5a), [`671416f`](https://github.com/ShaulLavo/fregat/commit/671416f1c1f3fd150b4bb797b915933ceb7f9cfb), [`9488cc4`](https://github.com/ShaulLavo/fregat/commit/9488cc4dba071e4e995de4cb3fd0485f6e8c510a), [`7b04e6e`](https://github.com/ShaulLavo/fregat/commit/7b04e6e32d054a9045ba5a7f9108cd0db354f56e), [`67c4603`](https://github.com/ShaulLavo/fregat/commit/67c4603448625f31c59175738df0eae89132c869)]:
  - @singapore-editor/core@0.2.8

## 0.2.7

### Patch Changes

- [#1086](https://github.com/ShaulLavo/fregat/pull/1086) [`dc7cbcf`](https://github.com/ShaulLavo/fregat/commit/dc7cbcf53ca16c6f2a5a9ceebe92f4e9ec973f13) - Improved syntax queries by reading only the source range requested by each predicate and reusing node text within a query. Parser reads keep their existing chunking and Unicode handling. Fixed standalone installations so Markdown shares the host parser runtime with both isolated and hoisted dependencies.

- [#1062](https://github.com/ShaulLavo/fregat/pull/1062) [`be29143`](https://github.com/ShaulLavo/fregat/commit/be291434dbf24dc53e2a93d3727685c445dd0896) - Fixed `typeScript()`, `javaScript()` and `html()` to include lazy-loaded JSDoc and regular-expression grammars for embedded syntax highlighting; ordinary comments keep their comment style. `TreeSitterSyntaxSession` loads injection grammars when the document requests them and covers every discovered injection, with explicit degraded status when the nesting limit is reached. `treeSitterCapturesToEditorTokens` uses optional `injectionDepth` capture metadata to preserve nested syntax colors.

- [#1087](https://github.com/ShaulLavo/fregat/pull/1087) [`faaac2b`](https://github.com/ShaulLavo/fregat/commit/faaac2b1d750f2f504bbfa5b7033b98ab71128ad) - Improved full-document highlighting by reading accepted capture names and UTF-16 ranges directly from the parser runtime. Highlight order, complete-match predicates, injections and fold results are preserved.

- [#1089](https://github.com/ShaulLavo/fregat/pull/1089) [`9a4f594`](https://github.com/ShaulLavo/fregat/commit/9a4f59425ea0a5fa88a296d053cc6b5a28b2d3c0) - Improved full-document highlighting by deduplicating captures with a bounded capture-name map. Equal-span capture precedence, injected-language highlighting and range queries are preserved.

- [#1083](https://github.com/ShaulLavo/fregat/pull/1083) [`be5519a`](https://github.com/ShaulLavo/fregat/commit/be5519aa8240f92a0a3e238591b1453f3d1e6bde) - Improved complete syntax parsing speed while preserving bracket depths and missing-node diagnostics.

- [#1006](https://github.com/ShaulLavo/fregat/pull/1006) [`66c8e8a`](https://github.com/ShaulLavo/fregat/commit/66c8e8a6807ddf4b50ace5340449617cb2db1946) - Stop visible-range syntax diagnostic walks after the requested end when highlighting large files.

- [#1021](https://github.com/ShaulLavo/fregat/pull/1021) [`b035dc6`](https://github.com/ShaulLavo/fregat/commit/b035dc69d20bfa9b3cddd523d958b38d7b741d9e) - Paint bounded provisional syntax for large documents while complete analysis continues in cancellable worker slices. Replace provisional highlights when complete analysis arrives.
- Updated dependencies [[`14961f2`](https://github.com/ShaulLavo/fregat/commit/14961f2ec73d2f4d77fbeda18d5ab9a9ac2e5844), [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e), [`dc7cbcf`](https://github.com/ShaulLavo/fregat/commit/dc7cbcf53ca16c6f2a5a9ceebe92f4e9ec973f13), [`be29143`](https://github.com/ShaulLavo/fregat/commit/be291434dbf24dc53e2a93d3727685c445dd0896), [`0a40acf`](https://github.com/ShaulLavo/fregat/commit/0a40acfcea619490f086617466b60cff2f6a2dc3), [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e), [`b87998c`](https://github.com/ShaulLavo/fregat/commit/b87998cb5866e069eb5588aa5648b93d090fdb02), [`461b848`](https://github.com/ShaulLavo/fregat/commit/461b848c6caeab2f3bf31a5ba007680066f1bf94), [`665f08d`](https://github.com/ShaulLavo/fregat/commit/665f08d283bb0a5a98dca4f9dbaf0c06033c5c3b), [`60b056a`](https://github.com/ShaulLavo/fregat/commit/60b056a2750a4ac5f6f9c0411d35a6ede467a378), [`b035dc6`](https://github.com/ShaulLavo/fregat/commit/b035dc69d20bfa9b3cddd523d958b38d7b741d9e), [`f6e371c`](https://github.com/ShaulLavo/fregat/commit/f6e371c5b5722c9564db3f86e99c4086ff168693), [`3121607`](https://github.com/ShaulLavo/fregat/commit/31216072f9ec0bf4d203718507642ba1d77efa66), [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e), [`c05b4fd`](https://github.com/ShaulLavo/fregat/commit/c05b4fd700300756f704d2d5e009dc7bbcd4798f), [`b035dc6`](https://github.com/ShaulLavo/fregat/commit/b035dc69d20bfa9b3cddd523d958b38d7b741d9e)]:
  - @singapore-editor/core@0.2.7

## 0.2.6

### Patch Changes

- 5670c3d: Own source delivery and contribution lifetimes in document analysis. Use typed structural and highlighter operations with immutable worker reads, preserve exact pinned work, and reject partial diff sources before syntax preparation.
- Updated dependencies [5670c3d]
  - @singapore-editor/core@0.2.6

## 0.2.5

### Patch Changes

- Updated dependencies [832e149]
- Updated dependencies [fd035f2]
- Updated dependencies [51d2a71]
  - @singapore-editor/core@0.2.5

## 0.2.3

### Patch Changes

- 8cd7175: Expose current committed bytes and pages for the shared Tree-sitter and Markdown WASM runtime through the existing retention fence, with explicit uninitialized state and allocator-live bytes remaining unmeasured.
- Updated dependencies [9d726b3]
- Updated dependencies [33e949e]
- Updated dependencies [4e053fc]
- Updated dependencies [d297a23]
- Updated dependencies [5365760]
  - @singapore-editor/core@0.2.3

## 0.2.2

### Patch Changes

- ec18def: Release disposed runtime source epochs after worker cleanup acknowledges completion, keeping pending cleanup and newer source requests safe on a shared worker.
- 0a2cd77: Load URL grammars through fetch when a browser bundle runs with Node globals.
- 508fa33: Expose fenced Tree-sitter worker resource counts and public retention types. Count Shiki tokenizer storage directly during inspection.
- Updated dependencies [219bebd]
- Updated dependencies [8d4694a]
- Updated dependencies [0f6a1ed]
- Updated dependencies [dd900b4]
- Updated dependencies [2fc90ad]
- Updated dependencies [7f18c08]
- Updated dependencies [508fa33]
  - @singapore-editor/core@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [8bd0e75]
  - @singapore-editor/core@0.2.1
