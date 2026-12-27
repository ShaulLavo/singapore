# @singapore-editor/lexical

Use the lexer alone in a small editor, or let it color the viewport while a worker loads. It accepts the editor palette or [VS Code token rules](#vs-code-themes) and needs no worker, WebAssembly or grammar download.

The default import includes TypeScript, TSX, JavaScript with JSX, Rust, Python, C, C++, Zig, Go, Java, C#, CSS, JSON and JSONC. For a smaller bundle, [select languages](#select-languages) at build time.

## Install

Not on npm yet. Build it from source with the [development guide](../../docs/development.md). Use the same release of `@singapore-editor/core` and `@singapore-editor/dom`.

## Usage

```ts
import { Editor } from '@singapore-editor/dom'
import { createLexicalPlugin } from '@singapore-editor/lexical'

const editor = new Editor(document.getElementById('editor')!, {
  plugins: [createLexicalPlugin()],
})
editor.setText('const greeting = "Hello"')
```

To preview colors before Tree-sitter, put both plugins on the same editor.

```ts
import { Editor } from '@singapore-editor/dom'
import { createLexicalPlugin } from '@singapore-editor/lexical'
import { createHighlightingPlugin } from '@singapore-editor/highlighting'

const editor = new Editor(document.getElementById('editor')!, {
  plugins: [createLexicalPlugin({ mode: 'preview' }), createHighlightingPlugin()],
})
editor.setText('export const view = <strong>Hello</strong>', { languageId: 'tsx' })
```

A configured Shiki plugin can take the place of `createHighlightingPlugin()`. The worker owns the final colors and readiness events in either order. Preview colors never supply structural data or rich copy.

When a worker fails, preview colors can stay visible. Check `initialHighlightStatus` to distinguish a settled answer from an error. In standalone mode, only the text in the current window has colors for rich copy.

## Select languages

Import from `@singapore-editor/lexical/languages` to let a bundler omit the other scanners. The first language handles text without a language or filename. Each mounted editor keeps its own scan state.

```ts
import { Editor } from '@singapore-editor/dom'
import { createLexicalHighlighter, rust, python } from '@singapore-editor/lexical/languages'

const lexer = createLexicalHighlighter([rust, python])
const editor = new Editor(document.getElementById('editor')!, { plugins: [lexer.plugin()] })
editor.setText('fn main() {}')
const snippet = lexer.highlight('print(42)', { filename: 'hello.py' })
```

The language exports are `typescript`, `tsx`, `javascript` (including JSX), `rust`, `python`, `c`, `cpp`, `zig`, `go`, `java`, `csharp`, `css`, `json` and `jsonc`. Use `lexer.plugin({ mode: 'preview' })` for a selected first pass. A language outside the selection stays plain until any other provider answers.

For a snippet in a known language, import `highlight` directly. This leaves the viewport cache and language lookup out of the bundle.

```ts
import { highlight, python } from '@singapore-editor/lexical/languages'

const tokens = highlight('print(42)', python)
```

Pass one scanner to the [viewport highlighting plugin](../../docs/base-editor.md#add-syntax-colors) to use the same asynchronous interface as a custom source.

```ts
import { Editor, syntaxHighlighting } from '@singapore-editor/dom'
import { lexicalSource, zig } from '@singapore-editor/lexical/languages'

const editor = new Editor(document.getElementById('editor')!, {
  plugins: [syntaxHighlighting(lexicalSource(zig))],
})
editor.setText('const size: usize = 42;')
```

Both plugins use the same editor. Choose `createLexicalPlugin` for synchronous first paint, worker handoff and rich copy.

## VS Code themes

Compile the original VS Code theme once. Pass the result to either `createLexicalPlugin` or `highlightLexical`. The optional `/vscode` import keeps the scope rules out of applications that only use the editor palette.

```ts
import { importVscodeTheme, type VscodeTheme } from '@singapore-editor/core'
import { Editor } from '@singapore-editor/dom'
import { createLexicalPlugin, highlightLexical } from '@singapore-editor/lexical'
import { createVscodeLexicalTheme } from '@singapore-editor/lexical/vscode'

const definition: VscodeTheme = {
  colors: { 'editor.background': '#ffffff', 'editor.foreground': '#24292e' },
  tokenColors: [
    { scope: ['keyword', 'storage'], settings: { foreground: '#d73a49' } },
    { scope: 'entity.name.function', settings: { foreground: '#005cc5' } },
  ],
}
const theme = createVscodeLexicalTheme(definition)
const editor = new Editor(document.getElementById('editor')!, {
  theme: importVscodeTheme(definition),
  plugins: [createLexicalPlugin({ theme, language: 'rust' })],
})
editor.setText('fn main() {}')
const tokens = highlightLexical('fn main() {}', { language: 'rust', theme })
```

For a preview, use `createLexicalPlugin({ mode: 'preview', theme })` and give the parser the same `definition`. The editor theme sets the surface and default foreground. The original `tokenColors` distinguish syntax such as operators, quotes, and JSX attributes. The [workbench](../../site/src/landing/codePane.ts) shows both passes.

The selected-language APIs accept the same `theme` option. For a single language, use `highlight(text, rust, theme)` or `lexicalSource(rust, theme)`.

For live changes use `createVscodeLexicalTheme({ current, subscribe })`. Return the same definition object from `current()` until it changes, or `undefined` for the editor palette. The synchronous plugin calls `subscribe(repaint)` when mounted and calls its returned cleanup function on removal. Notify listeners after replacing the definition. Snippets and `lexicalSource` read `current()` on their next scan.

## API

- `createLexicalPlugin({ mode, language, filename, theme })` accepts plain options. With the default `'standalone'` mode and no analysis provider, the lexer supplies rich-copy colors for mounted text and settles the initial highlight. An analysis provider takes priority when present. Explicit `'preview'` mode keeps the colors provisional even when there is no backend.
- `highlightLexical(text, { language, filename, theme })` scans a complete string synchronously and returns an `EditorTokenStore` with UTF-16 offsets. Use `store.toTokens()` for individual token objects. This function has no viewport and reads the entire input.

For a static export, scan the text after the editor has removed a leading byte-order mark and normalized line endings. This keeps token offsets aligned with the displayed text. For example, call `editor.setText(text)` followed by `editor.setTokens(highlightLexical(editor.materializeFullText(), { language }))`. Call `editor.releaseHostTokens()` to return coloring to the installed plugins.

The plugin takes its language and filename from the editor unless supplied here. A path-shaped document id can also supply a missing filename. Bare text defaults to TypeScript in the full catalog. Aliases and file extensions follow Singapore's language catalog. For example, `.h` selects C, `.hpp` selects C++ and `bun.lock` selects JSONC. Pass `language: 'cpp'` for a C++ header named `example.h`.

The lexer infers scopes from nearby text. A jump into a multiline construct can start with incomplete context. Use Tree-sitter for structural features, injected languages and precise scope rules. See [bounds and limitations](../../docs/limitations.md#lexical-highlighting), [the syntax pipeline](../../docs/syntax/tree-sitter.md#lexical-first-paint), [built-in styles](../../docs/performance/lexical-languages.md) and [VS Code color agreement](../../docs/performance/lexical-vscode.md).

[Generated API reference](https://singapore.shaulavo.dev/docs/reference/api/lexical/overview/) · [License](../../LICENSE)
