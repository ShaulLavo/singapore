# @singapore-editor/singapore

## 0.0.3

### Patch Changes

- Include merged `main` updates since Release N in Release N+1: syntax provider color revision and atomic theme replacement (`onDidCommitTheme`), unified viewport-first Tree-sitter VS Code theming (`codeEditor({ languageTheme })`), partitioned virtualized view state domains, explicit `textbuffer` `./internals` export, and removal of the 2PC workspace replay engine.
- Updated dependencies
- Updated dependencies [07ee793]
- Updated dependencies [07ee793]
  - @singapore-editor/core@0.2.18
  - @singapore-editor/dom@0.2.18
  - @singapore-editor/diff@0.2.18
  - @singapore-editor/markdown@0.2.18
  - @singapore-editor/tree-sitter@0.2.21
  - @singapore-editor/find@0.2.18
  - @singapore-editor/plugin-ui@0.2.18
  - @singapore-editor/react@0.2.18
  - @singapore-editor/solid@0.2.18
  - @singapore-editor/gutters@0.2.18

## 0.0.2

### Patch Changes

- 480088f: Render bold, italic, struck-through, and code spans in the Markdown editor while keeping their source editable. Markdown shares the active Tree-sitter worker, and inline replacement providers can compose on the same document.
- Updated dependencies [480088f]
- Updated dependencies [480088f]
  - @singapore-editor/diff@0.2.17
  - @singapore-editor/find@0.2.17
  - @singapore-editor/gutters@0.2.17
  - @singapore-editor/plugin-ui@0.2.17
  - @singapore-editor/react@0.2.17
  - @singapore-editor/solid@0.2.17
  - @singapore-editor/core@0.2.17
  - @singapore-editor/dom@0.2.17
  - @singapore-editor/markdown@0.2.17
  - @singapore-editor/tree-sitter@0.2.20
