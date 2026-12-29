---
'@singapore-editor/dom': patch
---

Only the editor with keyboard focus shows a caret. Switching panes hides the old caret and starts the new one in its visible phase, even if the cursor position did not change.
