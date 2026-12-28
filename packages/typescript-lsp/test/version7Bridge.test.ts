import { expect, it, vi } from 'vitest'
import { FakeWorker } from '../../lsp/test/fakes'
import {
  createTypeScriptLspPlugin,
  createTypeScriptLspWorkerOwner,
  TypeScriptVersion,
} from '../src'
import { createTypeScriptLspServerSession } from '../src/server'
import { CommandBridge } from '../src/version7/bridge'
import type { ProjectFiles } from '../src/version7/files'
import {
  DELETE_WORKSPACE_FILES,
  SET_WORKSPACE_FILES,
  UPSERT_WORKSPACE_FILES,
} from '../src/worker/customMethods'

function connect(expectWorkspace: boolean) {
  const post = vi.fn()
  const sent: { method?: string; params?: unknown }[] = []
  let current: ProjectFiles | undefined
  const bridge = new CommandBridge({
    start(files, cwd) {
      expect(cwd).toBe('/folder')
      current = files
    },
    send(message) {
      sent.push(JSON.parse(message))
    },
    post,
  })
  bridge.receive({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      rootUri: 'file:///folder',
      initializationOptions: { expectWorkspace, runExternalCode: true },
    },
  })
  expect(sent[0]?.params).toMatchObject({ initializationOptions: { runExternalCode: false } })
  expect(sent).toHaveLength(1)
  bridge.receive(JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} }))
  return { bridge, sent, post, files: current! }
}

it('keeps the selected server version on the worker and socket paths', () => {
  const factory = vi.fn(() => new FakeWorker())
  const worker = createTypeScriptLspWorkerOwner({ workerFactory: factory })
  const server = createTypeScriptLspServerSession({
    workerFactory: factory,
    version: TypeScriptVersion.Six,
    send: vi.fn(),
  })
  expect(factory.mock.calls).toEqual([[TypeScriptVersion.Seven], [TypeScriptVersion.Six]])
  worker.dispose()
  server.dispose()
  expect(factory.mock.results.every(({ value }) => value.terminated)).toBe(true)
})

it('reports unsupported version choices and JavaScript compiler options before starting', () => {
  const workerFactory = vi.fn(() => new FakeWorker())
  expect(() =>
    createTypeScriptLspPlugin({ version: 5 as TypeScriptVersion, workerFactory }),
  ).toThrow(/version/)
  expect(() =>
    createTypeScriptLspPlugin({
      version: TypeScriptVersion.Seven,
      // @ts-expect-error Only 6 accepts compiler overrides.
      compilerOptions: { strict: true },
      workerFactory,
    }),
  ).toThrow(/configuration/)
  expect(() =>
    createTypeScriptLspPlugin({
      version: TypeScriptVersion.Seven,
      // @ts-expect-error A 7 worker has a fixed library source.
      libraryFiles: 'cdn',
      workerFactory,
    }),
  ).toThrow(/bundled/)
  // @ts-expect-error A diagnostic delay requires an explicit selection of 6.
  expect(() => createTypeScriptLspPlugin({ diagnosticDelayMs: 0, workerFactory })).toThrow(
    /Select TypeScript 6/,
  )
  expect(workerFactory).not.toHaveBeenCalled()
})

it('loads the backing set before releasing the first open overlay, then sends watched changes', () => {
  const { bridge, sent, files } = connect(true)
  const file = { path: 'folder/a.ts', text: 'disk' }
  const uri = 'file:///folder/a.ts'
  const open = {
    jsonrpc: '2.0',
    method: 'textDocument/didOpen',
    params: { textDocument: { uri, languageId: 'typescript', version: 1, text: 'mine' } },
  }
  bridge.receive(open)
  expect(sent).toHaveLength(1)
  bridge.receive({ method: SET_WORKSPACE_FILES, params: { files: [file] } })
  expect(files.fs.lookup('/folder/a.ts')?.type).toBe('file')
  expect(sent.map((m) => m.method)).toEqual(['initialize', 'initialized', open.method])
  expect(sent.at(-1)).toEqual(open)
  bridge.receive({
    method: UPSERT_WORKSPACE_FILES,
    params: { files: [{ ...file, text: 'theirs' }] },
  })
  bridge.receive({ method: DELETE_WORKSPACE_FILES, params: { paths: [file.path] } })
  expect(sent.slice(3)).toEqual(
    [2, 3].map((type) => ({
      jsonrpc: '2.0',
      method: 'workspace/didChangeWatchedFiles',
      params: { changes: [{ uri, type }] },
    })),
  )
})

it('does not require a seed from a direct client and accepts an empty plugin seed', () => {
  const direct = connect(false)
  expect(direct.sent.at(-1)?.method).toBe('initialized')
  const plugin = connect(true)
  plugin.bridge.receive({ method: SET_WORKSPACE_FILES, params: { files: [] } })
  expect(plugin.sent).toEqual(direct.sent)
})

it('answers the fixed configuration registration when no view is attached', () => {
  const { bridge, post, sent } = connect(false)
  const request = {
    jsonrpc: '2.0',
    method: 'client/registerCapability',
    id: 'config',
    params: { registrations: [{ method: 'workspace/didChangeConfiguration' }] },
  }
  bridge.answer(JSON.stringify(request))
  expect(post).not.toHaveBeenCalled()
  expect(sent.at(-1)).toEqual({ jsonrpc: '2.0', id: 'config', result: null })
  const other = { ...request, id: 'refresh', method: 'workspace/diagnostic/refresh' }
  bridge.answer(JSON.stringify(other))
  expect(post).toHaveBeenCalledExactlyOnceWith(other)
})

it('releases shutdown in order when the plugin closes before its promised seed', () => {
  const { bridge, sent } = connect(true)
  bridge.receive({ jsonrpc: '2.0', id: 2, method: 'shutdown' })
  expect(sent.map((m) => m.method)).toEqual(['initialize', 'initialized', 'shutdown'])
  bridge.receive({ jsonrpc: '2.0', method: 'exit' })
  expect(sent.at(-1)?.method).toBe('exit')
  expect(bridge.exiting).toBe(true)
})

it.each([{ compilerOptions: {} }, { diagnosticDelayMs: 0 }, { libraryFiles: 'cdn' }])(
  'reports a 6-only option on direct initialization with %j',
  (initializationOptions) => {
    const host = { start: vi.fn(), send: vi.fn(), post: vi.fn() }
    const bridge = new CommandBridge(host)
    const params = { rootUri: 'file:///', initializationOptions }
    expect(() => bridge.receive({ jsonrpc: '2.0', id: 1, method: 'initialize', params })).toThrow(
      /Select TypeScript 6/,
    )
    expect(host.start).not.toHaveBeenCalled()
  },
)
