---
'@singapore-editor/typescript-lsp': patch
---

Decline a rename when two TypeScript projects resolve the same source occurrence to different symbols. References still use the nearest matching project. A shared source that agrees in both projects can still be renamed.
