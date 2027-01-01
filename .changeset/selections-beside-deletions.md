---
'@singapore-editor/core': patch
'@singapore-editor/dom': patch
'@singapore-editor/find': patch
'@singapore-editor/markdown': patch
'@singapore-editor/textbuffer': patch
---

Keep carets, selections and tracked ranges on their own text when text next to them is deleted, so typing and Replace All in a selection no longer reach text that was typed later.

`EditorTrackedRanges` has a `dispose()` method for the owner that replaces a set of ranges.
