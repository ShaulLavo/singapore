---
'@singapore-editor/markdown': minor
'@singapore-editor/singapore': minor
---

Rename the public Markdown mode `visual` to `preview`. Update plugin and kit options and saved preferences to use `reveal` for writing or `preview` for reading. Existing Workbench 0.1.26 callers passing `visual` at runtime keep their editable formatting. The default remains `reveal`.
