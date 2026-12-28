---
'@singapore-editor/typescript-lsp': patch
---

When two open paths point to the same file, TypeScript 6 now returns references and rename edits for the most recently opened or edited buffer. If the other buffer has different text, requests there return no edits until it becomes current.
