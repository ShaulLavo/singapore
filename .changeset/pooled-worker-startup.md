---
'@singapore-editor/lsp': patch
---

The first caller to borrow a pooled language server now receives the startup error if the worker constructor throws. The next caller can start a fresh connection.
