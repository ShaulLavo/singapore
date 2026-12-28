# Quick start

Mount an editable text view in a browser application. You need a client-side JavaScript entry point and a bundler that resolves ESM and CSS imports, such as Vite.

## 1. Install the browser package

```sh
npm install @singapore-editor/singapore
```

## 2. Give the editor a container

Add an HTML element with the id `editor`. Set `height: 20rem`, `display: flex` and `flex-direction: column` in your stylesheet. This constrains the editor's scroll area to the element's height.

## 3. Mount it

Save this as `main.ts`. The browser entries load their own CSS. Retain the editor so you can dispose it when the view closes.

```ts
import { Editor } from '@singapore-editor/singapore'

const element = document.querySelector<HTMLElement>('#editor')!
const editor = new Editor(element, { defaultText: 'Hello, Singapore', wordWrap: true })
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) editor.dispose()
})
```

You should see one line of text and be able to move the caret, select text and type. Undo returns to an earlier edit. Use `defaultText: ''` for an empty editor on version 0.0.7. To save, call `editor.materializeFullText()` once. It copies the whole document. If nothing shows, see [If it doesn't work](#if-it-doesnt-work).

Choose Make live under a code example to try editing it. Changes stay in this browser tab.

## Choose individual editing features

Use `wordWrap` for wrapping and `plugins` for optional behavior. The same editor can start with plain text and gain a grammar, a gutter or a minimap.

### Add TypeScript highlighting

Install `@singapore-editor/tree-sitter-languages`. Import the individual grammar and give the editor the language ID. The example below works with the published 0.0.7 editor.

```ts
import { Editor } from '@singapore-editor/singapore'
import { typeScript } from '@singapore-editor/tree-sitter-languages/typescript'

const element = document.querySelector<HTMLElement>('#editor')!
const editor = new Editor(element, { plugins: [typeScript()] })
editor.setText('const answer: number = 42', { languageId: 'typescript' })
```

Serve the worker and grammar assets with the application. See [bundling](../guides/bundling.md) for deployment details.

### Change the setup in the checkout

The following example requires the unreleased workspace packages. It adds a grammar and line numbers to an existing view, then changes the font size without opening the text again.

```ts
import { Editor, lineNumbers } from '@singapore-editor/singapore'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

const editor = new Editor(document.querySelector<HTMLElement>('#editor')!, { wordWrap: true })
editor.setText('const answer: number = 42')
editor.update({ plugins: [lineNumbers(), typescript()] })
editor.update({ fontSize: 16 })
```

Use `editor.update({ plugins: [] })` to go back to plain text. `editor.inspect().diagnostics` explains setup problems. `editor.getText()` copies the whole document for saving. See [writing a plugin](../guides/plugins.md) for a reusable example.

## Open a named document

Use a document ID for stable identity in a tab. Pass `documentUri` when a language server needs a URI. Use `setText` for unnamed text.

```ts
import { Editor } from '@singapore-editor/dom'

const editor = new Editor(document.querySelector<HTMLElement>('#editor')!)
editor.openDocument({
  documentId: 'example.ts',
  text: 'const value = 1\n',
  languageId: 'typescript',
})
```

## If it doesn't work

### The editor has no visible rows

Check the container's height and flex layout, and make sure your bundler handles CSS imports. Mount after the container exists in the DOM.

### Highlighting is absent

Follow the [languages and Tree-sitter guide](../guides/languages.md) to add a language package.

### A server-rendered page fails to load

Create the editor after client-side mount. The browser editor needs the DOM.

Continue with [documents and sessions](../guides/documents.md), [themes](../guides/themes.md), or the [TypeScript playground](playground.mdx).
