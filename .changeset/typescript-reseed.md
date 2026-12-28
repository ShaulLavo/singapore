---
'@singapore-editor/typescript-lsp': patch
---

A reopened TypeScript view now sees changes made while its connection was idle on the first diagnostic check. Writes through a configured file alias also survive reconnects and project configuration changes.
