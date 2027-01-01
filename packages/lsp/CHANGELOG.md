# @singapore-editor/lsp

## 0.2.25

### Patch Changes

- Updated dependencies [bc6b78f]
  - @singapore-editor/dom@0.2.27
  - @singapore-editor/core@0.2.23
  - @singapore-editor/plugin-ui@0.2.27

## 0.2.24

### Patch Changes

- Updated dependencies [fb70a53]
  - @singapore-editor/core@0.2.22
  - @singapore-editor/dom@0.2.26
  - @singapore-editor/plugin-ui@0.2.26

## 0.2.23

### Patch Changes

- Updated dependencies [a8e2e6c]
- Updated dependencies [6c05810]
  - @singapore-editor/dom@0.2.25
  - @singapore-editor/core@0.2.21
  - @singapore-editor/plugin-ui@0.2.25

## 0.2.22

### Patch Changes

- Updated dependencies [21a1b14]
- Updated dependencies [f62fe04]
  - @singapore-editor/dom@0.2.24
  - @singapore-editor/plugin-ui@0.2.24

## 0.2.21

### Patch Changes

- Updated dependencies [242c71f]
  - @singapore-editor/dom@0.2.23
  - @singapore-editor/plugin-ui@0.2.23

## 0.2.20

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

- 585781c: Pass `document.lineStarts` directly to `decodeSemanticTokens` to decode a range without building an array of offsets for the whole file. Existing arrays still work.
- 1509c8b: Refresh diagnostics in other open files when you edit or close a dependency. This works with servers that declare inter-file dependencies and leave refreshes to the client.
- 05ee72a: Ctrl-click and Command-click in TypeScript and JavaScript now skip keywords such as `export`, `function`, `interface`, and `return` when TypeScript points them at the enclosing declaration. Property names and recursive calls still link to their definitions. The TypeScript 6 worker now returns definition links when the client requests them.
- 5670289: Catch `LspRequestTimeoutError` and read its `method` to identify a timed-out request. The client now asks the server to cancel expired work and ignores replies that arrive during cancellation.
- 2aadaee: If a worker constructor throws, every caller waiting for that pooled language server now receives the startup error. A queued loading update can no longer hide the failure. The next caller can start a fresh connection.
- 652d287: When two panes show the same file, switching tabs in one pane no longer discards a pending language server reply for the other pane.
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
  - @singapore-editor/plugin-ui@0.2.22

## 0.2.19

### Patch Changes

- Updated dependencies [fc51b93]
  - @singapore-editor/dom@0.2.21
  - @singapore-editor/plugin-ui@0.2.21

## 0.2.18

### Patch Changes

- Updated dependencies [99f7140]
  - @singapore-editor/dom@0.2.20
  - @singapore-editor/plugin-ui@0.2.20

## 0.2.17

### Patch Changes

- @singapore-editor/core@0.2.19
  - @singapore-editor/dom@0.2.19
  - @singapore-editor/plugin-ui@0.2.19

## 0.2.16

### Patch Changes

- Updated dependencies [8ad1c6f]
- Updated dependencies [56cfacb]
  - @singapore-editor/dom@0.2.18
  - @singapore-editor/core@0.2.18
  - @singapore-editor/plugin-ui@0.2.18

## 0.2.15

### Patch Changes

- 480088f: Update Singapore dependencies for the inline Markdown projection and shared Tree-sitter worker.
- Updated dependencies [480088f]
- Updated dependencies [480088f]
  - @singapore-editor/plugin-ui@0.2.17
  - @singapore-editor/core@0.2.17
  - @singapore-editor/dom@0.2.17

## 0.2.14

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

## 0.2.13

### Patch Changes

- a0f2b60: Prevent duplicate language servers during startup and teardown, and stop treating `file://host` URIs as local paths.

  - `LspConnection` and `LspConnectionPool` finish state updates and record retirement before calling host code such as `stop`, `close()`, `terminate()`, `createTransport`, or a status callback. Re-entrant `dispose()` or `acquire()` calls see settled state. If a host call throws during disposal, `LspConnection` reports it to `onError` and runs the remaining cleanup. If `onError` itself throws, every remaining disposal still runs and the first such error is rethrown afterwards.
  - A pooled connection that gives up leaves the pool before its `error` status is reported, so a borrower that retries from `onStatusChange` gets a new connection.
  - `createTransport` now receives an `AbortSignal` that aborts if the connection closes while the factory is still running. Because the factory may already own a server process, the next start for that key waits for the factory to settle and for any returned transport's `gone` promise. A factory that ignores the signal and never settles blocks later starts for its key.
  - `createWebSocketLspTransport` now takes a `signal` option. Aborting it before the socket opens, including while the socket is being constructed, closes the socket and rejects with the abort reason, or with the error `close()` threw. The built-in WebSocket factory passes the connection's signal, so a stalled handshake no longer blocks a replacement. The plugins' `webSocketTransportOptions` are typed as `LspWebSocketFactoryOptions`, which has no `signal`.
  - `fileUriToPath` returns `null` for host-only URIs such as `file://project`, so `sameFileUri('file://project', 'file:////project')` is `false`. `file:////project/a.ts` still maps to `//project/a.ts`.

## 0.2.12

### Patch Changes

- 6a3cf24: Connect language server processes over their standard streams.

  - `createStdioLspTransport` frames LSP messages for a host that holds the process, with limits on message size and pending input. The host must call `exited` once the process and everything it started are gone, also after the connection was closed.
  - `LspManagedTransport` gains an optional `gone` promise that settles when the server behind a transport is gone. `LspConnection` and `LspConnectionPool` wait for it before they start a replacement, so one workspace never has two servers running. `LspConnection.connect()` is now a no-op while the connection is connected or already starting.
  - The `stop` hook may be async. A throw is reported as the reason for the loss. A rejection is reported only if it has settled by the time `exited` reports the loss; a later one is observed and dropped.
  - `createLanguageServerAdapterPlugin` accepts `reconnect`, so a server process that exits is started again.
  - File URIs are escaped the way Node language servers escape them, diagnostics and definitions match a document however the server escaped its URI, and `pathToFileUri`, `fileUriToPath` and `sameFileUri` map POSIX paths exactly, without resolving `..` or collapsing slashes.

## 0.2.11

### Patch Changes

- Omit sourcemap `sourcesContent` in published builds.

## 0.2.10

### Patch Changes

- Keep deferred replies, queued notifications and send-error cleanup within their originating connection. Prevent old frames from reaching renewed transport subscriptions.

## 0.2.9

No changes in this release.

## 0.2.8

No changes in this release.

## 0.2.7

No changes in this release.

## 0.2.6

### Patch Changes

- 5670c3d: Synchronize language-server documents through their retained document contribution owner. Preserve scoped protocol versions, connection epochs, source-before-query ordering, URI transitions and final-peer retirement.

  Retire documents locally when their managed transport is already closing, preserving physical failures for source updates.

## 0.2.5

No changes in this release.

## 0.2.3

No changes in this release.

## 0.2.2

No changes in this release.

## 0.2.1

No changes in this release.
