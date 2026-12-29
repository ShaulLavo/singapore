import { Editor, setHighlightRegistry } from '@singapore-editor/dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FakeWorker } from '../../lsp/test/fakes'
import {
  createTypeScriptLspPlugin,
  createTypeScriptLspWorkerOwner,
  defaultTypeScript7Engine,
  defaultTypeScriptVersion,
  TypeScript7Engine,
  typescriptLsp,
  TypeScriptVersion,
} from '../src'
import { createTypeScriptLspServerSession } from '../src/server'

const workers: ModuleWorker[] = []

class ModuleWorker extends FakeWorker {
  readonly file: string | undefined

  constructor(
    url: URL,
    readonly options: WorkerOptions,
  ) {
    super()
    this.file = url.pathname.split('/').at(-1)
    workers.push(this)
  }
}

beforeEach(() => {
  vi.stubGlobal('Worker', ModuleWorker)
})

afterEach(() => {
  vi.unstubAllGlobals()
  workers.length = 0
})

it.each([
  { options: {}, file: 'typescriptRust.worker.ts' },
  { options: { version: TypeScriptVersion.Six }, file: 'typescriptLsp.worker.ts' },
  { options: { engine: TypeScript7Engine.Tsrs }, file: 'typescript7.worker.ts' },
  {
    options: { version: TypeScriptVersion.Seven, engine: TypeScript7Engine.TsRust },
    file: 'typescriptRust.worker.ts',
  },
] as const)('starts only $file for $options', ({ options, file }) => {
  const worker = createTypeScriptLspWorkerOwner(options)
  worker.dispose()
  expect(workers).toMatchObject([{ file, options: { type: 'module' }, terminated: true }])
})

it('honors the server session engine with the default major', () => {
  const session = createTypeScriptLspServerSession({
    engine: TypeScript7Engine.TsRust,
    send: vi.fn(),
  })
  session.dispose()
  expect(workers).toMatchObject([{ file: 'typescriptRust.worker.ts', terminated: true }])
})

it('leaves worker creation to a custom factory and passes it only the major', () => {
  const workerFactory = vi.fn(() => new FakeWorker())
  const owner = createTypeScriptLspWorkerOwner({ engine: TypeScript7Engine.TsRust, workerFactory })
  owner.dispose()
  expect(workerFactory).toHaveBeenCalledExactlyOnceWith(TypeScriptVersion.Seven)
  expect(workers).toHaveLength(0)
})

it('rejects an invalid selection before starting a worker', () => {
  const workerFactory = vi.fn(() => new FakeWorker())
  const six = {
    version: TypeScriptVersion.Six,
    engine: TypeScript7Engine.Tsrs,
    workerFactory,
  } as const
  // @ts-expect-error An engine requires TypeScript 7.
  expect(() => createTypeScriptLspPlugin(six)).toThrow(/engine/)
  // @ts-expect-error The worker owner enforces the same choice.
  expect(() => createTypeScriptLspWorkerOwner(six)).toThrow(/engine/)
  // @ts-expect-error A server session must also reject an engine with version 6.
  expect(() => createTypeScriptLspServerSession({ ...six, send: vi.fn() })).toThrow(/engine/)
  // @ts-expect-error Only the two bundled engines are available.
  expect(() => createTypeScriptLspPlugin({ engine: 'unknown', workerFactory })).toThrow(/engine/)
  // @ts-expect-error Only an omitted engine selects the default.
  expect(() => createTypeScriptLspWorkerOwner({ engine: null, workerFactory })).toThrow(/engine/)
  expect(workerFactory).not.toHaveBeenCalled()
  expect(workers).toHaveLength(0)
})

it('switches engines for plain text without sending the selection over LSP', async () => {
  expect(defaultTypeScriptVersion).toBe(TypeScriptVersion.Seven)
  expect(defaultTypeScript7Engine).toBe(TypeScript7Engine.TsRust)
  vi.stubGlobal('Highlight', Set)
  setHighlightRegistry({ delete: () => true, set: () => undefined })
  const host = document.body.appendChild(document.createElement('div'))
  const request = (engine: TypeScript7Engine) => typescriptLsp({ uri: 'file:///main.ts', engine })
  const editor = new Editor(host, { plugins: [request(TypeScript7Engine.TsRust)] })
  try {
    editor.setText('const n = 1', { languageId: 'typescript' })
    await openDocument('typescriptRust.worker.ts')
    editor.update({ plugins: [request(TypeScript7Engine.TsRust)] })
    expect(workers).toHaveLength(1)
    editor.update({ plugins: [request(TypeScript7Engine.Tsrs)] })
    await openDocument('typescript7.worker.ts')
    expect(workers).toMatchObject([{ terminated: true }, { terminated: false }])
  } finally {
    editor.dispose()
    host.remove()
    setHighlightRegistry(undefined)
  }
})

async function openDocument(file: string) {
  const worker = workers.at(-1)
  if (!worker) throw new Error('The plugin did not create a worker')
  expect(worker.file).toBe(file)
  const initialize = worker.sent[0] as { id: number; params: { initializationOptions: unknown } }
  expect(initialize.params.initializationOptions).toMatchObject({ expectWorkspace: true })
  expect(initialize.params.initializationOptions).not.toHaveProperty('engine')
  const capabilities = { textDocumentSync: { openClose: true, change: 2 } }
  worker.receive({ jsonrpc: '2.0', id: initialize.id, result: { capabilities } })
  await expect
    .poll(() => worker.sent)
    .toContainEqual(expect.objectContaining({ method: 'textDocument/didOpen' }))
}
