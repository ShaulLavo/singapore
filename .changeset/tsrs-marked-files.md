---
'@singapore-editor/typescript-lsp': patch
---

Update the TypeScript 7 tsrs worker to tsrs 0.1.6. Files that start with a byte order mark now get correct columns on their first line before they are opened, and formatting keeps the mark.
