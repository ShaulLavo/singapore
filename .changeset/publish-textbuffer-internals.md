---
"@singapore-editor/textbuffer": patch
"@singapore-editor/collab": patch
---

Publish `@singapore-editor/textbuffer`'s explicit `./internals` subpath export (introduced in #236) and update dependent packages so npm consumers of `@singapore-editor/core` and `@singapore-editor/collab` resolve `@singapore-editor/textbuffer/internals`.
