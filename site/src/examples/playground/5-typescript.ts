import { Editor, type EditorPlugin } from '@singapore-editor/dom'
import { createLexicalPlugin } from '@singapore-editor/lexical'
import { createTreeSitterLanguagePlugin } from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'
import { createLineGutterPlugin } from '@singapore-editor/gutters'
import { createEditorFindPlugin } from '@singapore-editor/find'
import { createTypeScriptLspPlugin } from '@singapore-editor/typescript-lsp'
import { MAIN_TS, MATH_TS } from './sample'

export function mountPlayground(
  element: HTMLElement,
  onError: (error: unknown) => void = console.error,
  extraPlugins: readonly EditorPlugin[] = [],
): Editor {
  const typescript = createTypeScriptLspPlugin({ uri: 'file:///src/main.ts', onError })
  typescript.setWorkspaceFiles([{ path: '/src/math.ts', text: MATH_TS }])
  const editor = new Editor(element, {
    theme: { type: 'dark', backgroundColor: '#23211d', foregroundColor: '#d6d1c6' },
    plugins: [
      createLexicalPlugin({ mode: 'preview' }),
      createTreeSitterLanguagePlugin(TREE_SITTER_LANGUAGE_CONTRIBUTIONS),
      createLineGutterPlugin(),
      createEditorFindPlugin(),
      typescript,
    ].concat(extraPlugins),
  })
  editor.setText(MAIN_TS, { languageId: 'typescript' })
  return editor
}
