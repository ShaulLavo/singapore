import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { Editor } from '@singapore-editor/dom'
import { expect, it, onTestFinished } from 'vitest'
import { createLanguageServerAdapterPlugin, LspConnectionPool } from '../../src/editor'
import type { LspClient } from '../../src/index'
import { FakeTransport } from '../fakes.ts'

const SOURCE = { documentId: 'one.txt', documentUri: 'file:///one.txt', languageId: 'plaintext' }
const OTHER = { documentId: 'two.txt', documentUri: 'file:///two.txt', languageId: 'plaintext' }
const RANGE = 'textDocument/semanticTokens/range'
const TEXT = 'const x = 1'

async function splitEditors() {
  const transport = new FakeTransport()
  const pool = new LspConnectionPool()
  const buffer = createEditorTextBuffer(TEXT)
  const clients: LspClient[] = []
  const editors: Editor[] = []
  onTestFinished(() => {
    for (const editor of editors) editor.dispose()
    pool.dispose()
    document.body.replaceChildren()
  })

  function mount() {
    const plugin = createLanguageServerAdapterPlugin({
      name: 'test.lsp',
      createTransport: () => transport,
      connectionProvider: pool.provider('project'),
      onConnected: ({ client }) => clients.push(client),
    })
    const editor = new Editor(document.body.appendChild(document.createElement('div')), {
      plugins: [plugin],
    })
    editors.push(editor)
    editor.attachSession(createEditorBufferSession(buffer), SOURCE)
    return editor
  }

  const left = mount()
  const right = mount()
  const init = JSON.parse(transport.sent[0] ?? '{}') as { id: number }
  transport.receive({
    jsonrpc: '2.0',
    id: init.id,
    result: { capabilities: { textDocumentSync: { openClose: true, change: 2 } } },
  })
  await expect.poll(() => clients.length).toBe(2)
  const client = clients.at(-1)
  if (!client) expect.unreachable('Missing client')
  expect(client).toBe(clients[0])
  return { left, right, client, transport }
}

it.each(['ready', 'pending'] as const)(
  'keeps a %s read current when the first split switches tabs during a range request',
  async (kind) => {
    const { left, right, client, transport } = await splitEditors()
    const uri = SOURCE.documentUri
    if (kind === 'pending') right.edit({ from: TEXT.length, to: TEXT.length, text: ';' })
    const prepared = client.workspace.prepareDocumentRequest(uri)
    expect(prepared.kind).toBe(kind)
    if (prepared.kind === 'unmanaged') expect.unreachable('Missing split source')
    const read = prepared.kind === 'pending' ? await prepared.ready : prepared.read
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: TEXT.length } }
    const request = client.requestHandle(RANGE, { textDocument: { uri }, range })
    expect(transport.sent.at(-1)).toContain(RANGE)
    left.openDocument({ ...OTHER, text: 'const y = 2' })
    await expect.poll(() => client.workspace.getDocument(OTHER.documentUri)).not.toBeNull()
    const result = { data: [0, 6, 1, 0, 0] }
    transport.receive({ jsonrpc: '2.0', id: request.id, result })
    await expect(request.response).resolves.toEqual(result)
    expect(client.workspace.getDocument(uri)?.textSnapshot).toBe(read.document.textSnapshot)
    expect(read.isCurrent()).toBe(true)

    right.edit({ from: 6, to: 7, text: 'z' })
    expect(read.isCurrent()).toBe(false)
  },
)

it('retires a split read when the last pane detaches, even after reopening identical text', async () => {
  const { left, right, client } = await splitEditors()
  const uri = SOURCE.documentUri
  const prepared = client.workspace.prepareDocumentRequest(uri)
  if (prepared.kind !== 'ready') expect.unreachable('Missing split source')
  left.detachSession()
  right.detachSession()
  expect(client.workspace.getDocument(uri)).toBeNull()
  expect(prepared.read.isCurrent()).toBe(false)

  right.openDocument({ ...SOURCE, text: TEXT })
  await expect.poll(() => client.workspace.getDocument(uri)).not.toBeNull()
  expect(prepared.read.isCurrent()).toBe(false)
})
