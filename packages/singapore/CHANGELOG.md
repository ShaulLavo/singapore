# @singapore-editor/singapore

## 0.0.13

### Patch Changes

- Updated dependencies [bc6b78f]
  - @singapore-editor/dom@0.2.27
  - @singapore-editor/core@0.2.23
  - @singapore-editor/diff@0.2.28
  - @singapore-editor/find@0.2.27
  - @singapore-editor/gutters@0.2.27
  - @singapore-editor/markdown@0.2.28
  - @singapore-editor/plugin-ui@0.2.27
  - @singapore-editor/react@0.2.27
  - @singapore-editor/solid@0.2.27
  - @singapore-editor/tree-sitter@0.2.31

## 0.0.12

### Patch Changes

- Updated dependencies [fb70a53]
  - @singapore-editor/core@0.2.22
  - @singapore-editor/dom@0.2.26
  - @singapore-editor/find@0.2.26
  - @singapore-editor/markdown@0.2.27
  - @singapore-editor/diff@0.2.27
  - @singapore-editor/plugin-ui@0.2.26
  - @singapore-editor/react@0.2.26
  - @singapore-editor/solid@0.2.26
  - @singapore-editor/tree-sitter@0.2.30
  - @singapore-editor/gutters@0.2.26

## 0.0.11

### Patch Changes

- Updated dependencies [a8e2e6c]
- Updated dependencies [6c05810]
  - @singapore-editor/dom@0.2.25
  - @singapore-editor/core@0.2.21
  - @singapore-editor/diff@0.2.26
  - @singapore-editor/find@0.2.25
  - @singapore-editor/gutters@0.2.25
  - @singapore-editor/markdown@0.2.26
  - @singapore-editor/plugin-ui@0.2.25
  - @singapore-editor/react@0.2.25
  - @singapore-editor/solid@0.2.25
  - @singapore-editor/tree-sitter@0.2.29

## 0.0.10

### Patch Changes

- Updated dependencies [21a1b14]
- Updated dependencies [f62fe04]
  - @singapore-editor/dom@0.2.24
  - @singapore-editor/diff@0.2.25
  - @singapore-editor/find@0.2.24
  - @singapore-editor/gutters@0.2.24
  - @singapore-editor/markdown@0.2.25
  - @singapore-editor/plugin-ui@0.2.24
  - @singapore-editor/react@0.2.24
  - @singapore-editor/solid@0.2.24
  - @singapore-editor/tree-sitter@0.2.28

## 0.0.9

### Patch Changes

- Updated dependencies [242c71f]
  - @singapore-editor/dom@0.2.23
  - @singapore-editor/diff@0.2.24
  - @singapore-editor/find@0.2.23
  - @singapore-editor/gutters@0.2.23
  - @singapore-editor/markdown@0.2.24
  - @singapore-editor/plugin-ui@0.2.23
  - @singapore-editor/react@0.2.23
  - @singapore-editor/solid@0.2.23
  - @singapore-editor/tree-sitter@0.2.27

## 0.0.8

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

- 94e623d: Empty editors and composers accept the first keystroke, paste or IME commit without an initial `setText('')` call. You can undo that edit. Syntax and language services receive the first real text when it arrives.

  Registering an edit author explicitly opens the buffer it owns. The first controlled value and later typing keep that registration until the document is replaced.

  Calling `clear()` returns to an empty input. Clearing or replacing the document cancels pending drags and composition edits. Calling `detachSession()` leaves the last snapshot in place with editing disabled. Solid restores the document before applying the selection on remount.

  React and Solid wait for a pending document before applying controlled selections. Each new document receives its own selection even when the offsets match the previous document. Controlled text updates also move the painted caret to its new offset without disturbing a selection elsewhere on the page.

  Solid applies settings before a new document and its selection, regardless of the order of updates in a batch. Browser-only document accessors stay lazy during server rendering. Both bindings apply the latest pending controls after a composition completes.

  Replacing a document cancels any selection waiting for that composition. Rendering the same range again leaves the new caret alone, including when a subscription creates a fresh object. To select the same range explicitly, call `editor.setSelection(anchor, head)`.

- bc331ac: Markdown Preview now renders a read-only article. Use Source, Reveal or Visual for writing. Supply new content with `setText`, `syncText` or a shared buffer. The plugin and Markdown preset accept stream state, code highlighting and image resolution options. Images require explicit approval.

  DOM plugins can mount a content view, observe `rowsSuspended` and opt into automatic suspension with `requiresRows`. View contributions can use `getRowTopForOffset` to locate an offscreen source row without moving the caret or scrolling. Tree-sitter exposes a revision-bound Markdown presentation reader.

