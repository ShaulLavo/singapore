---
"@singapore-editor/dom": patch
---

Use `preparedVisibleRange()` in `EditorViewportSyntax.syntaxRangeAroundMountedRows()` while `view.isRenderingAtomically` is true so newly mounted and remounted editors synchronously adopt cached range tokens from a shared `EditorDocumentAnalysis` on attach without an uncolored first-frame flash.
