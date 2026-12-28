# @singapore-editor/core

Singapore's portable document, selection, history, and syntax contracts.

## Install

```sh
bun add @singapore-editor/core
```

```ts
import { createEditorTextBuffer } from '@singapore-editor/core'

const buffer = createEditorTextBuffer('hello')
```

The `internals` entry exposes the document transaction and worker contracts
used by Singapore's host and feature packages. The browser editor lives in
`@singapore-editor/dom`.

## Edit several buffers together

Capture each buffer's starting state before requesting edits. For example, a
rename can replace the same identifier in two open files.

```ts
import { applyTextBufferEditGroup, createEditorTextBuffer } from '@singapore-editor/core'

const files = [createEditorTextBuffer('add(1)'), createEditorTextBuffer('add(2)')]
const targets = files.map((buffer) => ({
  buffer,
  expectedSnapshot: buffer.getSnapshot(),
  expectedRevision: buffer.getRevision(),
  expectedSyncPoint: buffer.getDocumentSyncPoint(),
  sourceView: null,
  edits: [{ from: 0, to: 3, text: 'increment' }],
  logicalRevisionScope: null,
  logicalRevisionCount: 1,
}))

applyTextBufferEditGroup(targets)
```

Pass one batch per editable local buffer with views created by core. Offsets
count UTF-16 units in its starting snapshot. A stale target, overlapping edits
or an authored buffer cause the call to throw before it writes any changes.
Core commits every target before calling listeners. Each changed buffer gets
one undo step under its existing history limit.

For an edit from a particular view, pass its `sourceView` and optional
`selections` with anchor and head offsets in the final text. Other views keep
their anchors. Set the logical count to zero with empty edits to check an
unchanged buffer. A positive count and empty edits advance the originating
scope's revision without changing text or undo history.
