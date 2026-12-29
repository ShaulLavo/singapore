---
'@singapore-editor/core': patch
'@singapore-editor/tree-sitter': patch
'@singapore-editor/minimap': patch
'@singapore-editor/markdown': patch
'@singapore-editor/highlighting': patch
'@singapore-editor/typescript-lsp': patch
'@singapore-editor/lsp': patch
'@singapore-editor/plugin-ui': patch
'@singapore-editor/spellcheck': patch
'@singapore-editor/scope-lines': patch
'@singapore-editor/dom': patch
'@singapore-editor/singapore': patch
'@singapore-editor/gutters': patch
'@singapore-editor/find': patch
'@singapore-editor/tree-sitter-languages': patch
'@singapore-editor/diff': patch
'@singapore-editor/react': patch
'@singapore-editor/solid': patch
---

**Breaking change.** Import `Editor` and `EditorPlugin` from the root DOM or Singapore package. The experimental `/base` exports have been removed. Both roots use the same constructor, plugin type and settings. Pass a borrowed session to `editor.attachSession(session)`.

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
