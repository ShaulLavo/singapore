# @singapore-editor/core

Singapore's portable document, selection, history, and syntax contracts.

## Install

```sh
bun add @singapore-editor/core
```

```ts
import { createEditorTextBuffer } from '@singapore-editor/core'

const buffer = createEditorTextBuffer('hello')
```

The `internals` entry exposes the document transaction and worker contracts
used by Singapore's host and feature packages. The browser editor lives in
`@singapore-editor/dom`.
