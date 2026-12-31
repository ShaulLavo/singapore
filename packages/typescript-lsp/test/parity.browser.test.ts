import { LspRequestCancelledError } from '@singapore-editor/lsp'
import { expect, inject, test, vi, type TestContext } from 'vitest'
import { commands } from 'vitest/browser'
import { createTypeScriptLspWorkerOwner, TypeScript7Engine, TypeScriptVersion } from '../src'
import type { TypeScript6Selection, TypeScript7Selection } from '../src/version'
import { browserWorker, workerEntries, type QualificationReport } from './parity/browserWorker'
import {
  runParityCases,
  uncoveredCapabilityPaths,
  unrunParityResults,
  type ParityCase,
  type ParitySession,
} from './parity/contract'
import { CANONICAL_PATHS } from './parity/cases/aliases'
import {
  answer,
  change,
  Code,
  documentAt,
  errorCodes,
  Method,
  open,
  publish,
} from './parity/cases/checks'
import { CORE_CASES } from './parity/cases/core'
import { MARKED_CASES } from './parity/cases/marked'
import { CORE_PROJECT } from './parity/cases/project'
import { QUALIFICATION_CASES, SMOKE_CASES } from './parity/cases/qualification'
import { createWorkerParityFixture } from './parity/worker'

type BrowserSourceIdentity = { revision: string; dirty: boolean; digest: string }

declare module 'vitest' {
  interface ProvidedContext {
    typescriptQualification: boolean
  }
}

declare module 'vitest/browser' {
  interface BrowserCommands {
    typescriptParityBrowserRuntime(): Promise<{
      engine: string
      version: string
      workers: string[]
      source: BrowserSourceIdentity
    }>
    typescriptQualificationReport(report: QualificationReport): Promise<void>
  }
}

const qualify = inject('typescriptQualification')
const WARNING = 2
const MISSING_JSPI = /TypeScript 7.*JSPI.*TypeScript 6/i
type Runtime = Awaited<ReturnType<typeof commands.typescriptParityBrowserRuntime>>
type Trial = ReturnType<typeof launch>
type Evidence = ReturnType<typeof capture>
type Selection = TypeScript6Selection | Required<TypeScript7Selection>

test('real module worker returns useful answers for the shared TypeScript core contract', (context) =>
  exercise(context, { version: TypeScriptVersion.Six }))

for (const engine of Object.values(TypeScript7Engine)) {
  test(`TypeScript 7 with ${engine} answers across files and sees unsaved edits`, (context) =>
    exercise(context, { version: TypeScriptVersion.Seven, engine }))
}

async function exercise(context: TestContext, selection: Selection) {
  let trial: Trial | undefined
  const { version, engine } = selection
  const smoke = version === TypeScriptVersion.Six ? CORE_CASES : SMOKE_CASES
  const listed = qualify ? QUALIFICATION_CASES.concat(connectionCases(() => trial)) : smoke
  // tsrs does not count a leading U+FEFF in files that are not open yet.
  const cases =
    engine === TypeScript7Engine.Tsrs ? listed.filter((row) => !MARKED_CASES.includes(row)) : listed
  const runtime = await commands.typescriptParityBrowserRuntime()
  const evidence = capture(runtime, selection, cases)
  Object.assign(context.task.meta, { typescriptParity: evidence })
  context.onTestFinished(() => finish(trial, evidence, runtime.workers))
  if (evidence.unsupported) {
    await expect(async () => {
      trial = launch(selection, evidence)
      await trial.fixture.initialize()
    }).rejects.toThrow()
    expect(evidence.workerErrors).toEqual([expect.stringMatching(MISSING_JSPI)])
    expect(qualify, evidence.unsupported).toBe(false)
    evidence.execution.testPassed = true
    return
  }

  trial = launch(selection, evidence)
  const { fixture } = trial
  await fixture.initialize()
  evidence.runtime = await commands.typescriptParityBrowserRuntime()
  evidence.capabilities = fixture.session.capabilities
  const server = fixture.client.initializeResult?.serverInfo
  evidence.compilerVersion = server?.version ?? null
  expect(server?.name).toBe('typescript')
  expect(server?.version?.split('.')[0]).toBe(String(version))
  expect(evidence.runtime.workers).toHaveLength(runtime.workers.length + 1)
  expect(workerEntries(evidence.runtime.workers, runtime.workers)).toEqual([
    browserWorker(runtime.engine, evidence).entry,
  ])
  evidence.uncovered = uncoveredCapabilityPaths(evidence.capabilities, CORE_CASES)
  await collect(trial, cases, evidence)
  expect(evidence.results.map((row) => row.caseId)).toEqual(cases.map((row) => row.id))
  expect(evidence.results.filter((row) => row.status !== 'supported')).toEqual([])
  if (version === TypeScriptVersion.Six || qualify) expect(evidence.uncovered).toEqual([])
  expect(evidence.workerErrors).toEqual([])
  evidence.execution.testPassed = true
}

