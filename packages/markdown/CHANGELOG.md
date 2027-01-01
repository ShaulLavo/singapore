# @singapore-editor/markdown

## 0.2.28

### Patch Changes

- Updated dependencies [bc6b78f]
  - @singapore-editor/dom@0.2.27
  - @singapore-editor/core@0.2.23
  - @singapore-editor/tree-sitter@0.2.31

## 0.2.27

### Patch Changes

- fb70a53: Keep carets, selections and tracked ranges on their own text when text next to them is deleted, so typing and Replace All in a selection no longer reach text that was typed later.

  `EditorTrackedRanges` has a `dispose()` method for the owner that replaces a set of ranges.

- Updated dependencies [fb70a53]
  - @singapore-editor/core@0.2.22
  - @singapore-editor/dom@0.2.26
  - @singapore-editor/tree-sitter@0.2.30

## 0.2.26

### Patch Changes

- Updated dependencies [a8e2e6c]
- Updated dependencies [6c05810]
  - @singapore-editor/dom@0.2.25
  - @singapore-editor/core@0.2.21
  - @singapore-editor/tree-sitter@0.2.29

## 0.2.25

### Patch Changes

- Updated dependencies [21a1b14]
- Updated dependencies [f62fe04]
  - @singapore-editor/dom@0.2.24
  - @singapore-editor/tree-sitter@0.2.28

## 0.2.24

### Patch Changes

- Updated dependencies [242c71f]
  - @singapore-editor/dom@0.2.23
  - @singapore-editor/tree-sitter@0.2.27

## 0.2.23

### Patch Changes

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

- 66cdb70: Add optional synchronous highlighting for JavaScript, JSX, TypeScript, TSX, Rust, Python, C, C++, Zig, Go, Java, C#, CSS, JSON and JSONC. Use `createLexicalPlugin()` alone or `createLexicalPlugin({ mode: 'preview' })` alongside Tree-sitter or Shiki. Import selected languages from `@singapore-editor/lexical/languages` for smaller bundles or pass `lexicalSource(language)` to `syntaxHighlighting` on the same editor.

  Import `createVscodeLexicalTheme` from `@singapore-editor/lexical/vscode` to use the same VS Code token rules for synchronous snippets, the standalone plugin and the preview before Tree-sitter.

  Allow standalone highlighting on read-only diffs and preview colors while a split diff waits for its original syntax. Supply `viewportHighlight: { languageId, filename }` to color excerpts independently of the document parser. Use `editor.releaseHostTokens()` to return coloring to installed plugins without replacing the text. Markdown previews can supply `previewCode` to color fenced code until `highlightCode` answers. Repainting syntax spans now preserves the focused textarea's caret.

- bc331ac: Markdown Preview now renders a read-only article. Use Source, Reveal or Visual for writing. Supply new content with `setText`, `syncText` or a shared buffer. The plugin and Markdown preset accept stream state, code highlighting and image resolution options. Images require explicit approval.

  DOM plugins can mount a content view, observe `rowsSuspended` and opt into automatic suspension with `requiresRows`. View contributions can use `getRowTopForOffset` to locate an offscreen source row without moving the caret or scrolling. Tree-sitter exposes a revision-bound Markdown presentation reader.

- 0ba3497: Use `mode: 'visual'` to edit formatted Markdown with markers hidden at the selection. The plugin and the `markdownEditor` preset now accept this mode in TypeScript. The default stays `reveal`, and `preview` stays read-only.
- c75e8b2: Show Markdown fences as typed when a new `*`, `_`, `~` or backtick joins them, so the caret does not skip a column before the next parse.
- Updated dependencies [c05c90a]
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
  - @singapore-editor/tree-sitter@0.2.26
  - @singapore-editor/core@0.2.20
  - @singapore-editor/dom@0.2.22

## 0.2.22

### Patch Changes

- Updated dependencies [fc51b93]
  - @singapore-editor/dom@0.2.21
  - @singapore-editor/tree-sitter@0.2.25

## 0.2.21

### Patch Changes

- Updated dependencies [99f7140]
  - @singapore-editor/dom@0.2.20
  - @singapore-editor/tree-sitter@0.2.24

## 0.2.20

### Patch Changes

- @singapore-editor/core@0.2.19
  - @singapore-editor/dom@0.2.19
  - @singapore-editor/tree-sitter@0.2.23

## 0.2.19

### Patch Changes

- Updated dependencies [8ad1c6f]
- Updated dependencies [56cfacb]
  - @singapore-editor/dom@0.2.18
  - @singapore-editor/core@0.2.18
  - @singapore-editor/tree-sitter@0.2.22

