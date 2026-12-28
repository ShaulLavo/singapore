# React and Solid

Use the umbrella's React or Solid component to mount an editor with its parent. Both components load editor CSS automatically. In server-rendered applications, load and mount them on the client.

The components accept `defaultValue` for editor-owned text, `value` and `onChange` for host-owned text, or `document` for a live session or buffer and view. Choose one of those modes. Use the hooks below when you need the controller.

## React

Use React 19 and React DOM with the staged Singapore packages.

```tsx
import { Editor } from '@singapore-editor/singapore/react'
import { codeEditor } from '@singapore-editor/singapore/code'

export function CodePanel() {
  return <Editor {...codeEditor()} defaultValue='const value = 1' style={{ height: '20rem' }} />
}
```

### Mount an editor

`useEditor` returns a controller. Pass its `ref` to the element that hosts the editor, and give that element a height.

```tsx
import { useEditor } from '@singapore-editor/react'

export function EditorPanel() {
  const controller = useEditor({
    document: {
      documentId: 'example.ts',
      defaultText: 'const value = 1\n',
      languageId: 'typescript',
    },
  })
  const { ref } = controller
  return <div ref={ref} style={{ height: '32rem' }} />
}
```

Take `ref` out of the controller before you pass it to JSX. The React Compiler treats `ref={controller.ref}` as a ref read and then rejects later render reads of the controller, such as `controller.getEditor()`.

The host element needs a height, or the editor renders nothing. In an SSR application, mount the component on the client.

The editor owns the text. It reads `defaultText` when the document opens and ignores later changes to it, the same way an `<input>` treats `defaultValue`.

### Open a different file

A new `documentId` opens a new document with its `defaultText`. Rendering again with the same id keeps whatever the user typed.

```tsx
import { useEditor } from '@singapore-editor/react'

export function FileEditor({ path, contents }: { path: string; contents: string }) {
  const { ref } = useEditor({
    document: { documentId: path, defaultText: contents },
  })
  return <div ref={ref} style={{ height: '32rem' }} />
}
```

### Replace the text from outside

Use `commands.setText` to open different text with fresh history. To replace text in a shared buffer and keep an undo step, use `commands.replaceText`. To type at the current selections, use `commands.insertText`.

```tsx
import { useEditor } from '@singapore-editor/react'

export function ReloadableEditor({ url }: { url: string }) {
  const controller = useEditor({ document: { documentId: url, defaultText: '' } })
  const { ref } = controller

  const reload = async () => {
    const response = await fetch(url)
    controller.commands.setText(await response.text())
  }

  return (
    <>
      <button onClick={reload}>Reload</button>
      <div ref={ref} style={{ height: '32rem' }} />
    </>
  )
}
```

### Show text you compute

For a read-only view of text that comes from props, such as a preview or a generated file, pass `text`. The editor applies each new value as an edit, so the scroll position survives.

```tsx
import { useEditor } from '@singapore-editor/react'

export function JsonPreview({ value }: { value: unknown }) {
  const { ref } = useEditor({
    document: { documentId: 'preview.json', text: JSON.stringify(value, null, 2) },
    editability: 'readonly',
  })
  return <div ref={ref} style={{ height: '16rem' }} />
}
```

### Keep the text in React state

`text` with `onTextChange` makes React state the source of the text. Each local edit copies the whole document into a string and re-renders your component, so use this for small fields. For files, use `defaultText` and read the text when you need it with `controller.getText()`.

```tsx
import { useState } from 'react'
import { useEditor } from '@singapore-editor/react'

export function ConfigField() {
  const [config, setConfig] = useState('{\n  "debug": false\n}\n')
  const { ref } = useEditor({
    document: { documentId: 'config.json', text: config },
    onTextChange: setConfig,
  })
  return <div ref={ref} style={{ height: '8rem' }} />
}
```

`onTextChange` also works with `defaultText`. It fires once for a batch whose last text change was local, including undo and redo. Loading through `setText`, applying props, moving a caret and receiving a peer edit stay out of that callback. If a transaction listener synchronously applies a peer edit after your own, use `editor.onDidTransaction` to observe both edits or `onStateChange(state, change)` to follow the final state.

