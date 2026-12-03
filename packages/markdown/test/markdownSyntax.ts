import {
  createEmptySyntaxResult,
  type EditorSyntaxResult,
  type EditorSyntaxRuntime,
} from '@singapore-editor/core'
import { createEditorStructuralOperation } from '@singapore-editor/core/internals'
import { createEditorSyntaxController, type EditorPlugin } from '@singapore-editor/dom'
import { MarkdownDocument } from 'tree-sitter-md'

/**
 * A syntax provider that parses the whole document with tree-sitter-md on every analysis and
 * publishes its decorations and link targets. Call tree-sitter-md's `init()` before activating it.
 */
export const markdownSyntaxPlugin: EditorPlugin = {
  activate: (context) =>
    context.registerSyntaxProvider(
      {
        operation: createEditorStructuralOperation(() => markdownSyntaxSession()),
      },
      createEditorSyntaxController,
    ),
}

function markdownSyntaxSession(): EditorSyntaxRuntime {
  const doc = new MarkdownDocument({ frontmatter: true })
  let result = createEmptySyntaxResult()
  const parse = (text: string): EditorSyntaxResult => {
    doc.setText(text)
    result = {
      ...createEmptySyntaxResult(),
      records: {
        languageId: 'markdown',
        data: doc.decorations(0, text.length),
        linkTargets: doc.linkTargets(0, text.length),
      },
    }
    return result
  }
  return {
    foldingSupport: 'supported',
    analyze: async (read) => parse(read.text.readRange(0, read.text.length)),
    getResult: () => result,
    getTokens: () => [],
    getSnapshotVersion: () => 0,
    dispose: () => doc.dispose(),
  }
}