## 0.2.18

### Patch Changes

- 07ee793: Remove the deprecated `createMarkdownPreviewPlugin`, `MarkdownPreviewPluginOptions`, and `createMarkdownAuthoringPlugin` exports in favor of `createMarkdownPlugin`.
- Updated dependencies [07ee793]
  - @singapore-editor/tree-sitter@0.2.21

## 0.2.17

### Patch Changes

- 480088f: Render bold, italic, struck-through, and code spans in the Markdown editor while keeping their source editable. Markdown shares the active Tree-sitter worker, and inline replacement providers can compose on the same document.
- Updated dependencies [480088f]
  - @singapore-editor/core@0.2.17
  - @singapore-editor/dom@0.2.17
  - @singapore-editor/tree-sitter@0.2.20

## 0.2.16

### Patch Changes

- Release together with core 0.2.16 so workspace dependencies and peer pins resolve to one editor runtime. Core can mark the snapshot written by a save as clean while later edits stay dirty.
- Updated dependencies
  - @singapore-editor/core@0.2.16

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

- Updated dependencies
  - @singapore-editor/core@0.2.15

## 0.2.14

### Patch Changes

- Updated dependencies [9e610a1]
  - @singapore-editor/core@0.2.14

## 0.2.13

### Patch Changes

- Omit sourcemap `sourcesContent` in published builds and update packed Singapore dependency versions for this release.

## 0.2.12

### Patch Changes

- Expose document headings for content-height editor layout.

## 0.2.11

### Patch Changes

- Update packed Singapore dependency versions for the core forward Delete fix.

## 0.2.10

### Patch Changes

- Update internal package pins for the core audit fixes.

## 0.2.9

### Patch Changes

- Updated dependencies []:
  - @singapore-editor/core@0.2.9

## 0.2.8

### Patch Changes

