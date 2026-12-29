---
'@singapore-editor/lsp': patch
---

Pass `document.lineStarts` directly to `decodeSemanticTokens` to decode a range without building an array of offsets for the whole file. Existing arrays still work.
