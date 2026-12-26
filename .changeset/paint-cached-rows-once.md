---
'@singapore-editor/dom': patch
'@singapore-editor/minimap': patch
'@singapore-editor/tree-sitter': patch
---

Use cached colors on the first paint pass when scrolling back to previously viewed rows. Keep pending syntax queries that cover the screen, cancel obsolete look-aheads that delay jumps, and send matching colors to the minimap worker before it draws a scroll frame.

Prepare the destination's colors during minimap drags. Tree-sitter now seeks to the start of a requested range when checking brackets and errors, saving a walk over earlier statements in large files.

Preview missing minimap colors from matching text on screen while dragging. Exact highlights replace the preview as they arrive.
