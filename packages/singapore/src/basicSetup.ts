import { multiCursor, type EditorPlugin } from '@singapore-editor/dom'
import { folding, lineNumbers } from '@singapore-editor/gutters'

/** A shared list of inert requests. The view owns all installed state. */
export const basicSetup: readonly EditorPlugin[] = [
  /* @__PURE__ */ lineNumbers(),
  /* @__PURE__ */ folding(),
  /* @__PURE__ */ multiCursor(),
]
