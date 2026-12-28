---
'@singapore-editor/lsp': patch
---

Catch `LspRequestTimeoutError` and read its `method` to identify a timed-out request. The client now asks the server to cancel expired work and ignores replies that arrive during cancellation.
