---
'@singapore-editor/tree-sitter': patch
---

Added `highlight` counts (`documentCount`, `packCount`, and `themeCount`) to `TreeSitterWorkerRetentionSnapshot` so `inspectRetention()` reports live and released imported-theme highlighting sessions without eagerly loading scope-compat support.
