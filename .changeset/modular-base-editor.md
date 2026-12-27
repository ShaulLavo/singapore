---
'@singapore-editor/dom': minor
'@singapore-editor/singapore': minor
'@singapore-editor/core': patch
'@singapore-editor/textbuffer': patch
'@singapore-editor/tree-sitter': patch
---

Add a small browser editor at `@singapore-editor/dom/base` and `@singapore-editor/singapore/base`. It supports plugins, shared buffers and virtualized editing. Import `folding()`, `lineNumbers()`, `multiCursor()` and `shortcuts()` separately or use the `basicSetup` preset. Add `syntaxHighlighting()` for viewport colors. Existing editor imports keep their behavior.

Reduce work during typing, startup and scrolling in the full editor. Share unchanged display rows across edits, skip line bodies when computing indentation folds and keep unused syntax providers out of plain builds. Store newline offsets in compact pages for large immutable text.

Start loading the active syntax provider while building the buffer. Send the bounded opening prefix to the syntax worker before transferring a large document in parts. Complete analysis still uses the full revision.