- [#1195](https://github.com/ShaulLavo/fregat/pull/1195) [`1192988`](https://github.com/ShaulLavo/fregat/commit/1192988c39158d26ee50bc2747cea108557b8c96) - Improved `markdownInlineReplacements` to return a mutable array owned by the caller, allowing results to be sorted or reversed in place. Each call creates a separate array.

- [#1135](https://github.com/ShaulLavo/fregat/pull/1135) [`f7c56fb`](https://github.com/ShaulLavo/fregat/commit/f7c56fb377185bf22f990e58ae84f60e8105ec37) - Improved preview construction in `createMarkdownPreviewPlugin` for Markdown documents with many links, preserving formatted labels, destinations and wrapped fragments.

- [#1217](https://github.com/ShaulLavo/fregat/pull/1217) [`590379e`](https://github.com/ShaulLavo/fregat/commit/590379e72a231dc9cdca814c84a3eba64cedb1a6) - Added `Editor.captureSnapshot({ scope: 'document' })` and the `@singapore-editor/core/paint` entry to capture complete content-layout documents and replay their text, styles, links and gutters at a new width. Unsupported preview content returns an explicit refusal.

  Added stable heading anchors to Markdown preview and preserved heading names and anchors in document paint.

- [#1123](https://github.com/ShaulLavo/fregat/pull/1123) [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390) - Fixed long Markdown link labels overflowing wrapped editors. Each displayed fragment keeps the link's destination and keyboard commands, and revealing the Markdown source keeps it inside the wrapping width.
- Updated dependencies [[`01157ea`](https://github.com/ShaulLavo/fregat/commit/01157ea95298f194a8fa8e9f67a17fb6b3cab89d), [`2efacca`](https://github.com/ShaulLavo/fregat/commit/2efacca2529252417548ede3694d58f520c782bd), [`f88c132`](https://github.com/ShaulLavo/fregat/commit/f88c1329594cc6d6e1e64a711727e319c7709c88), [`eb6bbed`](https://github.com/ShaulLavo/fregat/commit/eb6bbed11023d2c59a281a5772bb649976bbf5a8), [`85cc87e`](https://github.com/ShaulLavo/fregat/commit/85cc87ed98a35c21ff430e757a75f2d2721604a8), [`0c1b7fb`](https://github.com/ShaulLavo/fregat/commit/0c1b7fb03285785082f4d7b62ce991fbd487dcf4), [`f0e5906`](https://github.com/ShaulLavo/fregat/commit/f0e59061c8d2b189d82f9bc8e52590ba98668da1), [`60d3c72`](https://github.com/ShaulLavo/fregat/commit/60d3c723c842180fd3fa3c6e8f8f7970f1330307), [`31010b1`](https://github.com/ShaulLavo/fregat/commit/31010b183be61ad044eb57438a58c91dd1c8de79), [`590379e`](https://github.com/ShaulLavo/fregat/commit/590379e72a231dc9cdca814c84a3eba64cedb1a6), [`2b9aeac`](https://github.com/ShaulLavo/fregat/commit/2b9aeaceb70c88c77ff0bc85b4bf3fbef3d52b9b), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`c254ada`](https://github.com/ShaulLavo/fregat/commit/c254ada9561d41b3696d41ec3e6dd599892bf079), [`5ca1d34`](https://github.com/ShaulLavo/fregat/commit/5ca1d349ab0ec22a1951cc3ba1048b028b7f8f5a), [`671416f`](https://github.com/ShaulLavo/fregat/commit/671416f1c1f3fd150b4bb797b915933ceb7f9cfb), [`9488cc4`](https://github.com/ShaulLavo/fregat/commit/9488cc4dba071e4e995de4cb3fd0485f6e8c510a), [`7b04e6e`](https://github.com/ShaulLavo/fregat/commit/7b04e6e32d054a9045ba5a7f9108cd0db354f56e), [`67c4603`](https://github.com/ShaulLavo/fregat/commit/67c4603448625f31c59175738df0eae89132c869)]:
  - @singapore-editor/core@0.2.8

## 0.2.7

### Patch Changes

- [#1086](https://github.com/ShaulLavo/fregat/pull/1086) [`dc7cbcf`](https://github.com/ShaulLavo/fregat/commit/dc7cbcf53ca16c6f2a5a9ceebe92f4e9ec973f13) - Improved syntax queries by reading only the source range requested by each predicate and reusing node text within a query. Parser reads keep their existing chunking and Unicode handling. Fixed standalone installations so Markdown shares the host parser runtime with both isolated and hoisted dependencies.

- [#1045](https://github.com/ShaulLavo/fregat/pull/1045) [`1e9b03b`](https://github.com/ShaulLavo/fregat/commit/1e9b03b031cbd15397736b0b6cace282839a70cd) - Expose parsed Markdown headings with their levels in live preview, alongside rendered links. Clear heading semantics when rows are recycled or preview is removed.
- Updated dependencies [[`14961f2`](https://github.com/ShaulLavo/fregat/commit/14961f2ec73d2f4d77fbeda18d5ab9a9ac2e5844), [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e), [`dc7cbcf`](https://github.com/ShaulLavo/fregat/commit/dc7cbcf53ca16c6f2a5a9ceebe92f4e9ec973f13), [`be29143`](https://github.com/ShaulLavo/fregat/commit/be291434dbf24dc53e2a93d3727685c445dd0896), [`0a40acf`](https://github.com/ShaulLavo/fregat/commit/0a40acfcea619490f086617466b60cff2f6a2dc3), [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e), [`b87998c`](https://github.com/ShaulLavo/fregat/commit/b87998cb5866e069eb5588aa5648b93d090fdb02), [`461b848`](https://github.com/ShaulLavo/fregat/commit/461b848c6caeab2f3bf31a5ba007680066f1bf94), [`665f08d`](https://github.com/ShaulLavo/fregat/commit/665f08d283bb0a5a98dca4f9dbaf0c06033c5c3b), [`60b056a`](https://github.com/ShaulLavo/fregat/commit/60b056a2750a4ac5f6f9c0411d35a6ede467a378), [`b035dc6`](https://github.com/ShaulLavo/fregat/commit/b035dc69d20bfa9b3cddd523d958b38d7b741d9e), [`f6e371c`](https://github.com/ShaulLavo/fregat/commit/f6e371c5b5722c9564db3f86e99c4086ff168693), [`3121607`](https://github.com/ShaulLavo/fregat/commit/31216072f9ec0bf4d203718507642ba1d77efa66), [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e), [`c05b4fd`](https://github.com/ShaulLavo/fregat/commit/c05b4fd700300756f704d2d5e009dc7bbcd4798f), [`b035dc6`](https://github.com/ShaulLavo/fregat/commit/b035dc69d20bfa9b3cddd523d958b38d7b741d9e)]:
  - @singapore-editor/core@0.2.7

## 0.2.6

### Patch Changes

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

- Updated dependencies [9d726b3]
- Updated dependencies [33e949e]
- Updated dependencies [4e053fc]
- Updated dependencies [d297a23]
- Updated dependencies [5365760]
  - @singapore-editor/core@0.2.3

## 0.2.2

### Patch Changes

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
