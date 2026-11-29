# @singapore-editor/lsp-plugin

## 0.2.19

### Patch Changes

- Release together with core 0.2.16 so workspace dependencies and peer pins resolve to one editor runtime. Core can mark the snapshot written by a save as clean while later edits stay dirty.
- Updated dependencies
  - @singapore-editor/core@0.2.16
  - @singapore-editor/plugin-ui@0.2.16

## 0.2.18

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
  - @singapore-editor/lsp@0.2.14
  - @singapore-editor/plugin-ui@0.2.15

## 0.2.17

### Patch Changes

- Updated dependencies [9e610a1]
  - @singapore-editor/core@0.2.14
  - @singapore-editor/plugin-ui@0.2.14

## 0.2.16

### Patch Changes

- a0f2b60: Prevent duplicate language servers during startup and teardown, and stop treating `file://host` URIs as local paths.

  - `LspConnection` and `LspConnectionPool` finish state updates and record retirement before calling host code such as `stop`, `close()`, `terminate()`, `createTransport`, or a status callback. Re-entrant `dispose()` or `acquire()` calls see settled state. If a host call throws during disposal, `LspConnection` reports it to `onError` and runs the remaining cleanup. If `onError` itself throws, every remaining disposal still runs and the first such error is rethrown afterwards.
  - A pooled connection that gives up leaves the pool before its `error` status is reported, so a borrower that retries from `onStatusChange` gets a new connection.
  - `createTransport` now receives an `AbortSignal` that aborts if the connection closes while the factory is still running. Because the factory may already own a server process, the next start for that key waits for the factory to settle and for any returned transport's `gone` promise. A factory that ignores the signal and never settles blocks later starts for its key.
  - `createWebSocketLspTransport` now takes a `signal` option. Aborting it before the socket opens, including while the socket is being constructed, closes the socket and rejects with the abort reason, or with the error `close()` threw. The built-in WebSocket factory passes the connection's signal, so a stalled handshake no longer blocks a replacement. The plugins' `webSocketTransportOptions` are typed as `LspWebSocketFactoryOptions`, which has no `signal`.
  - `fileUriToPath` returns `null` for host-only URIs such as `file://project`, so `sameFileUri('file://project', 'file:////project')` is `false`. `file:////project/a.ts` still maps to `//project/a.ts`.

- Updated dependencies [a0f2b60]
  - @singapore-editor/lsp@0.2.13

## 0.2.15

### Patch Changes

- 6a3cf24: Connect language server processes over their standard streams.

  - `createStdioLspTransport` frames LSP messages for a host that holds the process, with limits on message size and pending input. The host must call `exited` once the process and everything it started are gone, also after the connection was closed.
  - `LspManagedTransport` gains an optional `gone` promise that settles when the server behind a transport is gone. `LspConnection` and `LspConnectionPool` wait for it before they start a replacement, so one workspace never has two servers running. `LspConnection.connect()` is now a no-op while the connection is connected or already starting.
  - The `stop` hook may be async. A throw is reported as the reason for the loss. A rejection is reported only if it has settled by the time `exited` reports the loss; a later one is observed and dropped.
  - `createLanguageServerAdapterPlugin` accepts `reconnect`, so a server process that exits is started again.
  - File URIs are escaped the way Node language servers escape them, diagnostics and definitions match a document however the server escaped its URI, and `pathToFileUri`, `fileUriToPath` and `sameFileUri` map POSIX paths exactly, without resolving `..` or collapsing slashes.

- Updated dependencies [6a3cf24]
  - @singapore-editor/lsp@0.2.12

## 0.2.14

### Patch Changes

- Omit sourcemap `sourcesContent` in published builds and update packed Singapore dependency versions for this release.

## 0.2.13

### Patch Changes

- Update packed Singapore dependency versions for this release.

## 0.2.12

### Patch Changes

- Update packed Singapore dependency versions for the core forward Delete fix.

## 0.2.11

### Patch Changes

- Refresh internal LSP dependency pins for the connection-lifetime fixes.

## 0.2.10

### Patch Changes

- Retire pending language-server actions when their editor view closes.
- Update internal package pins for the core audit fixes.

## 0.2.9

### Patch Changes

- Updated dependencies []:
  - @singapore-editor/core@0.2.9
  - @singapore-editor/lsp@0.2.9
  - @singapore-editor/plugin-ui@0.2.9

## 0.2.8

### Patch Changes

