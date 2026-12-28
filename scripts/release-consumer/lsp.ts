import { Editor } from '@singapore-editor/dom'
import type { LspClient } from '@singapore-editor/lsp'
import { createTypeScriptLspPlugin, TypeScriptVersion } from '@singapore-editor/typescript-lsp'

export async function qualifyPlainEditorLanguageServer(): Promise<boolean> {
  await qualifyServer()
  await qualifyServer(TypeScriptVersion.Six)
  return true
}

async function qualifyServer(version?: TypeScriptVersion): Promise<void> {
  const uri = 'file:///packed/main.ts'
  const host = document.createElement('div')
  host.style.height = '120px'
  document.body.append(host)
  const editor = new Editor(host)
  try {
    const client = await connectEditor(editor, uri, version)
    const actual = client.initializeResult?.serverInfo?.version
    const expected = version ?? TypeScriptVersion.Seven
    if (actual?.split('.')[0] !== String(expected))
      throw new Error(`Expected TypeScript ${expected}, received ${actual}`)
    const symbols = await client.request<readonly { readonly name: string }[]>(
      'textDocument/documentSymbol',
      { textDocument: { uri } },
    )
    if (!symbols.some((symbol) => symbol.name === 'packedAnswer'))
      throw new Error('Packed TypeScript worker did not see the plain editor text')
    if (editor.getState().documentId !== null)
      throw new Error('The LSP URI became the editor document ID')
  } finally {
    editor.dispose()
    host.remove()
  }
}

async function connectEditor(
  editor: Editor,
  uri: string,
  version?: TypeScriptVersion,
): Promise<LspClient> {
  const ready = Promise.withResolvers<void>()
  const connection = Promise.withResolvers<LspClient>()
  editor.addPlugin(
    createTypeScriptLspPlugin({
      version,
      uri,
      onConnectionCreated: ({ client }) => {
        connection.resolve(client)
      },
      onStatusChange: (status) => {
        if (status === 'ready') ready.resolve()
      },
      onError: (error) => {
        ready.reject(error)
      },
    }),
  )
  editor.setText('export const packedAnswer = 42', { languageId: 'typescript' })
  await ready.promise
  return connection.promise
}
