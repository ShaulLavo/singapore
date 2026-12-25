---
'@singapore-editor/dom': patch
---

Restore syntax highlights immediately when scrolling back through a large file. The editor keeps colors for previously highlighted ranges even after it releases their structural data. Changing the text, parse or theme clears the saved colors.
