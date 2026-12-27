# Host a diff editor

Import the browser plugin from `@singapore-editor/diff/editor`. The browser
entry loads its styles through your bundler.

## Compare read-only sources

```ts
import { createDiffEditorOptions, createDiffPlugin } from '@singapore-editor/diff/editor'
import { Editor } from '@singapore-editor/dom'

const options = {
  source: { kind: 'snapshot', original, modified, path: 'src/index.ts' },
  mode: 'split',
} as const
const diff = createDiffPlugin(options)
const editor = new Editor(host, { ...createDiffEditorOptions(), plugins: [diff] })

diff.configure({ ...options, mode: 'unified' })
editor.dispose()
```

Use `source: { kind: 'patch', file }` to display a result from `parseGitPatch()`.
A patch alone shows the hunk text and line numbers. Supply both `originalText`
and `modifiedText` on the source to enable expansion and syntax for the full
files. Configure language syntax with `syntaxBackend`.

For [lexical highlighting](../../lexical/README.md), add `createLexicalPlugin()`
to the main editor's plugins. In split mode, add it to
`splitLayout.paneOptions.original.plugins` too. Each static pane forwards the
file's language and path to the lexer, including when the text stays the same.
Without a backend the lexer supplies its own colors. Use `mode: 'preview'` on
the lexer when waiting for `syntaxBackend` or `borrowPreparedSyntax`. A completed
empty answer leaves the pane plain. Set `syntaxHighlight: false` to turn off
colors on read-only panes.

The plugin mounts and updates the pane text. Both read-only panes support the
editor's selection and copy commands. Skipped-region labels and alignment rows
take up display space outside the buffer.

Pass `regions` to share or retain expanded regions. The plugin subscribes
while mounted. Pure `createSplitProjection()` and `createStackedProjection()`
return a single calculation. Use `createDiffProjectionController(file, regions)`
for a portable subscription and dispose it when you finish.

## Navigate by source position

Use `getPaneProjection('original')`, `getPaneProjection('modified')`, or
`onProjectionChange` to read the current text, rows, mappings, and tokens in one
value. Unified mode maps both sources through the modified pane. Call
`sourceAtOffset(offset)` to resolve a pane offset. Call `offsetAtSource()` to
resolve a source line and column. Source lines are one-based Git lines and
columns are zero-based UTF-16 offsets. With full sources, the mapping also
returns absolute UTF-16 offsets in the normalized source. A partial patch can
supply line and column without an absolute offset.

With a standalone viewport highlighter, static panes publish the current
window's tokens and update them on scroll. With a diff syntax backend, the
pane waits for its answer before publishing tokens. Provisional colors can
already be visible while `syntaxReady` is false.

Use `diffRowAtEvent(event)` to resolve a pointer over a row or its gutter.
Collapsed rows and live deletions can lack buffer offsets. To navigate to a
collapsed line, expand its region before looking up the pane offset.

If a region listener rejects a snapshot change, the current file and its
expansion stay in place. An identical request queued by that listener gets one
retry in the same update. The host can retry again after the listener recovers.

## Add live diff to an editor

```ts
const editor = new Editor(host)
editor.setText(workingText)
const options = { source: { kind: 'live', original, path: 'src/index.ts' } } as const
const diff = createDiffPlugin(options)
const registration = editor.addPlugin(diff)
diff.configure({ ...options, mode: 'split' })
registration.dispose()
```

The main editor keeps its buffer, selection, and undo history. The split
original pane is read-only. Unified mode displays deleted lines as injected
rows. These lines have no selection or copy offsets and receive no syntax
colors. The editable text uses the main editor's syntax and input handlers.
Small live diffs compute synchronously, while larger files compute zero-context
hunks in a dedicated Web Worker from incremental document edits so keystrokes
stay responsive on the main thread. If that worker fails after it starts, the
diff replaces it after 100 ms, 1 s and 5 s. When all three restarts fail, the
diff stops recomputing large files and shows the last result shifted by later
edits. During that cooldown `whenSettled()` resolves while `getProjection()`
still returns the last published diff, or `null` if no worker ever replied. The
first edit after 30 s starts a fresh worker. Large diffs never fall
back to the main thread. A page that cannot construct a `Worker` at all, for
example under a Content Security Policy, computes every diff synchronously.
Wait on `await diff.whenSettled()` when a host or test needs the latest live
diff projection to finish settling.
`onProjectionChange` and `getProjection()` expose `rows`, `mappings`, `text`,
`file.oldLines`, and `file.newLines` lazily so observers that only inspect
hunks or offsets avoid full-file materialization on each edit.

## Render the split layout

By default, split mode mounts two equal columns with linked vertical scrolling.
To add a divider, provide `splitLayout.renderPanes`. It receives the original
and modified pane elements. Return a wrapper that contains both elements, or
attach both elements yourself and return void. You can also return void and
leave both elements detached to use the default layout. The diff removes its
panes and any wrapper it owns when it leaves split mode. Host layout elements
that surround the editor stay in place.

Use `splitLayout.onPaneStateChange` to receive both editors and pane elements
when the split mounts, and `null` when it closes. `diff.originalEditor` gives
you the active original editor. Use `splitLayout.paneOptions.original` to
configure its plugins, accessible label and appearance. The modified pane is the
host editor. Set its appearance on the host, including changes while the split
is open. For example, `editor.update({ fontSize: 16 })` updates both panes
unless the original has its own font size. Move any `paneOptions.modified`
settings to the host options. Closing the split preserves the latest values.

The original pane follows the host's row height and tab size. Split mode
suspends wrapping in the modified pane and restores its current preference
on close. Avoid folding either pane. The panes synchronize logical vertical offsets.
Browser scroll offsets can differ on capped documents.

## Borrow prepared syntax

Pass `borrowPreparedSyntax` to acquire fresh source readers when a read-only
pane opens. The callback receives the file, pane side, and abort signal. The
diff releases the readers and aborts their signal when the file or pane
changes or the editor unmounts. A region toggle reuses the current readers.
Return `null` to skip syntax for that pane.

The highlighting service provides `borrowDiffSyntax(theme)` for this option.
Use its `prepareDiff(file, theme)` to parse sources before the pane opens.
