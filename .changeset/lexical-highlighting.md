---
'@singapore-editor/lexical': patch
'@singapore-editor/dom': patch
'@singapore-editor/diff': patch
'@singapore-editor/markdown': patch
---

Add optional synchronous highlighting for JavaScript, JSX, TypeScript, TSX, Rust, Python, C, C++, Zig, Go, Java, C#, CSS, JSON and JSONC. Use `createLexicalPlugin()` alone or `createLexicalPlugin({ mode: 'preview' })` alongside Tree-sitter or Shiki. Import selected languages from `@singapore-editor/lexical/languages` for smaller bundles or pass `lexicalSource(language)` to `syntaxHighlighting` on the same editor.

Import `createVscodeLexicalTheme` from `@singapore-editor/lexical/vscode` to use the same VS Code token rules for synchronous snippets, the standalone plugin and the preview before Tree-sitter.

Allow standalone highlighting on read-only diffs and preview colors while a split diff waits for its original syntax. Supply `viewportHighlight: { languageId, filename }` to color excerpts independently of the document parser. Use `editor.releaseHostTokens()` to return coloring to installed plugins without replacing the text. Markdown previews can supply `previewCode` to color fenced code until `highlightCode` answers. Repainting syntax spans now preserves the focused textarea's caret.
