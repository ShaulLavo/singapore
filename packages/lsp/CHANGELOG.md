# @singapore-editor/lsp

## 0.2.20

### Patch Changes

- Updated dependencies [dd46c56]
- Updated dependencies [c05c90a]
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
