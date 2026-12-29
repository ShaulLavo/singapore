---
'@singapore-editor/markdown': patch
'@singapore-editor/singapore': patch
'@singapore-editor/dom': patch
'@singapore-editor/tree-sitter': patch
'@singapore-editor/find': patch
'@singapore-editor/gutters': patch
'@singapore-editor/minimap': patch
'@singapore-editor/scope-lines': patch
'@singapore-editor/spellcheck': patch
'@singapore-editor/plugin-ui': patch
'@singapore-editor/collaboration': patch
---

Markdown Preview now renders a read-only article. Use Source, Reveal or Visual for writing. Supply new content with `setText`, `syncText` or a shared buffer. The plugin and Markdown preset accept stream state, code highlighting and image resolution options. Images require explicit approval.

DOM plugins can mount a content view, observe `rowsSuspended` and opt into automatic suspension with `requiresRows`. View contributions can use `getRowTopForOffset` to locate an offscreen source row without moving the caret or scrolling. Tree-sitter exposes a revision-bound Markdown presentation reader.
