# Quick start

Mount an editable text view in a browser application. You need a client-side JavaScript entry point and a bundler that resolves ESM and CSS imports, such as Vite.

## 1. Build the workspace

Build the staged Singapore packages in a repository checkout:

```sh
bun install --frozen-lockfile
bun run build
```

## 2. Give the editor a container

Add an HTML element with the id `editor`. Set `height: 20rem`, `display: flex` and `flex-direction: column` in your stylesheet. This constrains the editor's scroll area to the element's height.

## 3. Mount it

Save this as `main.ts`. The code kit adds gutters and common editing tools. The browser entries load their own CSS. Retain the editor so you can dispose it when the view closes.

```ts
import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'

const element = document.querySelector<HTMLElement>('#editor')!
const editor = new Editor(element, { kit: codeEditor() })
editor.setText('const greeting = "Hello, Singapore"\n')
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) editor.dispose()
})
```

You should see one line of text and be able to move the caret, select text and type. Undo returns to an earlier edit. Pass language contributions to `codeEditor` to enable syntax highlighting. If nothing shows, see [If it doesn't work](#if-it-doesnt-work).

Choose Make live under a code example to try editing it. Changes stay in this browser tab.

## Choose individual editing features

For plain text with fixed-height, unwrapped lines, import `Editor` from
`@singapore-editor/singapore/base`. Calling `new Editor(element)` gives you
editing, undo, virtual scrolling and a plugin host. Add only the features you
need, or pass `{ plugins: basicSetup }` for all four plugins below.

```ts
import {
  Editor,
  folding,
  lineNumbers,
  multiCursor,
  shortcuts,
} from '@singapore-editor/singapore/base'

const editor = new Editor(document.querySelector<HTMLElement>('#editor')!, {
  plugins: [lineNumbers(), folding(), multiCursor(), shortcuts()],
})
editor.setText('function answer() {\n  return 42\n}')
```

Alt-click adds another caret. Click the disclosure arrow beside a block to
fold it. Call `editor.dispose()` when the view closes. The base has its own
[plugin interface](../guides/plugins.md#plugins-for-the-base-editor). Use the
full entry above for kits, wrapping and language services.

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
