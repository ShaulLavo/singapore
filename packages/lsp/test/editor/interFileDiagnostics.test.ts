import { Editor, setHighlightRegistry } from '@singapore-editor/dom'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { LanguageServerDiagnosticSummary } from '../../src/diagnostics'
import { LspConnectionPool } from '../../src/editor/connection/lspConnectionPool'
import { createLanguageServerAdapterPlugin } from '../../src/editor/plugin'
import { FakeTransport } from '../fakes.ts'

const SOURCE = 'file:///src/value.ts'
const DEPENDENT = 'file:///src/user.ts'
const INITIAL_TEXT = 'export const value = 1'
const EDIT = { from: INITIAL_TEXT.length - 1, to: INITIAL_TEXT.length, text: '"one"' }
const REFRESH = { jsonrpc: '2.0', method: 'workspace/diagnostic/refresh' }
const ISSUE = {
  message: 'A string is not assignable to a number',
  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
}

// The server advertises inter-file dependencies and leaves rechecking open files to the client.
class Server extends FakeTransport {
  readonly pulls: string[] = []
  dirty = false
  holdNextDependent = false
  private lateId?: number

  constructor(readonly interFileDependencies: boolean) {
    super()
  }

  override send(message: string): void {
    super.send(message)
    const { id, method, params } = JSON.parse(message) as {
      id: number
      method: string
      params?: { textDocument?: { uri: string } }
    }
    const uri = params?.textDocument?.uri
    if (method === 'textDocument/didChange' && uri === SOURCE) {
      this.dirty = true
      this.releaseObsoleteReply()
    }
    if (method === 'textDocument/didClose' && uri === SOURCE) this.dirty = false
    if (method === 'initialize') {
      this.reply(id, {
        capabilities: {
          textDocumentSync: { openClose: true, change: 2 },
          diagnosticProvider: {
            interFileDependencies: this.interFileDependencies,
            workspaceDiagnostics: false,
          },
        },
      })
    }
    if (method !== 'textDocument/diagnostic' || !uri) return
    this.pulls.push(uri)
    if (uri === DEPENDENT && this.holdNextDependent) {
      this.lateId = id
      this.holdNextDependent = false
      return
    }
    const items = uri === DEPENDENT && this.dirty ? [ISSUE] : []
    this.reply(id, { kind: 'full', items })
  }

  private releaseObsoleteReply(): void {
    if (this.lateId === undefined) return
    this.reply(this.lateId, { kind: 'full', items: [{ ...ISSUE, message: 'obsolete' }] })
    this.lateId = undefined
  }

  private reply(id: number, result: unknown): void {
    queueMicrotask(() => this.receive({ jsonrpc: '2.0', id, result }))
  }
}

async function fixture(interFileDependencies = true) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('Highlight', Set)
  setHighlightRegistry({ delete: () => true, set: () => undefined })
  const pool = new LspConnectionPool()
  const editors = new Set<Editor>()
  function close(editor: Editor) {
    editors.delete(editor)
    editor.dispose()
  }
  onTestFinished(() => {
    for (const editor of editors) editor.dispose()
    pool.dispose()
    setHighlightRegistry(undefined)
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
  const server = new Server(interFileDependencies)
  const errors: unknown[] = []
  const reports: LanguageServerDiagnosticSummary[] = []
  function mount(uri: string, text: string) {
    const plugin = createLanguageServerAdapterPlugin({
      name: 'test.lsp',
      uri,
      connectionProvider: pool.provider('project'),
      createTransport: () => server,
      onDiagnostics: (report) => {
        if (uri === DEPENDENT) reports.push(report)
      },
      onError: (error) => errors.push(error),
      onRequestError: (_lane, _method, error) => errors.push(error),
    })
    const editor = new Editor(document.body.appendChild(document.createElement('div')), {
      plugins: [plugin],
    })
    editors.add(editor)
    editor.setText(text, { languageId: 'typescript' })
    return editor
  }
  const source = mount(SOURCE, INITIAL_TEXT)
  const dependent = mount(DEPENDENT, 'import { value } from "./value"\nconst x: number = value')
  await vi.runAllTimersAsync()
  expect(errors).toEqual([])
  expect(reports.at(-1)).toMatchObject({ freshness: 'current', diagnostics: [] })
  server.pulls.length = 0
  return { source, dependent, server, errors, reports, close }
}

it('updates the untouched editor after editing and closing an imported file', async () => {
  const { source, server, errors, reports, close } = await fixture()
  source.edit(EDIT)
  await vi.runAllTimersAsync()
  expect(server.dirty).toBe(true)
  expect(server.pulls).toEqual([SOURCE, DEPENDENT])
  expect(reports.at(-1)).toMatchObject({ freshness: 'current', diagnostics: [ISSUE] })

  server.pulls.length = 0
  close(source)
  await vi.runAllTimersAsync()
  expect(server.dirty).toBe(false)
  expect(server.pulls).toEqual([DEPENDENT])
  expect(reports.at(-1)).toMatchObject({ freshness: 'current', diagnostics: [] })
  expect(errors).toEqual([])
})

it('pulls only the edited file when diagnostics are independent', async () => {
  const { source, server, errors, close } = await fixture(false)
  source.edit(EDIT)
  await vi.runAllTimersAsync()
  close(source)
  await vi.runAllTimersAsync()
  expect(server.pulls).toEqual([SOURCE])
  expect(errors).toEqual([])
})

it('discards an obsolete answer and coalesces dependency pulls while typing', async () => {
  const { source, server, errors, reports } = await fixture()
  server.holdNextDependent = true
  server.receive(REFRESH)
  await vi.advanceTimersByTimeAsync(0)
  expect(reports.at(-1)?.freshness).toBe('refreshing')
  server.pulls.length = 0

  source.edit(EDIT)
  await vi.advanceTimersByTimeAsync(0)
  source.edit({ from: EDIT.to, to: EDIT.to, text: 'x' })
  await vi.advanceTimersByTimeAsync(0)
  expect(server.pulls).toEqual([SOURCE, SOURCE])
  expect(reports.at(-1)?.freshness).toBe('refreshing')
  expect(reports.flatMap((report) => report.diagnostics)).toEqual([])
  await vi.runAllTimersAsync()
  expect(server.pulls).toEqual([SOURCE, SOURCE, DEPENDENT])
  expect(reports.at(-1)).toMatchObject({ freshness: 'current', diagnostics: [ISSUE] })
  expect(errors).toEqual([])
})

it('uses a server refresh in place of a queued dependency pull', async () => {
  const { source, server, errors, reports } = await fixture()
  source.edit(EDIT)
  await vi.advanceTimersByTimeAsync(0)
  expect(reports.at(-1)?.freshness).toBe('refreshing')
  server.receive({ ...REFRESH, id: 'refresh' })
  await vi.runAllTimersAsync()
  expect(server.pulls).toEqual([SOURCE, SOURCE, DEPENDENT])
  expect(reports.at(-1)).toMatchObject({ freshness: 'current', diagnostics: [ISSUE] })
  expect(errors).toEqual([])
})

it('drops queued work when the dependent editor closes', async () => {
  const { source, dependent, server, errors, reports, close } = await fixture()
  source.edit(EDIT)
  await vi.advanceTimersByTimeAsync(0)
  expect(reports.at(-1)?.freshness).toBe('refreshing')
  close(dependent)
  await vi.runAllTimersAsync()
  expect(server.pulls).not.toContain(DEPENDENT)
  expect(errors).toEqual([])
})
