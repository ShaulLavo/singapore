---
'@singapore-editor/core': patch
---

Use `applyTextBufferEditGroup` to edit several local buffers in one call. A stale target rejects the whole group. Listeners see all committed edits, and each changed buffer gets one undo step.
