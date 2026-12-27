# Highlighting with the CSS Highlight API

Singapore mounts visible text as DOM content. The browser lays it out and answers geometry queries. The CSS Custom Highlight API paints ranges over that text for syntax and other marks.

## The syntax pipeline

A highlighting worker derives tokens from a document version. The editor maps the relevant token ranges onto mounted text and adds them to named CSS highlights. Scrolling changes which ranges need paint as rows enter and leave the viewport.

Tree-sitter supplies both structural syntax data (folds, brackets, injections) and default VS Code theme highlighting through `@shaulavo/tree-sitter-scope-compat`. An optional `@singapore-editor/shiki` package remains available if a host specifically wants Shiki or TextMate grammars. Semantic tokens from a language server can add a separate layer where the integration supports them.

## Colors on the first frame

[Try both passes in the live editor](/#highlighting). Choose a language and edit the sample. **Both** shows the lexical pass immediately and lets Tree-sitter finish in the background. Choose **Lexical** or **Tree-sitter** to isolate either pass. **Replay** runs the selected mode on your current text.

**Text ready** measures the time from attaching the document to the editor's first text update. **Incl. lexer** shows how much of that time the scanner spent reading the viewport and building tokens. **Parsed** measures from that same start until Tree-sitter delivers its result. These times exclude the browser's subsequent display of the frame.

Use `@singapore-editor/lexical` for synchronous colors in TypeScript, TSX, JavaScript with JSX, Rust, Python, C, C++, Zig, Go, Java, C#, CSS, JSON and JSONC. A small embed can use `createLexicalPlugin()` on its own. To show a preview while Tree-sitter loads, install both plugins.

```ts
import { Editor } from '@singapore-editor/dom'
import { createHighlightingPlugin } from '@singapore-editor/highlighting'
import { createLexicalPlugin } from '@singapore-editor/lexical'

const editor = new Editor(document.getElementById('editor')!, {
  plugins: [createLexicalPlugin({ mode: 'preview' }), createHighlightingPlugin()],
})
editor.setText('const answer = 42', { languageId: 'typescript' })
```

Preview colors can change when the worker identifies a construct or applies a theme. The worker still controls folds, bracket matching and the highlight-settled event. The lexer reads a bounded window, so jumping into a multiline comment can temporarily show code colors inside the comment.

For a smaller bundle, import just the languages you use. Here Rust is the default for bare text. A Python filename or language id selects Python.

```ts
import { Editor } from '@singapore-editor/dom'
import { createLexicalHighlighter, python, rust } from '@singapore-editor/lexical/languages'

const lexer = createLexicalHighlighter([rust, python])
const editor = new Editor(document.getElementById('editor')!, { plugins: [lexer.plugin()] })
editor.setText('fn main() {}')
```

## Use a VS Code theme for both passes

The [workbench](/#highlighting) uses the selected theme's original `tokenColors` for both passes. `importVscodeTheme` sets the editor surface and ordinary text. Compile the same definition with `createVscodeLexicalTheme` so the lexer can distinguish operators, properties, JSX attributes and string delimiters before the parser loads.

```ts
import { importVscodeTheme, type VscodeTheme } from '@singapore-editor/core'
import { Editor } from '@singapore-editor/dom'
import { createLexicalPlugin } from '@singapore-editor/lexical'
import { createVscodeLexicalTheme } from '@singapore-editor/lexical/vscode'
import { createTreeSitterLanguagePlugin } from '@singapore-editor/tree-sitter'
import { TSX_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/tsx'

function mountCode(element: HTMLElement, definition: VscodeTheme) {
  const theme = createVscodeLexicalTheme(definition)
  const editor = new Editor(element, {
    theme: importVscodeTheme(definition),
    plugins: [
      createLexicalPlugin({ mode: 'preview', theme }),
      createTreeSitterLanguagePlugin([TSX_TREE_SITTER_LANGUAGE], {
        theme: {
          current: () => ({ format: 'vscode', theme: 'active' }),
          resolveTheme: async () => definition,
        },
      }),
    ],
  })
  editor.setText('const label = <strong>Hello</strong>', { languageId: 'tsx' })
  return editor
}
```

For standalone highlighting, use `createLexicalPlugin({ theme })` as the only syntax plugin. For a snippet, pass `theme` to `highlightLexical(text, { language: 'tsx', theme })`. The lexer infers a short scope stack from nearby text. The parser can still change colors for nested expressions and injected languages.

## Paint has limits

`::highlight()` supports a restricted set of paint properties. It cannot set font weight, font style or text layout. Themes can change syntax colours; bold and italic syntax styles need a different rendering contract.

Widgets, row content and gutter markers use DOM contributions because they need content or layout. Keep a decoration's coordinates tied to the document version it describes.

## Input and browser support

The EditContext input route is Chromium-specific. Highlight painting and highlighting engines also have Firefox and WebKit tests, but that does not establish full editor parity across those browsers. Verify your application's browser matrix.

Screen-reader completeness has no published audit. Test keyboard navigation and assistive technology on your required browsers before adopting the editor for those workflows.

The [browser virtualization design](https://github.com/ShaulLavo/singapore/blob/main/docs/display/browser-virtualization.md) explains mounted rows and browser-owned geometry.
