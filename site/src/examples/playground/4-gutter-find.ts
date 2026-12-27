import { Editor } from '@singapore-editor/dom'
import { createLexicalPlugin } from '@singapore-editor/lexical'
import { createTreeSitterLanguagePlugin } from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'
import { createLineGutterPlugin } from '@singapore-editor/gutters'
import { createEditorFindPlugin } from '@singapore-editor/find'
import { MAIN_TS } from './sample'

export function mountPlayground(element: HTMLElement): Editor {
  const editor = new Editor(element, {
    theme: { type: 'dark', backgroundColor: '#23211d', foregroundColor: '#d6d1c6' },
    plugins: [
      createLexicalPlugin({ mode: 'preview' }),
      createTreeSitterLanguagePlugin(TREE_SITTER_LANGUAGE_CONTRIBUTIONS),
      createLineGutterPlugin(),
      createEditorFindPlugin(),
    ],
  })
  editor.openDocument({ documentId: '/src/main.ts', text: MAIN_TS, languageId: 'typescript' })
  return editor
}
