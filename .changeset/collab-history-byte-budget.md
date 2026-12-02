---
'@singapore-editor/collaboration': patch
---

Split history catch-up replies by encoded size as well as record count, and cap the WebRTC send queue share that history replies may use, so a late joiner can download several large edits without the link closing and reconnecting in a loop.