function connectionCases(active: () => Trial | undefined) {
  function fixture() {
    const trial = active()
    if (!trial) throw new Error('Expected an active worker')
    return trial.fixture
  }
  return [
    answer(
      'fresh diagnostics after cancelling a pull',
      Method.diagnostic,
      [Code.mismatch],
      async (s) => {
        const path = '/cancel.ts'
        const text = 'export const count = missingName'
        await publish(s, { [path]: text })
        await open(s, path, text)
        const request = fixture().client.requestHandle(Method.diagnostic, documentAt(path))
        const cancellation = expect(request.response).rejects.toBeInstanceOf(
          LspRequestCancelledError,
        )
        request.cancel()
        await cancellation
        await change(s, path, 'export const count: number = "wrong"')
        return errorCodes(s, path)
      },
    ),
    answer('worker warnings', 'window/logMessage', [], async () =>
      fixture().messages.filter((entry) => entry.type <= WARNING),
    ),
    answer('LSP shutdown and exit', 'shutdown', [], async () => {
      const { client } = fixture()
      await client.shutdown()
      return client.connected || client.initialized ? ['still connected'] : []
    }),
  ]
}

function capture(runtime: Runtime, selection: Selection, cases: readonly ParityCase[]) {
  const compiler = { selected: selection.version, selectedEngine: selection.engine ?? null }
  const worker = browserWorker(runtime.engine, compiler)
  const jspi = {
    suspending: typeof Reflect.get(WebAssembly, 'Suspending') === 'function',
    promising: typeof Reflect.get(WebAssembly, 'promising') === 'function',
  }
  const unsupported =
    worker.requiresJspi && (!jspi.suspending || !jspi.promising)
      ? `${runtime.engine} ${runtime.version} lacks WebAssembly JSPI`
      : null
  const reason = unsupported ?? 'Worker initialization did not finish'
  return {
    kind: 'typescript-parity-run',
    backendId: worker.backendId,
    engine: 'worker',
    transport: 'browser-module-worker',
    owned: true,
    source: runtime.source,
    sourceAfter: null as BrowserSourceIdentity | null,
    execution: { testPassed: false, cleanupVerified: false },
    project: CORE_PROJECT.id,
    ...compiler,
    compilerVersion: null as string | null,
    userAgent: navigator.userAgent,
    runtime,
    jspi,
    unsupported,
    capabilities: null as ParitySession['capabilities'],
    uncovered: [] as readonly string[],
    results: unrunParityResults(cases, reason).slice(),
    answers: {} as Record<string, unknown>,
    workerErrors: [] as string[],
    cleanup: { terminated: 0, clientDisconnected: false, remainingWorkers: [] as string[] },
  }
}

function launch(selection: Selection, evidence: Evidence) {
  const worker = createTypeScriptLspWorkerOwner({
    ...selection,
    onError: (error) => evidence.workerErrors.push(error.message),
  })
  if (evidence.unsupported) {
    // The owner reports this exact startup error to the assertion above. All other errors bubble.
    worker.addEventListener('error', (event) => {
      if (event instanceof ErrorEvent && MISSING_JSPI.test(event.message)) event.preventDefault()
    })
  }
  const terminate = vi.spyOn(worker, 'terminate')
  const fixture = createWorkerParityFixture({
    worker,
    version: evidence.selected,
    canonicalPaths: qualify ? CANONICAL_PATHS : undefined,
    rootUri: qualify ? 'file:///repo' : 'file:///',
  })
  return { fixture, terminate, worker }
}

async function collect(
  { fixture }: Trial,
  cases: readonly ParityCase[],
  evidence: Evidence,
): Promise<void> {
  evidence.results = unrunParityResults(
    cases,
    'Worker disconnected before completing the case',
  ).slice()
  for (const [index, row] of cases.entries()) {
    if (!fixture.client.connected) break
    const observed = {
      ...row,
      useful(result: unknown, session: typeof fixture.session) {
        const useful = row.useful(result, session)
        if (!useful || !CORE_CASES.includes(row)) evidence.answers[row.id] = result
        return useful
      },
    }
    const [result] = await runParityCases(fixture.session, [observed])
    if (!result) throw new Error('Missing parity result')
    evidence.results[index] = result
  }
}

async function finish(trial: Trial | undefined, evidence: Evidence, baseline: string[]) {
  try {
    if (trial) {
      trial.fixture.dispose()
      evidence.cleanup.terminated = trial.terminate.mock.calls.length
      evidence.cleanup.clientDisconnected =
        !trial.fixture.client.connected && !trial.fixture.client.initialized
      expect(trial.terminate).toHaveBeenCalledOnce()
      expect(evidence.cleanup.clientDisconnected).toBe(true)
      expect(trial.worker.inspect()).toMatchObject({
        lifecycle: 'disposed',
        messageListeners: 0,
        errorListeners: 0,
      })
    }
    await expect
      .poll(async () => {
        const runtime = await commands.typescriptParityBrowserRuntime()
        evidence.cleanup.remainingWorkers = runtime.workers.filter((url) => !baseline.includes(url))
        runtime.workers.sort()
        return runtime.workers
      })
      .toEqual(baseline.toSorted())
    evidence.execution.cleanupVerified = true
  } finally {
    trial?.terminate.mockRestore()
    await emitFinalCapture(evidence, trial)
  }
}

async function emitFinalCapture(evidence: Evidence, trial?: Trial) {
  try {
    evidence.sourceAfter = (await commands.typescriptParityBrowserRuntime()).source
  } finally {
    const differences = evidence.results.filter((row) => row.status !== 'supported')
    const report = { ...evidence, messages: trial?.fixture.messages ?? [], differences }
    if (qualify) await commands.typescriptQualificationReport(report)
    console.info(JSON.stringify(report))
  }
}

test('bundled TypeScript library declarations load as browser source text', async () => {
  const library = await import('typescript-api/lib/lib.es2023.full.d.ts?raw')
  expect(library.default).toContain('/// <reference lib=')
})
