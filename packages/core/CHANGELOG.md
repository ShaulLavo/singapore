# @singapore-editor/core

## 0.2.19

### Patch Changes

- Updated dependencies [26fca74]
  - @singapore-editor/textbuffer@0.2.10

## 0.2.18

### Patch Changes

- 56cfacb: Add atomic syntax theme replacement (`onDidCommitTheme`) and explicit syntax color revisions across document analysis and editor views for unified viewport-first Tree-sitter highlighting.

## 0.2.17

### Patch Changes

- 480088f: Render bold, italic, struck-through, and code spans in the Markdown editor while keeping their source editable. Markdown shares the active Tree-sitter worker, and inline replacement providers can compose on the same document.
