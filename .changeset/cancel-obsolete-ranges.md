---
'@singapore-editor/tree-sitter': patch
---

Stop abandoned range queries in the Tree-sitter worker on pages without shared memory. This reduces the wait for syntax highlighting after a fast scroll.
