---
'@singapore-editor/lsp': patch
'@singapore-editor/typescript-lsp': patch
---

Ctrl-click and Command-click in TypeScript and JavaScript now skip keywords such as `export`, `function`, `interface`, and `return` when TypeScript points them at the enclosing declaration. Property names and recursive calls still link to their definitions. The TypeScript 6 worker now returns definition links when the client requests them.
