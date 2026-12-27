---
'@singapore-editor/dom': minor
'@singapore-editor/singapore': minor
'@singapore-editor/gutters': minor
'@singapore-editor/tree-sitter-languages': minor
'@singapore-editor/diff': patch
'@singapore-editor/react': patch
'@singapore-editor/solid': patch
---

The root editor accepts nested plugin lists and conditional entries. Use `update` to change individual settings or replace the list, and `add` to own a separate group with `replace` and `dispose`. The editor and framework bindings accept `readOnly` and `ariaLabel`. The editor also exposes `getText`, `undo`, `redo` and `setLanguage`.

Import `lineNumbers` from the umbrella package and `typescript` from the TypeScript grammar subpath. A single language plugin selects the language for unnamed text. Supply `languageId: null` to keep it plain. Text provided with `defaultText` now starts syntax highlighting immediately. Paint capture loads with its plugin.
