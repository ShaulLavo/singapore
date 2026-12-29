import type { LanguageService, LanguageServiceOptions } from 'ts-rust-wasm/core'
import type { OptionalVersionedTextDocumentIdentifier } from 'vscode-languageserver-protocol'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Method } from '../src/version7/bridge'
import { RustSession } from '../src/version7/rustSession'
import {
  DELETE_WORKSPACE_FILES,
  SET_WORKSPACE_FILES,
  UPSERT_WORKSPACE_FILES,
} from '../src/worker/customMethods'
import {
  JSON_RPC_VERSION as jsonrpc,
  REQUEST_FAILED,
  type JsonRpcRequestId,
} from '../src/worker/protocol'

const source = { path: '/repo/index.ts', text: 'export const value = 1' }
const uri = 'file://' + source.path
const report = { kind: 'full', items: [] }
const position = { line: 0, character: 13 }
const edits = [{ range: { start: position, end: { line: 0, character: 18 } }, newText: 'next' }]

function pause<T>(value: T) {
  let enter!: () => void
  let release!: () => void
  const started = new Promise<void>((resolve) => {
    enter = resolve
  })
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  async function wait() {
    enter()
    await pending
    return value
  }
  return { started, release, wait }
}

function worker() {
  const service = {
    request: vi.fn<LanguageService['request']>().mockResolvedValue(report),
    updateFiles: vi.fn<LanguageService['updateFiles']>().mockResolvedValue(undefined),
    deleteFiles: vi.fn<LanguageService['deleteFiles']>().mockResolvedValue(undefined),
    dispose: vi.fn<LanguageService['dispose']>().mockResolvedValue(undefined),
  }
  const create = vi
    .fn<(options: LanguageServiceOptions) => Promise<LanguageService>>()
    .mockResolvedValue(service)
  const messages: unknown[] = []
  const fatal = vi.fn()
  const close = vi.fn()
  const session = new RustSession({
    create,
    fatal,
    close,
    post: (message) => messages.push(message),
  })
  const send = (method: string, params?: unknown, id?: JsonRpcRequestId) =>
    session.receive(
      id === undefined ? { jsonrpc, method, params } : { jsonrpc, id, method, params },
    )
  const initialize = (initializationOptions = {}) =>
    send(Method.Initialize, { rootUri: 'file:///repo', capabilities: {}, initializationOptions }, 1)
  const diagnostic = (id: JsonRpcRequestId) =>
    send(Method.Diagnostic, { textDocument: { uri } }, id)
  const open = (uri: string, text: string, version: number) =>
    send(Method.Open, { textDocument: { uri, languageId: 'typescript', text, version } })
  onTestFinished(async () => {
    await send(Method.Exit)
  })
  return { service, create, messages, fatal, close, send, initialize, diagnostic, open }
}

async function connect(options = {}) {
  const client = worker()
  await client.initialize(options)
  expect(client.messages).toMatchObject([{ id: 1, result: { capabilities: expect.any(Object) } }])
  client.messages.length = 0
  return client
}

function renameEdit(uri: string, version: number | null) {
  return { documentChanges: [{ textDocument: { uri, version }, edits }] }
}

it('keeps URI-keyed edits bound to the only draft the compiler saw', async () => {
  const path = '/repo/link.ts'
  const alias = 'file://' + path
  const { service, send, open, messages } = await connect({
    canonicalPaths: { [path]: source.path },
  })
  await send(SET_WORKSPACE_FILES, { files: [source, { ...source, path }] })
  await open(alias, 'export const value = 42', 8)
  const changes = { [uri]: edits }
  const answer = pause({ changes })
  service.request.mockImplementationOnce(answer.wait)
  const pending = send(
    Method.Rename,
    { textDocument: { uri: alias }, position, newName: 'next' },
    2,
  )
  await answer.started
  const close = send(Method.Close, { textDocument: { uri: alias } })
  answer.release()
  await Promise.all([pending, close])
  expect(messages).toEqual([{ jsonrpc, id: 2, result: { changes: { [alias]: edits } } }])
  await open(alias, source.text, 9)
  service.request.mockResolvedValueOnce([{ title: 'Fix', edit: { changes } }])
  await send(Method.CodeAction, { textDocument: { uri } }, 3)
  expect(messages.at(-1)).toEqual({
    jsonrpc,
    id: 3,
    result: [{ title: 'Fix', edit: { changes: { [alias]: edits } } }],
  })
})

