# Base editor

Use `@singapore-editor/dom/base` or the same entry through
`@singapore-editor/singapore/base`. The base includes editable text, native
selection, undo and redo, vertical virtualization, and plugin support. It uses
Singapore's persistent piece table and buffer sessions. Give the host a height
and use a bundler that handles CSS imports.

The [bundle and browser measurements](performance/modular-editor-2026-12-26/README.md)
compare a bare view and each library's preset with CodeMirror 6.

```ts
import { Editor } from '@singapore-editor/dom/base'

const host = document.getElementById('editor')!
const editor = new Editor(host)
editor.setText('function greet() {\n  return "hello"\n}\n')
```

Use `editor.getTextSnapshot()` to read a stable revision. For example,
`snapshot.lineRange(1)` gives the start and end offsets of the second line.
Pass those offsets to `snapshot.readRange(start, end)` to read just that line.
Offsets are UTF-16 code units. New text opens at the first character. A supplied
session keeps its selection. Call `editor.dispose()` when removing the editor.

## Pick plugins

```ts
import { Editor, folding, lineNumbers, multiCursor, shortcuts } from '@singapore-editor/dom/base'

const editor = new Editor(document.getElementById('editor')!, {
  plugins: [lineNumbers(), folding(), multiCursor(), shortcuts()],
})
```

For those four plugins together, import `basicSetup` and pass
`new Editor(host, { plugins: basicSetup })`. A bundler can leave unselected
plugins out of the application. The base entry always accepts custom plugins.

| Plugin                                      | What it adds                                                                                                                                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lineNumbers()`                             | One-based line labels that follow the underlying text through folds.                                                                                                             |
| `folding()`                                 | Indentation and region folds, gutter controls and the commands `fold`, `unfold`, `toggleFold`, `foldAll` and `unfoldAll`.                                                        |
| `multiCursor()`                             | Alt-click to add a caret, edit multiple ranges together, and use `addCursorAbove`, `addCursorBelow` and `clearSecondarySelections`.                                              |
| `shortcuts()`                               | Undo with Mod+Z, redo with Mod+Shift+Z or Control+Y, fold and unfold with Mod+Shift+[ and Mod+Shift+], add cursors with Mod+Alt+Up or Down, and clear extra cursors with Escape. |
| `syntaxHighlighting({ service, language })` | Optional viewport colors from a snippet highlighter. Install separately from `basicSetup`.                                                                                       |

Mod means Command on macOS and Control elsewhere. A command supplied by another
plugin needs that plugin to be present. You can call `editor.dispatchCommand('fold')`
directly without adding shortcuts. Use `folding({ gutter: false })` for
command-only folding, or supply a `ranges(snapshot)` callback to use your own
folds. When two collapsed ranges share a source row, the editor keeps the
first header and unfolds the group together. An explicit fold command can
finish a pending index synchronously.

With `multiCursor()`, arrows, word movement, Home, End and page keys move each
caret. Hold Shift to extend each range. Document-start and document-end commands
move all carets to the same endpoint, where overlapping ranges merge.
Vertical moves remember each caret's column across shorter lines. Clearing
extra cursors keeps the original one when adding above or below it.
On macOS, Command+A selects all and Control+A moves to the start of a line.
Word and line deletion operate on the underlying text. At a line boundary they can
remove one adjacent newline even if a fold hides the neighboring row.

## Add syntax colors

For a local scanner with no worker, pass one language from the
[lexical package](../packages/lexical/README.md#select-languages) to `lexicalSource`.

```ts
import { Editor, syntaxHighlighting } from '@singapore-editor/dom/base'
import { lexicalSource, rust } from '@singapore-editor/lexical/languages'

