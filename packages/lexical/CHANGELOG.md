# @singapore-editor/lexical

## 0.1.6

### Patch Changes

- Updated dependencies [bc6b78f]
  - @singapore-editor/dom@0.2.27
  - @singapore-editor/core@0.2.23

## 0.1.5

### Patch Changes

- Updated dependencies [fb70a53]
  - @singapore-editor/core@0.2.22
  - @singapore-editor/dom@0.2.26

## 0.1.4

### Patch Changes

- Updated dependencies [a8e2e6c]
- Updated dependencies [6c05810]
  - @singapore-editor/dom@0.2.25
  - @singapore-editor/core@0.2.21

## 0.1.3

### Patch Changes

- Updated dependencies [21a1b14]
- Updated dependencies [f62fe04]
  - @singapore-editor/dom@0.2.24

## 0.1.2

### Patch Changes

- Updated dependencies [242c71f]
  - @singapore-editor/dom@0.2.23

## 0.1.1

### Patch Changes

- 66cdb70: Add optional synchronous highlighting for JavaScript, JSX, TypeScript, TSX, Rust, Python, C, C++, Zig, Go, Java, C#, CSS, JSON and JSONC. Use `createLexicalPlugin()` alone or `createLexicalPlugin({ mode: 'preview' })` alongside Tree-sitter or Shiki. Import selected languages from `@singapore-editor/lexical/languages` for smaller bundles or pass `lexicalSource(language)` to `syntaxHighlighting` on the same editor.

  Import `createVscodeLexicalTheme` from `@singapore-editor/lexical/vscode` to use the same VS Code token rules for synchronous snippets, the standalone plugin and the preview before Tree-sitter.

  Allow standalone highlighting on read-only diffs and preview colors while a split diff waits for its original syntax. Supply `viewportHighlight: { languageId, filename }` to color excerpts independently of the document parser. Use `editor.releaseHostTokens()` to return coloring to installed plugins without replacing the text. Markdown previews can supply `previewCode` to color fenced code until `highlightCode` answers. Repainting syntax spans now preserves the focused textarea's caret.

- Updated dependencies [25ab86e]
- Updated dependencies [77f9f2d]
- Updated dependencies [cbea92c]
- Updated dependencies [94e623d]
- Updated dependencies [66cdb70]
- Updated dependencies [bc331ac]
- Updated dependencies [12fdc4c]
- Updated dependencies [dd46c56]
- Updated dependencies [c05c90a]
- Updated dependencies [9dca05e]
- Updated dependencies [7b73c62]
- Updated dependencies [c75e8b2]
  - @singapore-editor/core@0.2.20
  - @singapore-editor/dom@0.2.22
