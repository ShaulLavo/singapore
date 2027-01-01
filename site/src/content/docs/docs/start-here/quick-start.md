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

Click the text, type a few letters and undo the edit. To start with a blank document, use `new Editor(element)`. Call `editor.getText()` when you save. It copies the whole document.

Choose Make live under a code example to try editing it. Changes stay in this browser tab.

## Choose individual editing features

Use `wordWrap` for wrapping and `plugins` for optional behavior. The same editor can start with plain text and gain a grammar, a gutter or a minimap.

### Add TypeScript highlighting

Install the grammar package.

```sh
npm install @singapore-editor/tree-sitter-languages
```

Replace `main.ts` with this example. It adds line numbers and syntax colors to an open editor. With one grammar installed, the editor uses it for unnamed text.

```ts
import { Editor, lineNumbers } from '@singapore-editor/singapore'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

const element = document.querySelector<HTMLElement>('#editor')!
const editor = new Editor(element, {
  defaultText: 'const answer: number = 42',
  wordWrap: true,
})
editor.update({ plugins: [lineNumbers(), typescript()] })
editor.update({ fontSize: 16 })
```

The font change keeps both plugins and the text in place. Use `editor.update({ plugins: [] })` to remove both plugins. See [writing a plugin](../guides/plugins.md) to add your own.

Serve the worker and grammar assets with the application. See [bundling](../guides/bundling.md) for deployment details.

## Open a named document

Use a document ID for stable identity in a tab. Pass `documentUri` when a language server needs a URI. Use `setText` for unnamed text.

```ts
import { Editor } from '@singapore-editor/singapore'

const editor = new Editor(document.querySelector<HTMLElement>('#editor')!)
editor.openDocument({
  documentId: 'example.ts',
  text: 'const value = 1\n',
})
```

## If it doesn't work

### The editor has no visible rows

Check the container's height and flex layout, and make sure your bundler handles CSS imports. Mount after the container exists in the DOM.

### Highlighting is absent

Check `editor.inspect().diagnostics` for setup problems. Follow the [languages and Tree-sitter guide](../guides/languages.md) to add a language package.

### A server-rendered page fails to load

Create the editor after client-side mount. The browser editor needs the DOM.

Continue with [documents and sessions](../guides/documents.md), [themes](../guides/themes.md), or the [TypeScript playground](playground.mdx).