const editor = new Editor(document.getElementById('editor')!, {
  plugins: [syntaxHighlighting(lexicalSource(rust))],
})
editor.setText('fn main() {}')
```

This uses the base editor's asynchronous source interface and a per-view cache.
Its colors use the editor's syntax CSS variables with light-background defaults.
Use `createLexicalPlugin` with the full DOM editor to color the first text frame
and let another highlighting backend replace the preview.

Install `@singapore-editor/highlighting` to use the existing Tree-sitter worker.
The plugin borrows the service so several views can share it.

```ts
import { Editor, basicSetup, syntaxHighlighting } from '@singapore-editor/dom/base'
import { createHighlightingService } from '@singapore-editor/highlighting'

const service = createHighlightingService()
const colors = syntaxHighlighting({ service, language: 'typescript' })
const editor = new Editor(document.getElementById('editor')!, {
  plugins: basicSetup.concat(colors),
})
editor.setText('const answer: number = 42')
```

Dispose the editor first and call `await service.dispose()` after the last view
closes. The service receives one snippet per contiguous group of mounted rows.
A string or comment that starts outside a snippet can change its colors.
Use the full editor for document syntax and structural language features.

To read from an existing syntax tree, pass `syntaxHighlighting(view => source)`.
The source's `highlight({ snapshot, ranges, signal })` returns a promise of
`EditorToken` values in absolute UTF-16 offsets. The plugin aborts superseded
requests, ignores late replies and calls `source.dispose?.()` on removal.
Provide `onError` to handle provider failures. Painting uses CSS Custom Highlights.

## Add a command and a shortcut

A plugin definition is reusable. Each activation returns one editor's hooks
and can keep per-editor state in its closure. This example inserts a timestamp
at every active caret.

```ts
import { Editor, shortcuts, defaultShortcuts, type EditorPlugin } from '@singapore-editor/dom/base'

const timestamp: EditorPlugin = {
  name: 'timestamp',
  activate(view) {
    return {
      commands: {
        timestamp: () => view.insertText(new Date().toISOString()),
      },
    }
  },
}

const editor = new Editor(document.getElementById('editor')!, {
  plugins: [
    timestamp,
    shortcuts(
      defaultShortcuts.concat({
        key: 'Mod+Shift+I',
        run: (view) => view.dispatchCommand('timestamp'),
      }),
    ),
  ],
})
```

`editor.addPlugin(plugin)` returns a disposable registration.
`editor.removePlugin(plugin)` removes a definition by identity.
`editor.setPlugins(plugins)` preserves the state of definitions still present and
activates new ones. A repeated reference installs only once. Plugins receive
events in list order. Return `true` from a keyboard or pointer hook to consume
the event. Return a `dispose` method to release any resources you create.

An `update` hook runs after rendering. It receives the reason for the render
and, when available, the document session change. The reasons are `document`,
`edit`, `selection`, `viewport` and `plugins`. Read `view.visibleRows` for the
current mounted window including overscan. Row elements are recycled during
scrolling. A plugin that changes row order supplies one `rowMap` and requests
a new layout with `view.requestLayout()`. Only one plugin may supply this map.

If an `update` throws, the editor still calls later plugins and the host's
`onChange`. Supply `onPluginError(error, plugin)` in the editor options to
handle that error. The default handler reports it to the browser.

## Share text with the full editor

The base plugin interface is separate from the [full editor's contribution
API](architecture/extension-hooks.md). Use the root entry for existing editor
kits, language services, rich inline content, wrapping and syntax providers.
Views can share one buffer and history while keeping separate selections.

```ts
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { Editor as BaseEditor } from '@singapore-editor/dom/base'
import { Editor } from '@singapore-editor/dom'

const buffer = createEditorTextBuffer('Shared text')
const left = new BaseEditor(document.getElementById('left')!)
const right = new Editor(document.getElementById('right')!)
left.attachSession(createEditorBufferSession(buffer))
right.attachSession(createEditorBufferSession(buffer))
```

During IME composition the browser owns the composing text until commit.
The editor tracks its insertion point across edits in other views. If a peer
changes the text being replaced, the editor keeps that text and inserts the
composition at the translated start of the range.

Calling `setText` replaces that view's session and cancels its composition.
The other view stays attached.
See [known limits](limitations.md#base-editor) for long lines, native browser
selection and scrolling constraints.
