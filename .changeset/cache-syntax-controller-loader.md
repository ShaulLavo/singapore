---
'@singapore-editor/dom': patch
---

Cache resolved lazy syntax controller loaders per binding so subsequent editors install the syntax controller synchronously and adopt ready retained syntax on their first render, and adopt ready retained structural analysis during syntax session reload.
