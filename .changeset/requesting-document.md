---
'@singapore-editor/typescript-lsp': patch
---

Keep TypeScript 6 navigation, references and edits in the requesting document when two open paths share the same source and text. Requests from other files still use the most recently edited or opened path.
