---
'@singapore-editor/collaboration': patch
---

Split history catch-up replies by encoded size as well as record count, so a late joiner can download several large edits without exceeding the WebRTC message limit and reconnecting in a loop.
