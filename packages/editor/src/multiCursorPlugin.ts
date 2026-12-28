import { MultiCursorController } from './editor/input/multiCursorController'
import { EDITOR_MULTI_CURSOR } from './editor/input/multiCursorSupport'
import type { EditorPlugin } from './plugins'

const cursors: EditorPlugin = {
  name: EDITOR_MULTI_CURSOR.id,
  requiresRows: true,
  activate: (context) =>
    context.registerCapabilityContribution({
      createContribution: (editor) =>
        editor.registerFeature(EDITOR_MULTI_CURSOR, MultiCursorController),
    }),
}

/** Add carets by Alt-click, column selection and occurrence or adjacent-line commands. */
export function multiCursor(): EditorPlugin {
  return cursors
}
