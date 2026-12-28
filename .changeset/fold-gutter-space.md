---
'@singapore-editor/gutters': patch
---

The fold gutter leaves 8px between the fold button and the code. The button keeps its configured width. Setting `width: 0` removes both the button space and the gap.
