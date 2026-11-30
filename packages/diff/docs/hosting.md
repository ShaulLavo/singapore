# Host a diff editor

Mount a browser editor for each pane. Import the browser plugin from
`@singapore-editor/diff/editor`. This entry loads the diff stylesheet through
your bundler.

```ts
import { joinRenderLines } from '@singapore-editor/diff'
import { createDiffEditorOptions, createDiffPlugin } from '@singapore-editor/diff/editor'
import { Editor } from '@singapore-editor/dom'

const plugin = createDiffPlugin({ mode: 'document' })
const editor = new Editor(host, { ...createDiffEditorOptions(), plugins: [plugin] })
const rows = plugin.onDidChangeRows(() => {
  editor.setText(joinRenderLines(plugin.getRows()), { tokens: plugin.getTokens() })
})
const tokens = plugin.onDidChangeTokens(() => editor.setTokens(plugin.getTokens()))
plugin.setFile(file)
```

Pass the tokens with the text on each row update so expanded lines keep their
syntax colors. Dispose the two subscriptions and the editor when the host
unmounts.

`createDiffEditorOptions()` gives the pane a static, read-only document.
It turns off folding, indentation detection, and cursor-line paint over the
row tint. Spread the preset to add your own plugins, typography, and theme.
When overriding `keymap` or `cursorLineHighlight`, spread the corresponding
preset object to keep the other fields. Leave the projected document's
language unset. Syntax providers parse the full source files separately.

## Mount split panes

Create one plugin with `side: 'old'` and one with `side: 'new'`. Pass the same
`createDiffRegionStore()` result to both. The store applies a region toggle to
both panes, so rows below the region stay aligned. Keep word wrap off and
synchronize scroll positions in the host.

```ts
import { createDiffRegionStore } from '@singapore-editor/diff'
import { createDiffPlugin } from '@singapore-editor/diff/editor'

const regions = createDiffRegionStore()
const left = createDiffPlugin({ mode: 'document', side: 'old', regions })
const right = createDiffPlugin({ mode: 'document', side: 'new', regions })
```

In an active pane, `getRows()` returns the displayed rows and
`getStackedRows()` returns both sides in row order with the same expansions.
Each row carries its original line numbers. Use `diffRowAtEvent(event)` from
the browser entry to look up the pane side, rows, and displayed row index
under a pointer.

Pushing the same file content and hunks keeps the expansion state.
Changing the content or hunk positions clears it. Each active pane releases
its subscription when the editor removes the plugin or disposes.

Use matching line heights and viewport heights. Synchronize the logical
vertical offsets through the editor API. Each pane can have a different
native scroll range once the browser caps its height.

```ts
const leftScroll = leftEditor.onDidScroll(({ top }) => rightEditor.setScrollPosition({ top }))
const rightScroll = rightEditor.onDidScroll(({ top }) => leftEditor.setScrollPosition({ top }))
```

Dispose both scroll subscriptions when you unmount the panes.

## Read projections before mounting

Call `createSplitProjection(file)` or `createStackedProjection(file)` for a
single calculation. Pass `{ expandedRegions }` to include a particular set
of regions. To follow a store before mounting or in a terminal UI, create a
`createDiffProjectionController(file, regions)` from the package root. Use
`getSplitProjection()`, `getStackedProjection()`, and `onDidChange()` on
the controller. Dispose it when the consumer stops reading its projections.

## Borrow prepared syntax

Pass a reader factory as the second argument to `plugin.setFile(file, borrow)`.
The plugin calls it when an active pane starts showing the file, including
after a remount. Return fresh readers or a promise of fresh readers on each
call. The plugin disposes the readers and aborts the factory's signal on
file replacement, syntax release, or deactivation. If a borrow is still
pending, use the signal to release its interest immediately.

The highlighting service can warm source syntax with `prepareDiff()` and
supply the reader factory with `showDiff()`. It retains the warm sources
between mounts while the plugin owns each active borrow.

## Display edits in a live editor

Use `mode: 'overlay'` with `setBaseFile()` and `setEnabled()` to compare the
editable document with a base file. The editor injects deletions as rows
without document offsets. Users can copy and select the live text.
Document mode puts the pane's projected rows in the read-only document,
so deleted text can be highlighted, selected, and copied.