In React and Solid, return local values in order. You can skip intermediate values. Returning a proposed value acknowledges it and earlier edits. Later edits stay in the buffer, even if you render that same value again while waiting for the next reply. Repeating the previous value after a peer edit also preserves the shared text. Once replies have caught up, you can decline a new local edit by repeating the current value.

If typing, undo and redo propose `A`, `B`, then `A`, the first reply of `A` matches the oldest outstanding `A`. Rendering `A` again leaves `B` and the last `A` pending. A later distinct reply can acknowledge both. To replace the text, pass a value outside the pending sequence. To start over with a pending value, change `documentId`.

The binding retains a snapshot per outstanding proposal. If you only save changes to a ref or a server and never return them to the editor, use `defaultText` with `onTextChange`.

If you pass `text` without `onTextChange` to an editable editor, the adapter warns on the first edit. The next **different** `text` value replaces those edits.

### Read editor state

`useEditorSelector` re-renders the component only when the value it selects changes.

```tsx
import { useEditor, useEditorSelector } from '@singapore-editor/react'

export function EditorWithStatus() {
  const controller = useEditor({ document: { documentId: 'notes.md', defaultText: '' } })
  const { ref } = controller
  const cursor = useEditorSelector(
    controller,
    (snapshot) => snapshot.state?.cursor ?? null,
    (a, b) => a?.row === b?.row && a?.column === b?.column,
  )

  return (
    <>
      <div ref={ref} style={{ height: '32rem' }} />
      <p>{cursor ? `Ln ${cursor.row + 1}, Col ${cursor.column + 1}` : null}</p>
    </>
  )
}
```

### Run editor actions from your UI

`controller.commands` is safe to call before the editor mounts. For a plugin action,
look up the current editor and ask for that view's controls. The button below does
nothing until both the editor and Find are available.

```tsx
import { useEditor } from '@singapore-editor/react'
import { find } from '@singapore-editor/find'

export function EditorWithFind() {
  const controller = useEditor({ document: { defaultText: 'hello' }, plugins: [find()] })
  const { ref } = controller
  return (
    <>
      <button onClick={() => controller.getEditor()?.get(find)?.open()}>Find</button>
      <div ref={ref} style={{ height: '32rem' }} />
    </>
  )
}
```

## Solid

Install the Solid adapter alongside Solid.

```tsx
import { Editor } from '@singapore-editor/singapore/solid'
import { codeEditor } from '@singapore-editor/singapore/code'

export function CodePanel() {
  return <Editor {...codeEditor()} defaultValue='const value = 1' style={{ height: '20rem' }} />
}
```

`createEditor` returns a controller with a `ref` and state accessors. Call it inside a component or Solid root so its owner controls cleanup. Options accept a value or an accessor, and changing a signal updates the mounted editor.

```tsx
import { createSignal } from 'solid-js'
import { createEditor } from '@singapore-editor/solid'

export function EditorPanel() {
  const [wordWrap, setWordWrap] = createSignal(false)
  const controller = createEditor({
    document: {
      documentId: 'example.ts',
      defaultText: 'const value = 1\n',
      languageId: 'typescript',
    },
    wordWrap,
  })
  return (
    <>
      <button onClick={() => setWordWrap(!wordWrap())}>Toggle wrapping</button>
      <div ref={controller.ref} style={{ height: '32rem' }} />
    </>
  )
}
```

The document fields work as in React. `defaultText` is read when the document opens, `text` with `onTextChange` keeps a signal in sync, and `controller.commands.setText` replaces the text from outside.

```tsx
import { createSignal } from 'solid-js'
import { createEditor } from '@singapore-editor/solid'

export function ConfigField() {
  const [config, setConfig] = createSignal('{\n  "debug": false\n}\n')
  const controller = createEditor({
    document: () => ({ documentId: 'config.json', text: config() }),
    onTextChange: setConfig,
  })
  return <div ref={controller.ref} style={{ height: '8rem' }} />
}
```

Continue with [documents and sessions](documents.md), or the generated [React](/docs/reference/api/react/overview/) and [Solid](/docs/reference/api/solid/overview/) references.
