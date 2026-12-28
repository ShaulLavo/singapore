import { createEditorCapabilityToken } from '../featureTokens'
import type { EditorFolds } from '../editorFolds'

export const EDITOR_FOLDING = createEditorCapabilityToken<typeof EditorFolds>('editor.folding')
export const EDITOR_FOLD_MARKERS =
  createEditorCapabilityToken<typeof EditorFolds>('editor.fold-markers')
