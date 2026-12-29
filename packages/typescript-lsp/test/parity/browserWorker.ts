import { TypeScript7Engine, TypeScriptVersion } from '../../src/version.ts'

const entries = {
  [TypeScript7Engine.Tsrs]: { entry: 'typescript7.worker.ts', requiresJspi: true },
  [TypeScript7Engine.TsRust]: { entry: 'typescriptRust.worker.ts', requiresJspi: false },
} as const

type CompilerIdentity = {
  readonly selected: TypeScriptVersion
  readonly selectedEngine: TypeScript7Engine | null
}

export type QualificationReport = CompilerIdentity & {
  readonly runtime: { readonly engine: string }
  readonly backendId: string
}

export function browserWorker(browser: string, { selected, selectedEngine }: CompilerIdentity) {
  if (selected === TypeScriptVersion.Six && selectedEngine === null) {
    return {
      backendId: `worker-${browser}`,
      entry: 'typescriptLsp.worker.ts',
      requiresJspi: false,
      file: `${browser}-${selected}.json`,
    }
  }
  if (
    selected !== TypeScriptVersion.Seven ||
    !selectedEngine ||
    !Object.values(TypeScript7Engine).includes(selectedEngine)
  )
    throw new TypeError('Expected a matching TypeScript version and worker engine')
  const id = `${browser}-${selected}-${selectedEngine}`
  return { backendId: `worker-${id}`, ...entries[selectedEngine], file: `${id}.json` }
}

export function qualificationFile(browser: string, report: QualificationReport) {
  const worker = browserWorker(browser, report)
  if (report.runtime.engine !== browser || report.backendId !== worker.backendId)
    throw new TypeError('Qualification report does not match the browser and worker')
  return worker.file
}

export function workerEntries(workers: readonly string[], baseline: readonly string[]) {
  return workers
    .filter((url) => !baseline.includes(url))
    .map((url) => new URL(url, location.href).pathname.split('/').at(-1))
}
