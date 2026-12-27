# Languages and tree-sitter

Add syntax colours and structural language data with tree-sitter. You need a bundler that emits module workers and WebAssembly assets.

Use Chromium 144, Firefox 145, Safari 26.2, or newer for Tree-sitter and native Markdown parsing. Parser calls in Node require Node.js 26.0.0 or newer; Bun requires 1.2.22 or newer. The parser uses `WebAssembly.Memory.prototype.toResizableBuffer()`.

## 1. Install the syntax packages

```sh
npm install @singapore-editor/dom @singapore-editor/tree-sitter @singapore-editor/tree-sitter-languages
```

## 2. Register the bundled languages

```ts
import { Editor } from '@singapore-editor/dom'
import { createTreeSitterLanguagePlugin } from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'

const editor = new Editor(document.querySelector<HTMLElement>('#editor')!, {
  plugins: [createTreeSitterLanguagePlugin(TREE_SITTER_LANGUAGE_CONTRIBUTIONS)],
})
editor.setText('const value = 1\n', { languageId: 'typescript' })
```

The grammar loads when the editor needs it. Tree-sitter parses in a worker and supplies highlights, folds, bracket information, structural selection and injected languages. The editor releases its worker when its last Tree-sitter plugin leaves.

For [colors on the first frame](../concepts/highlighting.md#colors-on-the-first-frame), add `createLexicalPlugin({ mode: 'preview' })` from `@singapore-editor/lexical` to the plugins array. The [live comparison](/#highlighting) lets you run each pass separately on the same text.

## 3. Bring a grammar

Register a language on `createTreeSitterSyntaxProvider`, then install `createTreeSitterSyntaxPlugin(provider)`. The contribution supplies a WebAssembly URL and highlight queries. Fold and injection queries are optional additions.

```ts
import { Editor } from '@singapore-editor/dom'
import {
  createTreeSitterSyntaxPlugin,
  createTreeSitterSyntaxProvider,
} from '@singapore-editor/tree-sitter'

const provider = createTreeSitterSyntaxProvider({ idleTimeoutMs: 5_000 })
provider.registerLanguage({
  id: 'lua',
  extensions: ['.lua'],
  load: async () => ({
    wasmUrl: '/grammars/tree-sitter-lua.wasm',
    highlightQuerySource: await fetch('/grammars/lua-highlights.scm').then((response) =>
      response.text(),
    ),
  }),
})

const plugin = createTreeSitterSyntaxPlugin(provider)
const left = new Editor(document.querySelector<HTMLElement>('#left-editor')!, { plugins: [plugin] })
const right = new Editor(document.querySelector<HTMLElement>('#right-editor')!, {
  plugins: [plugin],
})

// When this part of the app shuts down:
left.dispose()
right.dispose()
await provider.dispose()
```

Pass the same provider to each view to share grammars and a worker. The optional idle timeout keeps an unused worker warm between remounts. Omit it to keep the worker until you dispose the provider.

Build the grammar against Singapore's tree-sitter runtime. A grammar from a different runtime build needs compatibility verification.

## Optional Shiki package

Tree-sitter handles both editor palettes and VS Code themes by default through `@singapore-editor/tree-sitter` and `@singapore-editor/highlighting`. There is almost no reason to install Shiki unless you specifically want Shiki or TextMate grammars. When you do, install the separate `@singapore-editor/shiki` package. It runs in its own worker and adds zero cost to applications that do not import it. For VS Code theme conversion without Shiki, import `importVscodeTheme` from `@singapore-editor/core`.

## If it doesn't work

### Plain text appears with no colours

Check `languageId`, the grammar request and the worker console. A document language id does not load a plugin by itself.

### A custom language fails to parse

Check the WebAssembly response and runtime compatibility, then validate the highlight query against that grammar's node names.

Continue with [bundling and workers](bundling.md), [workers](../concepts/workers.md) and [highlighting](../concepts/highlighting.md).
