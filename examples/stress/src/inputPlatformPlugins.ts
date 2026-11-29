import {
  type EditorPlugin,
  createBracketMatchPlugin,
  createDocumentLinkPlugin,
  createMergeConflictPlugin,
  createOccurrenceHighlightPlugin,
} from '@singapore-editor/dom'

import { createFoldGutterPlugin, createLineGutterPlugin } from '@singapore-editor/gutters'
import { createScopeLinesPlugin } from '@singapore-editor/scope-lines'

export function inputPlatformPlugins(analysis: boolean): EditorPlugin[] {
  const plugins = [createLineGutterPlugin()]
  if (!analysis) return plugins
  plugins.push(
    createMergeConflictPlugin(),
    createBracketMatchPlugin(),
    createOccurrenceHighlightPlugin(),
    createDocumentLinkPlugin(),
    createFoldGutterPlugin(),
    createScopeLinesPlugin(),
  )
  return plugins
}