- 0ba3497: Use `mode: 'visual'` to edit formatted Markdown with markers hidden at the selection. The plugin and the `markdownEditor` preset now accept this mode in TypeScript. The default stays `reveal`, and `preview` stays read-only.
- 12fdc4c: Reduce work during typing, startup and scrolling in the browser editor. Share unchanged display rows across edits, skip line bodies when computing indentation folds and keep unused syntax providers out of plain builds. Store newline offsets in compact pages for large immutable text.

  Start loading the active syntax provider while building the buffer. Send the bounded opening prefix to the syntax worker before transferring a large document in parts. Complete analysis still uses the full revision.

- Updated dependencies [c05c90a]
- Updated dependencies [25ab86e]
- Updated dependencies [bf5544c]
- Updated dependencies [77f9f2d]
- Updated dependencies [cbea92c]
- Updated dependencies [94e623d]
- Updated dependencies [82adc98]
- Updated dependencies [66cdb70]
- Updated dependencies [bc331ac]
- Updated dependencies [0ba3497]
- Updated dependencies [12fdc4c]
- Updated dependencies [dd46c56]
- Updated dependencies [c05c90a]
- Updated dependencies [9dca05e]
- Updated dependencies [7b73c62]
- Updated dependencies [c75e8b2]
  - @singapore-editor/tree-sitter@0.2.26
  - @singapore-editor/core@0.2.20
  - @singapore-editor/diff@0.2.23
  - @singapore-editor/dom@0.2.22
  - @singapore-editor/markdown@0.2.23
  - @singapore-editor/plugin-ui@0.2.22
  - @singapore-editor/gutters@0.2.22
  - @singapore-editor/find@0.2.22
  - @singapore-editor/react@0.2.22
  - @singapore-editor/solid@0.2.22

## 0.0.7

### Patch Changes

- Updated dependencies [fc51b93]
  - @singapore-editor/dom@0.2.21
  - @singapore-editor/diff@0.2.22
  - @singapore-editor/find@0.2.21
  - @singapore-editor/gutters@0.2.21
  - @singapore-editor/markdown@0.2.22
  - @singapore-editor/plugin-ui@0.2.21
  - @singapore-editor/react@0.2.21
  - @singapore-editor/solid@0.2.21
  - @singapore-editor/tree-sitter@0.2.25

## 0.0.6

### Patch Changes

- Updated dependencies [99f7140]
  - @singapore-editor/dom@0.2.20
  - @singapore-editor/diff@0.2.21
  - @singapore-editor/find@0.2.20
  - @singapore-editor/gutters@0.2.20
  - @singapore-editor/markdown@0.2.21
  - @singapore-editor/plugin-ui@0.2.20
  - @singapore-editor/react@0.2.20
  - @singapore-editor/solid@0.2.20
  - @singapore-editor/tree-sitter@0.2.24

## 0.0.5

### Patch Changes

- @singapore-editor/core@0.2.19
  - @singapore-editor/dom@0.2.19
  - @singapore-editor/diff@0.2.20
  - @singapore-editor/find@0.2.19
  - @singapore-editor/markdown@0.2.20
  - @singapore-editor/plugin-ui@0.2.19
  - @singapore-editor/react@0.2.19
  - @singapore-editor/solid@0.2.19
  - @singapore-editor/tree-sitter@0.2.23
  - @singapore-editor/gutters@0.2.19

## 0.0.4

### Patch Changes

- Updated dependencies [8ad1c6f]
- Updated dependencies [56cfacb]
  - @singapore-editor/dom@0.2.18
  - @singapore-editor/core@0.2.18
  - @singapore-editor/diff@0.2.19
  - @singapore-editor/find@0.2.18
  - @singapore-editor/gutters@0.2.18
  - @singapore-editor/markdown@0.2.19
  - @singapore-editor/plugin-ui@0.2.18
  - @singapore-editor/react@0.2.18
  - @singapore-editor/solid@0.2.18
  - @singapore-editor/tree-sitter@0.2.22

## 0.0.3

### Patch Changes

- Updated dependencies [bd83100]
- Updated dependencies [07ee793]
- Updated dependencies [07ee793]
  - @singapore-editor/diff@0.2.18
  - @singapore-editor/markdown@0.2.18
  - @singapore-editor/tree-sitter@0.2.21

## 0.0.2

### Patch Changes

- 480088f: Render bold, italic, struck-through, and code spans in the Markdown editor while keeping their source editable. Markdown shares the active Tree-sitter worker, and inline replacement providers can compose on the same document.
- Updated dependencies [480088f]
- Updated dependencies [480088f]
  - @singapore-editor/diff@0.2.17
  - @singapore-editor/find@0.2.17
  - @singapore-editor/gutters@0.2.17
  - @singapore-editor/plugin-ui@0.2.17
  - @singapore-editor/react@0.2.17
  - @singapore-editor/solid@0.2.17
  - @singapore-editor/core@0.2.17
  - @singapore-editor/dom@0.2.17
  - @singapore-editor/markdown@0.2.17
  - @singapore-editor/tree-sitter@0.2.20
