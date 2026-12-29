---
'@singapore-editor/dom': patch
---

WebKit no longer closes the page when a type error lands on a word that also has a semantic color, or when several highlighted backgrounds overlap on one line. Overlapping highlights now stack in the same order in every browser.
