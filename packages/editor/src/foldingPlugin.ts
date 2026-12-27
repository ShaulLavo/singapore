import './editor/folding/placeholder.css'
import type { EditorGutterContribution, EditorPlugin, EditorPluginContext } from './plugins'
import { EditorFolds } from './editor/editorFolds'
import { EDITOR_FOLDING } from './editor/folding/support'

function registerFolding(context: EditorPluginContext) {
  return context.registerCapabilityContribution({
    createContribution: (editor) => editor.registerFeature(EDITOR_FOLDING, EditorFolds),
  })
}

const commands: EditorPlugin = {
  name: EDITOR_FOLDING.id,
  requiresRows: true,
  activate: (context) => context.acquireViewResource(registerFolding),
}

/** Install folding commands and optionally display a gutter supplied by the caller. */
export function createFoldingPlugin(gutter?: EditorGutterContribution): EditorPlugin {
  if (!gutter) return commands
  return {
    name: 'fold-gutter',
    requiresRows: true,
    activate: (context) => [
      context.acquireViewResource(registerFolding),
      context.registerGutterContribution(gutter),
    ],
  }
}