- Updated dependencies [[`01157ea`](https://github.com/ShaulLavo/fregat/commit/01157ea95298f194a8fa8e9f67a17fb6b3cab89d), [`2efacca`](https://github.com/ShaulLavo/fregat/commit/2efacca2529252417548ede3694d58f520c782bd), [`f88c132`](https://github.com/ShaulLavo/fregat/commit/f88c1329594cc6d6e1e64a711727e319c7709c88), [`eb6bbed`](https://github.com/ShaulLavo/fregat/commit/eb6bbed11023d2c59a281a5772bb649976bbf5a8), [`85cc87e`](https://github.com/ShaulLavo/fregat/commit/85cc87ed98a35c21ff430e757a75f2d2721604a8), [`0c1b7fb`](https://github.com/ShaulLavo/fregat/commit/0c1b7fb03285785082f4d7b62ce991fbd487dcf4), [`f0e5906`](https://github.com/ShaulLavo/fregat/commit/f0e59061c8d2b189d82f9bc8e52590ba98668da1), [`60d3c72`](https://github.com/ShaulLavo/fregat/commit/60d3c723c842180fd3fa3c6e8f8f7970f1330307), [`31010b1`](https://github.com/ShaulLavo/fregat/commit/31010b183be61ad044eb57438a58c91dd1c8de79), [`590379e`](https://github.com/ShaulLavo/fregat/commit/590379e72a231dc9cdca814c84a3eba64cedb1a6), [`2b9aeac`](https://github.com/ShaulLavo/fregat/commit/2b9aeaceb70c88c77ff0bc85b4bf3fbef3d52b9b), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`ad3b61f`](https://github.com/ShaulLavo/fregat/commit/ad3b61f41df9e3ce05d0a888fed2485ef77ff390), [`c254ada`](https://github.com/ShaulLavo/fregat/commit/c254ada9561d41b3696d41ec3e6dd599892bf079), [`5ca1d34`](https://github.com/ShaulLavo/fregat/commit/5ca1d349ab0ec22a1951cc3ba1048b028b7f8f5a), [`671416f`](https://github.com/ShaulLavo/fregat/commit/671416f1c1f3fd150b4bb797b915933ceb7f9cfb), [`9488cc4`](https://github.com/ShaulLavo/fregat/commit/9488cc4dba071e4e995de4cb3fd0485f6e8c510a), [`7b04e6e`](https://github.com/ShaulLavo/fregat/commit/7b04e6e32d054a9045ba5a7f9108cd0db354f56e), [`67c4603`](https://github.com/ShaulLavo/fregat/commit/67c4603448625f31c59175738df0eae89132c869)]:
  - @singapore-editor/core@0.2.8
  - @singapore-editor/plugin-ui@0.2.8
  - @singapore-editor/lsp@0.2.8

## 0.2.7

### Patch Changes

- Updated dependencies [[`14961f2`](https://github.com/ShaulLavo/fregat/commit/14961f2ec73d2f4d77fbeda18d5ab9a9ac2e5844), [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e), [`dc7cbcf`](https://github.com/ShaulLavo/fregat/commit/dc7cbcf53ca16c6f2a5a9ceebe92f4e9ec973f13), [`be29143`](https://github.com/ShaulLavo/fregat/commit/be291434dbf24dc53e2a93d3727685c445dd0896), [`0a40acf`](https://github.com/ShaulLavo/fregat/commit/0a40acfcea619490f086617466b60cff2f6a2dc3), [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e), [`b87998c`](https://github.com/ShaulLavo/fregat/commit/b87998cb5866e069eb5588aa5648b93d090fdb02), [`461b848`](https://github.com/ShaulLavo/fregat/commit/461b848c6caeab2f3bf31a5ba007680066f1bf94), [`665f08d`](https://github.com/ShaulLavo/fregat/commit/665f08d283bb0a5a98dca4f9dbaf0c06033c5c3b), [`60b056a`](https://github.com/ShaulLavo/fregat/commit/60b056a2750a4ac5f6f9c0411d35a6ede467a378), [`b035dc6`](https://github.com/ShaulLavo/fregat/commit/b035dc69d20bfa9b3cddd523d958b38d7b741d9e), [`f6e371c`](https://github.com/ShaulLavo/fregat/commit/f6e371c5b5722c9564db3f86e99c4086ff168693), [`3121607`](https://github.com/ShaulLavo/fregat/commit/31216072f9ec0bf4d203718507642ba1d77efa66), [`f389080`](https://github.com/ShaulLavo/fregat/commit/f389080aa2abcd039dba5eede0040b029180724e), [`c05b4fd`](https://github.com/ShaulLavo/fregat/commit/c05b4fd700300756f704d2d5e009dc7bbcd4798f), [`b035dc6`](https://github.com/ShaulLavo/fregat/commit/b035dc69d20bfa9b3cddd523d958b38d7b741d9e)]:
  - @singapore-editor/core@0.2.7
  - @singapore-editor/plugin-ui@0.2.7
  - @singapore-editor/lsp@0.2.7

## 0.2.6

### Patch Changes

- 5670c3d: Synchronize language-server documents through their retained document contribution owner. Preserve scoped protocol versions, connection epochs, source-before-query ordering, URI transitions and final-peer retirement.

  Retire documents locally when their managed transport is already closing, preserving physical failures for source updates.

- Updated dependencies [5670c3d]
- Updated dependencies [5670c3d]
  - @singapore-editor/core@0.2.6
  - @singapore-editor/lsp@0.2.6
  - @singapore-editor/plugin-ui@0.2.6

## 0.2.5

### Patch Changes

- Updated dependencies [832e149]
- Updated dependencies [fd035f2]
- Updated dependencies [51d2a71]
  - @singapore-editor/core@0.2.5
  - @singapore-editor/plugin-ui@0.2.5
  - @singapore-editor/lsp@0.2.5

## 0.2.3

### Patch Changes

- d297a23: Release the host's definition-link hover interest when its target clears, changes, navigates or the plugin is disposed.
- Updated dependencies [9d726b3]
- Updated dependencies [33e949e]
- Updated dependencies [4e053fc]
- Updated dependencies [d297a23]
- Updated dependencies [5365760]
  - @singapore-editor/core@0.2.3
  - @singapore-editor/plugin-ui@0.2.3
  - @singapore-editor/lsp@0.2.3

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
  - @singapore-editor/plugin-ui@0.2.2
  - @singapore-editor/lsp@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [8bd0e75]
  - @singapore-editor/core@0.2.1
  - @singapore-editor/plugin-ui@0.2.1
  - @singapore-editor/lsp@0.2.1
