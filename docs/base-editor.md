# Start with one editor

The checkout has one browser editor. Both `@singapore-editor/singapore` and
`@singapore-editor/dom` export the same constructor and plugin type. For an app,
start with the umbrella import. Give the host a height and mount it on the client.
The browser entry loads the stylesheet.

```ts
import { Editor } from '@singapore-editor/singapore'

const host = document.getElementById('editor')!
const editor = new Editor(host, { wordWrap: true })
editor.setText('function greet() {\n  return "hello"\n}\n')
```

These examples use the [workspace build](development.md#set-up). The
[repository README](../README.md) also has a quick start for npm version 0.0.7.

For a blank editor, `new Editor(host)` is enough. The first keystroke, paste or
IME commit creates the first undo entry. You can also load text first with
`defaultText` or `setText`. A named document is optional.

Setting `readOnly: true` while someone is composing a word with an input
method cancels the unfinished word. For autosave, listen to `onTextChange`
and leave the editor editable. Use `readOnly` when the view really needs to
stop accepting input.

## Pick plugins

Options control built-in behavior. Plugins add capabilities. `basicSetup` is an
array of `lineNumbers()`, `folding()` and `multiCursor()`. Install it directly,
group it with another plugin, or copy the three calls and edit the list.

```ts
import { Editor, basicSetup } from '@singapore-editor/singapore'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

const editor = new Editor(document.getElementById('editor')!, {
  wordWrap: true,
  plugins: [basicSetup, typescript()],
  defaultText: 'const answer: number = 42',
})
```

`multiCursor()` enables Alt-click, rectangular selection, adjacent carets and
occurrence commands. Programmatic `setSelections` works on a bare editor.
Use `folding({ gutter: false })` for folding commands without gutter controls.

## Update a mounted editor

```ts
import { Editor, lineNumbers } from '@singapore-editor/singapore'
import { find } from '@singapore-editor/find'

const editor = new Editor(document.getElementById('editor')!, { plugins: [lineNumbers()] })
const search = editor.add(find())
editor.update({ fontSize: 16, wordWrap: true })
editor.update({ plugins: [] })
search.dispose()
```

The first update keeps the gutter and Find. The second removes the gutter. The
last call releases Find. Each operation preserves the text and undo history.
Use `editor.inspect('fontSize')` to see the requested size, its source and the
effective size. `editor.inspect().diagnostics` lists active setup problems.

Use `update` to change the configuration your app owns. For a separate owner,
keep the handle from `add`. Calling `replace([])` on a handle turns its group
off. Calling `replace([find(), lineNumbers()])` on the same handle brings it
back. Calling `dispose()` releases that owner permanently. A plugin that another
group still needs stays active.

| Removed call                  | Replacement                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| `editor.reconfigure(options)` | `editor.update(patch)`. Set an unwanted setting to `undefined` to reset it.            |
| `editor.setPlugins(list)`     | `editor.update({ plugins: list })`                                                     |
| `editor.addPlugin(plugin)`    | `const tools = editor.add(plugin)`                                                     |
| `editor.removePlugin(plugin)` | `tools.dispose()` for that registration or pass a list without the plugin to `update`. |

For a complete code, Markdown, diff or composer setup, see the
[copyable presets](../packages/singapore/README.md#use-a-preset-or-add-a-plugin).

### Use a plugin from a toolbar

The [Find plugin](../packages/find/README.md#api-highlights) supplies its own
controls. Import `find` once, install `find()` in the list and read
`editor.get(find)` in your button handler. A missing plugin returns `null`.
Removing the last installation also disconnects its old controls.

| Former editor methods         | Calls on a mounted editor                                          |
| ----------------------------- | ------------------------------------------------------------------ |
| `openFind`, `openFindReplace` | `editor.get(find)?.open()`, `editor.get(find)?.openReplace()`      |
| `closeFind`                   | `editor.get(find)?.close()`                                        |
| `findNext`, `findPrevious`    | `editor.get(find)?.next()`, `editor.get(find)?.previous()`         |
| `replaceOne`, `replaceAll`    | `editor.get(find)?.replaceOne()`, `editor.get(find)?.replaceAll()` |
| `selectAllMatches`            | `editor.get(find)?.selectAllMatches()`                             |

Use `controller.getEditor()?.get(find)?.open()` in React and
`controller.editor()?.get(find)?.open()` in Solid. In both bindings,
`controller.commands.dispatchCommand('find')` toggles the widget.
Other typed capabilities use `editor.get(token)` in place of `getFeature`.

### Updating display settings

Pass the same keys to the constructor and `editor.update`. Each patch changes
only the keys it contains. An explicit `undefined` resets a setting.

| Removed calls                                                | Replacement                                                                                        |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `setFontFamily`, `setFontSize`, `setLineHeight`, `setRowGap` | `editor.update({ fontFamily, fontSize, lineHeight, rowGap })`                                      |
| `setTheme`                                                   | `editor.update({ theme })`                                                                         |
| `setGutterScroll`, `setGutterLeadingInset`                   | `editor.update({ gutterScroll, gutterLeadingInset })`                                              |
| `setHeight`                                                  | `editor.update({ height, maxHeight })`                                                             |
| `setScrollMode`                                              | Use `height: 'content'` for content sizing or `height: 'container'` for scrolling in a fixed host. |
| `setWordWrap`, `setWordWrapBreak`                            | `editor.update({ wordWrap, wordWrapBreak })`                                                       |
| `setTabSize`, `setDetectIndentation`, `setTabMovesFocus`     | `editor.update({ tabSize, detectIndentation, tabMovesFocus })`                                     |
| `setHiddenCharacters`, `setSuspiciousCharacters`             | `editor.update({ hiddenCharacters, suspiciousCharacters })`                                        |

Read the resulting behavior with `editor.isWordWrapEnabled()` and
`editor.isTabMovesFocusEnabled()`. To change only the height cap, call
`editor.update({ maxHeight: 240 })`. To remove it, pass `{ maxHeight: undefined }`.

## Add syntax colors

A language plugin such as `typescript()` supplies a grammar. If an application
already owns a highlighting service, it can also ask for colors on mounted text.

For immediate colors without a worker, install the [lexical plugin](../packages/lexical/README.md).
To use a single scanner through the asynchronous highlighting interface, provide a
source factory. Each view owns its cache.

```ts
import { Editor, syntaxHighlighting } from '@singapore-editor/singapore'
import { lexicalSource, rust } from '@singapore-editor/lexical/languages'

const editor = new Editor(document.getElementById('editor')!, {
  plugins: [syntaxHighlighting(lexicalSource(rust))],
})
editor.setText('fn main() {}')
```

Install `@singapore-editor/highlighting` to share the Tree-sitter worker instead.

```ts
import { Editor, syntaxHighlighting } from '@singapore-editor/singapore'
import { createHighlightingService } from '@singapore-editor/highlighting'

const service = createHighlightingService()
const colors = syntaxHighlighting({ service, language: 'typescript' })
const editor = new Editor(document.getElementById('editor')!, { plugins: [colors] })
editor.setText('const answer: number = 42')
```

Dispose the editor first and call `await service.dispose()` after its last borrower
closes. The service receives one snippet per contiguous group of mounted text.
A fold can split a multiline string or comment. Use a document grammar when
colors depend on the entire file.

The service paints only its configured language. Switching to another language
or calling `editor.setLanguage(null)` cancels pending work and clears those colors.
Switching back highlights the mounted text again.

To use a custom source, pass `syntaxHighlighting(view => source)`. The source's
`highlight({ snapshot, ranges, signal })` returns a promise of tokens with absolute
UTF-16 offsets. The plugin aborts superseded requests, ignores late replies and
calls `source.dispose?.()` on removal. Provide `onError` to handle rejected requests.

## Edit and save

Use `insertText` to type at each selection, `edit` for a range or batch, and
`replaceText` for an undoable replacement. `setText` opens unrelated text and
uses the editor's default document mode unless the new text specifies its own.
`syncText` applies a host value to an existing buffer without adding undo history.

For small drafts, `onTextChange(text)` sends a string once per local edit batch.
For larger files, use `getTextSnapshot().readRange(from, to)` for bounded reads
and `getText()` once at save time. `onStateChange(state, change)` also reports
selection and view state. `onDidTransaction` exposes individual transactions.

The first range you pass to `editor.setSelections(ranges)` is primary.
`editor.getSelections()`, plugin view snapshots and `selectionInput` all put it
first, followed by the other ranges in document order. Native input and IME
composition follow the primary caret. When you extend a column selection, the
moving caret is primary. `clearSecondarySelections` keeps that caret.
Pass the primary range first in `editor.edit(edits, { selections })` too. Those
offsets refer to the text after the edits.

## Share a buffer

```ts
import { Editor } from '@singapore-editor/singapore'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'

const buffer = createEditorTextBuffer('shared')
const left = new Editor(document.getElementById('left')!)
const right = new Editor(document.getElementById('right')!, { readOnly: true })
left.attachSession(createEditorBufferSession(buffer))
right.attachSession(createEditorBufferSession(buffer))
left.replaceText('shared draft')
```

Both views see the text and have separate selections. A read-only view still sees
edits from its peer. Only the editor initiating a local edit emits `onTextChange`,
even when both editors attach the same session object. A host `syncText` update
reaches both views without triggering either text callback. Dispose each editor
when its host goes away.

In React and Solid, rendering an unchanged value after a peer edit preserves
the shared text. Use `onStateChange` to follow edits from every view.

Return local values in order. Each reply acknowledges the oldest matching
value and all earlier edits. If later edits were already waiting, repeating
that reply preserves both those edits and anything typed since. Once replies
have caught up, repeating the current value can decline a new local edit.

For example, typing, undo and redo can propose `A`, `B`, then `A`. If the parent
replies only with `A`, returning `B` still counts as a delayed reply. To reset
to `B`, change `documentId` with the value. A new value outside the pending
sequence replaces the text and clears pending replies. During IME composition,
the replacement waits until composition ends. Repeating it keeps it queued.

## Migrating the experimental base entry

The two experimental `/base` subpaths have been removed from this checkout.
Import from the root. Supply a shared session with `attachSession(session)`.
Use `editor.update({ plugins })` for a complete list or `editor.add(plugin)` for
a separately owned group. Use `editor.fold()` or `editor.dispatchCommand('editor.fold')`
for folding. Set `keymap.bindings` for a host shortcut and use
[definePlugin](../packages/singapore/README.md#write-a-plugin-in-the-checkout) for
per-view behavior. Set the initial selection explicitly if a file should open at a
particular offset.

The [fixed-row experiment](../packages/editor/bench/fixedRows/index.ts) remains a
benchmark control. Its browser tests protect the comparison. Its code, plugin host,
types and CSS are excluded from the packages. The
[December measurements](performance/modular-editor-2026-12-26/README.md) describe
that control. The [design document](architecture/editor-api.md) tracks work on the
root bundle.