it('uses the requesting version for local edits and the latest draft for other files', async () => {
  const link = '/repo/link.ts'
  const other = { ...source, path: '/repo/other.ts' }
  const mirror = '/repo/mirror.ts'
  const { service, send, open, messages } = await connect({
    canonicalPaths: { [link]: source.path, [mirror]: other.path },
  })
  await send(SET_WORKSPACE_FILES, {
    files: [source, { ...source, path: link }, other, { ...other, path: mirror }],
  })
  const requested = 'file://' + link
  const otherUri = 'file://' + other.path
  const latest = 'file://' + mirror
  await open(requested, source.text, 3)
  await open(uri, source.text, 8)
  await open(otherUri, other.text, 2)
  await open(latest, other.text, 5)
  const action = (...targets: OptionalVersionedTextDocumentIdentifier[]) => [
    {
      title: 'Fix both',
      edit: { documentChanges: targets.map((textDocument) => ({ textDocument, edits })) },
    },
  ]
  service.request.mockResolvedValueOnce(
    action({ uri, version: null }, { uri: otherUri, version: null }),
  )
  await send(Method.CodeAction, { textDocument: { uri: requested } }, 2)
  const result = action({ uri: requested, version: 3 }, { uri: latest, version: 5 })
  expect(messages).toEqual([{ jsonrpc, id: 2, result }])
})

it('rejects two edit paths for one open file without losing either set of edits', async () => {
  const path = '/repo/link.ts'
  const alias = 'file://' + path
  const { service, send, open, messages } = await connect({
    canonicalPaths: { [path]: source.path },
  })
  await send(SET_WORKSPACE_FILES, { files: [source, { ...source, path }] })
  await open(alias, source.text, 1)
  service.request.mockResolvedValueOnce({ changes: { [uri]: edits, [alias]: edits } })
  await send(Method.Rename, { textDocument: { uri: alias }, position, newName: 'next' }, 2)
  expect(messages).toMatchObject([{ id: 2, error: { code: REQUEST_FAILED } }])
})

it('binds a delayed rename to the original version and package before retargeting the link', async () => {
  const { send, open, service, messages } = await connect({ expectWorkspace: true })
  const manifest = { path: '/repo/package.json', text: '{"name":"pkg"}' }
  const other = { ...source, path: '/other/index.ts' }
  const otherManifest = { ...manifest, path: '/other/package.json' }
  const alias = '/node_modules/pkg/index.ts'
  const link = 'file://' + alias
  const rename = { textDocument: { uri: link }, position, newName: 'next' }
  await open(link, source.text, 3)
  await send(SET_WORKSPACE_FILES, { files: [manifest, source, otherManifest, other] })

  const first = pause(renameEdit(uri, null))
  service.request
    .mockImplementationOnce(first.wait)
    .mockResolvedValueOnce(renameEdit('file://' + other.path, null))
  const pending = send(Method.Rename, rename, 2)
  await first.started
  const change = send(Method.Change, {
    textDocument: { uri: link, version: 4 },
    contentChanges: [{ text: source.text }],
  })
  const replace = send(SET_WORKSPACE_FILES, { files: [otherManifest, other, manifest, source] })
  const next = send(Method.Rename, rename, 3)
  first.release()
  await Promise.all([pending, change, replace, next])

  expect(messages).toEqual([
    { jsonrpc, id: 2, result: renameEdit(link, 3) },
    { jsonrpc, id: 3, result: renameEdit(link, 4) },
  ])
  expect(service.request.mock.calls).toEqual([
    [Method.Rename, rename],
    [Method.Rename, rename],
  ])
  expect(service.updateFiles).toHaveBeenNthCalledWith(1, expect.any(Map), {
    openFiles: [alias],
    canonicalPaths: { [alias]: source.path, '/node_modules/pkg/package.json': manifest.path },
  })
  expect(service.updateFiles).toHaveBeenLastCalledWith(new Map(), {
    canonicalPaths: { [alias]: other.path, '/node_modules/pkg/package.json': otherManifest.path },
  })
})

