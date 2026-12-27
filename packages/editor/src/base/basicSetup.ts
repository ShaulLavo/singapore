import { folding } from './folding'
import { lineNumbers } from './lineNumbers'
import { multiCursor } from './multiCursor'
import { shortcuts } from './shortcuts'
import type { EditorPlugin } from './types'

export const basicSetup: readonly EditorPlugin[] = [
  /* @__PURE__ */ lineNumbers(),
  /* @__PURE__ */ folding(),
  /* @__PURE__ */ multiCursor(),
  /* @__PURE__ */ shortcuts(),
]
