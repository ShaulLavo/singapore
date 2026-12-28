---
'@singapore-editor/lsp': patch
---

If a worker constructor throws, every caller waiting for that pooled language server now receives the startup error. A queued loading update can no longer hide the failure. The next caller can start a fresh connection.
