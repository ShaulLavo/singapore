import { pathOrUriToDocumentUri } from '@singapore-editor/lsp'
import {
  DELETE_WORKSPACE_FILES,
  SET_WORKSPACE_FILES,
  type UPSERT_WORKSPACE_FILES,
} from '../../../src/worker/customMethods'
import { isRecord, type ParityCase, type ParitySession } from '../contract'
import { diagnosticsFromReport, records } from '../validators'

export const Method = {
  open: 'textDocument/didOpen',
  close: 'textDocument/didClose',
  change: 'textDocument/didChange',
  diagnostic: 'textDocument/diagnostic',
  definition: 'textDocument/definition',
  references: 'textDocument/references',
  rename: 'textDocument/rename',
  prepareRename: 'textDocument/prepareRename',
  action: 'textDocument/codeAction',
  full: 'textDocument/semanticTokens/full',
  range: 'textDocument/semanticTokens/range',
} as const

export const Code = {
  missingName: 2304,
  missingModule: 2307,
  mismatch: 2322,
  missingProperty: 2339,
  implicitAny: 7006,
} as const

const ERROR_SEVERITY = 1
const HINT_SEVERITY = 4
export const uri = pathOrUriToDocumentUri
export const documentAt = (path: string) => ({ textDocument: { uri: uri(path) } })

export function publish(
  session: ParitySession,
  files: Readonly<Record<string, string>>,
  method: typeof SET_WORKSPACE_FILES | typeof UPSERT_WORKSPACE_FILES = SET_WORKSPACE_FILES,
) {
  return session.client.notify(method, {
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
  })
}

export function remove(session: ParitySession, ...paths: string[]) {
  return session.client.notify(DELETE_WORKSPACE_FILES, { paths })
}

export function open(session: ParitySession, path: string, text: string) {
  const languageId = path.endsWith('.tsx') ? 'typescriptreact' : 'typescript'
  return session.client.notify(Method.open, {
    textDocument: { uri: uri(path), text, languageId, version: 1 },
  })
}

export function change(session: ParitySession, path: string, text: string, version = 2) {
  return session.client.notify(Method.change, {
    textDocument: { uri: uri(path), version },
    contentChanges: [{ text }],
  })
}

export function close(session: ParitySession, path: string) {
  return session.client.notify(Method.close, documentAt(path))
}

export function answer(
  id: string,
  method: string,
  expected: readonly (number | string)[],
  run: ParityCase['run'],
): ParityCase {
  return {
    id,
    feature: method,
    kind: 'required',
    methods: [method],
    capability: { kind: 'always' },
    expectation: `${id} should return ${JSON.stringify(expected)}`,
    run,
    useful: (result) =>
      Array.isArray(result) &&
      result.length === expected.length &&
      result.every((value, index) => value === expected[index]),
  }
}

export function diagnostic(
  id: string,
  path: string,
  expected: readonly number[],
  before?: (session: ParitySession) => Promise<void>,
): ParityCase {
  return answer(id, Method.diagnostic, expected, async (session) => {
    await before?.(session)
    return errorCodes(session, path)
  })
}

export async function errorCodes(session: ParitySession, path: string): Promise<readonly number[]> {
  const reply = await session.client.request(Method.diagnostic, documentAt(path))
  if (!isRecord(reply) || reply.kind !== 'full' || !Array.isArray(reply.items)) {
    throw new Error(
      `Expected a fresh full diagnostic report for ${path}, got ${JSON.stringify(reply)}`,
    )
  }
  if (diagnosticsFromReport(reply).length !== reply.items.length) {
    throw new Error(`Malformed diagnostics for ${path}`)
  }
  const codes = records(reply.items).flatMap((item) => {
    const severity = item.severity ?? ERROR_SEVERITY
    if (
      typeof severity !== 'number' ||
      !Number.isInteger(severity) ||
      severity < ERROR_SEVERITY ||
      severity > HINT_SEVERITY
    )
      throw new Error(`Invalid diagnostic severity for ${path}`)
    if (severity !== ERROR_SEVERITY) return []
    const code = Number(item.code)
    if (!Number.isInteger(code) || code <= 0)
      throw new Error(`Missing TypeScript error code for ${path}`)
    return [code]
  })
  codes.sort((a, b) => a - b)
  return codes
}