it('sends open and closed membership even when the document matches disk', async () => {
  const { send, open, diagnostic, service, messages } = await connect()
  await send(SET_WORKSPACE_FILES, { files: [source] })
  await diagnostic(2)
  await open(uri, source.text, 1)
  await diagnostic(3)
  await send(Method.Close, { textDocument: { uri } })
  await diagnostic(4)

  expect(service.updateFiles.mock.calls).toEqual([
    [new Map([[source.path, source.text]]), { openFiles: [], canonicalPaths: {} }],
    [new Map(), { openFiles: [source.path] }],
    [new Map(), { openFiles: [] }],
  ])
  expect(messages).toEqual([2, 3, 4].map((id) => ({ jsonrpc, id, result: report })))
})

it('drops an overlay closed while its backing is absent and restores the link to the new disk text', async () => {
  const alias = { path: '/repo/link.ts', text: 'fallback' }
  const canonicalPaths = { [alias.path]: source.path }
  const { send, open, diagnostic, service } = await connect({ canonicalPaths })
  await send(SET_WORKSPACE_FILES, { files: [source, alias] })
  await open(uri, 'draft', 2)
  await diagnostic(2)
  expect(service.updateFiles).toHaveBeenLastCalledWith(
    new Map([
      [source.path, 'draft'],
      [alias.path, 'draft'],
    ]),
    { openFiles: [source.path], canonicalPaths },
  )
  await send(DELETE_WORKSPACE_FILES, { paths: [source.path] })
  await diagnostic(3)
  expect(service.deleteFiles).not.toHaveBeenCalled()
  expect(service.updateFiles).toHaveBeenLastCalledWith(new Map([[alias.path, alias.text]]), {
    canonicalPaths: {},
  })
  await send(Method.Close, { textDocument: { uri } })
  await diagnostic(4)
  expect(service.deleteFiles).toHaveBeenCalledExactlyOnceWith([source.path])
  expect(service.updateFiles).toHaveBeenLastCalledWith(new Map(), { openFiles: [] })

  await send(UPSERT_WORKSPACE_FILES, { files: [{ ...source, text: 'restored' }] })
  await diagnostic(5)
  expect(service.updateFiles).toHaveBeenLastCalledWith(
    new Map([
      [source.path, 'restored'],
      [alias.path, 'restored'],
    ]),
    { canonicalPaths },
  )
})

it('cancels a request before the first seed without dropping the buffered open', async () => {
  const { send, open, diagnostic, service, messages } = await connect({ expectWorkspace: true })
  await open(uri, 'draft', 1)
  await diagnostic('cancelled')
  await send(Method.Cancel, { id: 'cancelled' })
  await diagnostic(2)
  expect(service.request).not.toHaveBeenCalled()
  await send(SET_WORKSPACE_FILES, { files: [source] })
  expect(service.updateFiles).toHaveBeenCalledExactlyOnceWith(new Map([[source.path, 'draft']]), {
    openFiles: [source.path],
    canonicalPaths: {},
  })
  expect(service.request).toHaveBeenCalledTimes(1)
  expect(messages).toEqual([{ jsonrpc, id: 2, result: report }])
})

it('distinguishes a new request that reuses a cancelled ID before the workspace seed', async () => {
  const { send, diagnostic, messages, service } = await connect({ expectWorkspace: true })
  await send(Method.Rename, { textDocument: { uri }, position, newName: 'next' }, 2)
  await send(Method.Cancel, { id: 2 })
  await diagnostic(2)
  await send(SET_WORKSPACE_FILES, { files: [source] })
  expect(service.request).toHaveBeenCalledExactlyOnceWith(Method.Diagnostic, {
    textDocument: { uri },
  })
  expect(messages).toEqual([{ jsonrpc, id: 2, result: report }])
})

