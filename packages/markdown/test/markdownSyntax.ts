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
export const markdownSyntaxPlugin: EditorPlugin = syntaxPlugin(() => Promise.resolve())

/** The same provider, except that analyses requested while held wait for `release`. */
export class HeldMarkdownSyntax {
  readonly plugin: EditorPlugin = syntaxPlugin(() => this.gate)
  private gate: Promise<void> = Promise.resolve()
  private open: () => void = () => undefined

  hold(): void {
    this.gate = new Promise((resolve) => {
      this.open = resolve
    })
  }

  release(): void {
    this.open()
  }
}

function syntaxPlugin(ready: () => Promise<void>): EditorPlugin {
  return {
    activate: (context) =>
      context.registerSyntaxProvider(
        {
          operation: createEditorStructuralOperation(() => markdownSyntaxSession(ready)),
        },
        createEditorSyntaxController,
      ),
  }
}

function markdownSyntaxSession(ready: () => Promise<void>): EditorSyntaxRuntime {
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
    analyze: async (read) => {
      await ready()
      return parse(read.text.readRange(0, read.text.length))
    },
    getResult: () => result,
    getTokens: () => [],
    getSnapshotVersion: () => 0,
    dispose: () => doc.dispose(),
  }
}
