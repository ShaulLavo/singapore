import { createEditorCapabilityToken } from '../featureTokens'
import type { EditorCommandId } from '../commands'
import type { MultiCursorController } from './multiCursorController'

export const EDITOR_MULTI_CURSOR =
  createEditorCapabilityToken<typeof MultiCursorController>('editor.multiCursor')

export const COLUMN_SELECTION_COMMANDS: ReadonlySet<EditorCommandId> = new Set([
  'cursorColumnSelectLeft',
  'cursorColumnSelectRight',
  'cursorColumnSelectUp',
  'cursorColumnSelectDown',
  'cursorColumnSelectPageUp',
  'cursorColumnSelectPageDown',
])
