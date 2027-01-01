---
'@singapore-editor/core': patch
'@singapore-editor/dom': patch
---

Keep carets, selections and tracked ranges at the edge of text that is replaced beside them. With `a` selected in `axb`, replacing `x` with `y` used to select `ay`, and the next keystroke deleted both.

`applyEdits` has a `takesInReplacedText` option for an edit whose selections should take in the replaced text they touch.
