---
'@singapore-editor/tree-sitter': patch
---

Treat `AbortError` from released document source scopes as normal worker cancellation rather than logging an optional-phase failure warning.
