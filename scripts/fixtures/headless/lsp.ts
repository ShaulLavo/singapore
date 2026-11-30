import { createStringTextSnapshot, type PortableAbortSignal } from '@singapore-editor/core'
import { createPortableAbortController } from '@singapore-editor/core/internals'
import {
  arrayLspLineStarts,
  LspClient,
  LspRequestCancelledError,
  offsetToLspPosition,
  parseWorkspaceEdit,
  pathToFileUri,
  type LspTransport,
  type LspTransportHandler,
} from '@singapore-editor/lsp'

if (Reflect.has(globalThis, 'document')) throw new Error('Run the LSP probe without a DOM')

const uri = pathToFileUri('/test/a file.ts')
if (uri !== 'file:///test/a%20file.ts') throw new Error('LSP file URI encoding failed')
const text = 'let a = "😀"\na\n'
const position = offsetToLspPosition(text, text.indexOf('\n') + 1)
if (position.line !== 1 || position.character !== 0) throw new Error('LSP position mapping failed')
if (!parseWorkspaceEdit(null).ok) throw new Error('LSP workspace edit decoding failed')

const sent: string[] = []
let receive: LspTransportHandler | undefined
const transport: LspTransport = {
  send(message) {
    sent.push(message)
    const frame: unknown = JSON.parse(message)
    if (typeof frame !== 'object' || frame === null || !('method' in frame)) return
    if (frame.method !== 'initialize' || !('id' in frame)) return
    receive?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: frame.id,
        result: { capabilities: { textDocumentSync: { openClose: true, change: 2 } } },
      }),
    )
  },
  subscribe: (handler) => {
    receive = handler
  },
  unsubscribe: (handler) => {
    if (receive === handler) receive = undefined
  },
}

const client = new LspClient()
await client.connect(transport)
try {
  client.workspace.openDocumentSnapshot({
    uri,
    languageId: 'typescript',
    lineStarts: arrayLspLineStarts([0, text.indexOf('\n') + 1, text.length]),
    textSnapshot: createStringTextSnapshot(text),
    sourceRevision: 0,
    sourceSegment: {},
  })
  const cancellation = createPortableAbortController()
  const signal: PortableAbortSignal = {
    get aborted() {
      return cancellation.signal.aborted
    },
    get reason() {
      return cancellation.signal.reason
    },
    throwIfAborted: () => cancellation.signal.throwIfAborted(),
    addEventListener: (...args) => cancellation.signal.addEventListener(...args),
    removeEventListener: (...args) => cancellation.signal.removeEventListener(...args),
  }
  const request = client.requestHandle(
    'textDocument/hover',
    { textDocument: { uri }, position },
    { signal },
  )
  cancellation.abort()
  await request.response.then(
    () => {
      throw new Error('Cancelled LSP request resolved')
    },
    (error: unknown) => {
      if (!(error instanceof LspRequestCancelledError)) throw error
    },
  )
  if (!sent.some((message) => message.includes('"textDocument/didOpen"') && message.includes(uri)))
    throw new Error('LSP workspace did not publish the open document')
  const cancel = { jsonrpc: '2.0', method: '$/cancelRequest', params: { id: request.id } }
  if (!sent.includes(JSON.stringify(cancel)))
    throw new Error('LSP transport did not receive cancellation')
} finally {
  client.disconnect()
}