it('skips a cancelled request after a pending file update finishes', async () => {
  const { send, diagnostic, service, messages } = await connect()
  const update = pause(undefined)
  service.updateFiles.mockImplementationOnce(update.wait)
  await send(SET_WORKSPACE_FILES, { files: [source] })
  const pending = diagnostic(2)
  await update.started
  const cancel = send(Method.Cancel, { id: 2 })
  update.release()
  await Promise.all([pending, cancel, diagnostic(3)])
  expect(service.updateFiles).toHaveBeenCalledTimes(1)
  expect(service.request).toHaveBeenCalledTimes(1)
  expect(messages).toEqual([{ jsonrpc, id: 3, result: report }])
})

it('suppresses an in-flight reply and still answers the next request', async () => {
  const { send, diagnostic, service, messages } = await connect()
  const answer = pause(report)
  service.request.mockImplementationOnce(answer.wait)
  const pending = diagnostic(2)
  await answer.started
  const next = diagnostic(3)
  const cancel = send(Method.Cancel, { id: 2 })
  answer.release()
  await Promise.all([pending, next, cancel])
  expect(service.request).toHaveBeenCalledTimes(2)
  expect(messages).toEqual([{ jsonrpc, id: 3, result: report }])
})

it('disposes a service that finishes initializing after exit without posting a reply', async () => {
  const { create, service, send, close, messages, initialize } = worker()
  const loading = pause(service)
  create.mockImplementationOnce(loading.wait)
  const pending = initialize()
  await loading.started
  const exit = send(Method.Exit)
  loading.release()
  await Promise.all([pending, exit])
  expect(service.dispose).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
  expect(messages).toEqual([])
})

it('suppresses the pending shutdown reply on exit and disposes only once', async () => {
  const { service, send, close, messages } = await connect()
  const disposal = pause(undefined)
  service.dispose.mockImplementationOnce(disposal.wait)
  const pending = send(Method.Shutdown, null, 2)
  await disposal.started
  const exit = send(Method.Exit)
  disposal.release()
  await Promise.all([pending, exit])
  expect(service.dispose).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
  expect(messages).toEqual([])
})

it('only converts explicit diagnostic membership misses into an empty report', async () => {
  const { service, send, diagnostic, messages } = await connect()
  const miss = { code: REQUEST_FAILED, message: 'Excluded', data: { outsideProject: true } }
  const config = { code: REQUEST_FAILED, message: 'TS18003: No inputs were found' }
  const syntax = {
    kind: 'full',
    items: [
      { code: 1003, message: 'Identifier expected.', range: { start: position, end: position } },
    ],
  }
  service.request
    .mockRejectedValueOnce(miss)
    .mockRejectedValueOnce(config)
    .mockRejectedValueOnce(miss)
    .mockResolvedValueOnce(syntax)
  await diagnostic(2)
  await diagnostic(3)
  await send(Method.Rename, { textDocument: { uri }, position, newName: 'next' }, 4)
  await diagnostic(5)
  expect(messages).toEqual([
    { jsonrpc, id: 2, result: report },
    { jsonrpc, id: 3, error: config },
    { jsonrpc, id: 4, error: miss },
    { jsonrpc, id: 5, result: syntax },
  ])
})

it('reports a failed initialization once and ignores queued messages', async () => {
  const { create, fatal, initialize, diagnostic, messages } = worker()
  const failure = new Error('Could not load the compiler')
  create.mockRejectedValueOnce(failure)
  await Promise.all([initialize(), diagnostic(2)])
  expect(fatal).toHaveBeenCalledExactlyOnceWith(failure)
  expect(messages).toEqual([])
})

it('stops serving queued and later requests after a fatal compiler error', async () => {
  const { service, fatal, diagnostic, messages } = await connect()
  const failure = Object.assign(new Error('Compiler trapped'), { fatal: true })
  service.request.mockRejectedValueOnce(failure)
  await Promise.all([diagnostic(2), diagnostic(3)])
  await diagnostic(4)
  expect(service.request).toHaveBeenCalledTimes(1)
  expect(fatal).toHaveBeenCalledExactlyOnceWith(failure)
  expect(messages).toEqual([])
})
