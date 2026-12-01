# @singapore-editor/core

## 0.2.18

### Patch Changes

- Include merged `main` updates since Release N in Release N+1: syntax provider color revision and atomic theme replacement (`onDidCommitTheme`), unified viewport-first Tree-sitter VS Code theming (`codeEditor({ languageTheme })`), partitioned virtualized view state domains, explicit `textbuffer` `./internals` export, and removal of the 2PC workspace replay engine.
- Updated dependencies
  - @singapore-editor/textbuffer@0.2.10

## 0.2.17

### Patch Changes

- 480088f: Render bold, italic, struck-through, and code spans in the Markdown editor while keeping their source editable. Markdown shares the active Tree-sitter worker, and inline replacement providers can compose on the same document.
