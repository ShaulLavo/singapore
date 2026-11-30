import { createEditorSyntaxController } from '../../src/editor/language/syntaxController'
import {
  createEditorStructuralOperation,
  type EditorStructuralOperationContext,
} from '@singapore-editor/core/internals'

import type { EditorPlugin } from '../../src/plugins'

import { createEmptySyntaxResult, type EditorSyntaxRuntime } from '@singapore-editor/core'

export function createEmptySyntaxRuntime(): EditorSyntaxRuntime {
  return {
    analyze: async () => createEmptySyntaxResult(),
    foldingSupport: 'unsupported',
    getResult: createEmptySyntaxResult,
    getTokens: () => [],
    getSnapshotVersion: () => 0,
    dispose: () => {},
  }
}

export function createSyntaxPlugin(
  open: (context: EditorStructuralOperationContext) => EditorSyntaxRuntime | null,
): EditorPlugin {
  const operation = createEditorStructuralOperation(open)
  return {
    activate: (context) =>
      context.registerSyntaxProvider({ operation }, createEditorSyntaxController),
  }
}
