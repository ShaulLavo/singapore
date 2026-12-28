import {
  LspResponseError,
  lspPositionToOffset,
  parseWorkspaceEdit,
  type ParsedWorkspaceTextEdit,
} from '@singapore-editor/lsp'
import type { Range } from 'vscode-languageserver-protocol'
import { REQUEST_FAILED } from '../../../src/worker/protocol'
import { UPSERT_WORKSPACE_FILES } from '../../../src/worker/customMethods'
import type { ParityCase, ParitySession } from '../contract'
import { isRange, records } from '../validators'
import { positionIn, positionOf } from './project'
import { answer, errorCodes, Method, publish, uri } from './checks'

const TEXT_EDIT = 'text-document'
const NEW_NAME = 'quantity'

function textChanges(edit: unknown) {
  const result = parseWorkspaceEdit(edit)
  if (!result.ok) throw new TypeError(result.error.reason)
  return result.value.operations.map((operation) => {
    if (operation.kind !== TEXT_EDIT) throw new TypeError(`Unexpected ${operation.kind}`)
    return operation
  })
}

export function applyAction(edit: unknown, target: string, text: string): string {
  const changes = textChanges(edit)
  const first = changes[0]
  if (changes.length !== 1 || first?.uri !== target) {
    throw new Error(`Expected one edit for ${target}, got ${JSON.stringify(edit)}`)
  }
  return applyTextEdits(first.edits, text)
}

function applyTextEdits(changes: readonly ParsedWorkspaceTextEdit[], text: string) {
  const edits = changes.map(({ range, newText }) => ({
    start: lspPositionToOffset(text, range.start),
    end: lspPositionToOffset(text, range.end),
    newText,
  }))
  edits.sort((left, right) => right.start - left.start)
  let next = text.length
  let result = text
  for (const { start, end, newText } of edits) {
    if (end < start || end > next) throw new Error('Invalid or overlapping edits')
    result = result.slice(0, start) + newText + result.slice(end)
    next = start
  }
  return result
}

function key(path: string, { start, end }: Range): string {
  return `${uri(path)}#${start.line},${start.character},${end.line},${end.character}`
}

function locations(result: unknown): string[] {
  const entries = records(Array.isArray(result) ? result : [result])
  const targets = entries.map((entry) => {
    if (typeof entry.uri === 'string' && isRange(entry.range)) return key(entry.uri, entry.range)
    if (typeof entry.targetUri === 'string' && isRange(entry.targetSelectionRange)) {
      return key(entry.targetUri, entry.targetSelectionRange)
    }
    throw new Error(`Invalid location ${JSON.stringify(entry)}`)
  })
  targets.sort()
  return targets
}

export function target(path: string, text: string, marker: string, token = marker) {
  const start = positionOf(text, marker)
  const end = positionOf(text, marker, token.length)
  return { path, text, position: start, key: key(path, { start, end }) }
}

type Target = ReturnType<typeof target>
type Versions = Readonly<Record<string, number | null>>

/** The two LSP edit forms differ in how they carry versions, never in the files to change. */
export function renameTargets(edit: unknown, versions: Versions) {
  const targets = textChanges(edit).map(({ uri, version }) => {
    if (version !== null && version !== versions[uri])
      throw new Error(`Unexpected version ${version} for ${uri}`)
    return uri
  })
  targets.sort()
  return targets
}

type Options = {
  readonly versions?: Versions
  readonly renameFrom?: Target
  readonly linkedDefinition?: Target
  readonly conflictingSource?: string
}

export function navigation(
  id: string,
  caller: Target,
  declaration: Target,
  uses: readonly Target[],
  { versions, renameFrom = caller, linkedDefinition, conflictingSource }: Options = {},
): readonly ParityCase[] {
  const position = positionIn(uri(caller.path), caller.position)
  const expected = uses.map((use) => use.key)
  expected.sort()
  const rename = (session: ParitySession) =>
    session.client.request(Method.rename, {
      ...positionIn(uri(renameFrom.path), renameFrom.position),
      newName: NEW_NAME,
    })
  const rows = [
    answer(`${id} definition`, Method.definition, [declaration.key], async (session) => {
      const found = locations(await session.client.request(Method.definition, position))
      if (linkedDefinition && found.length === 1 && found[0] === linkedDefinition.key)
        return [declaration.key]
      return found
    }),
    answer(`${id} references`, Method.references, expected, async (session) =>
      locations(
        await session.client.request(Method.references, {
          ...position,
          context: { includeDeclaration: true },
        }),
      ),
    ),
  ]
  if (conflictingSource) {
    return rows.concat(
      refusedRename(id, caller, conflictingSource),
      refusedRename(id, declaration, conflictingSource),
    )
  }
  rows.push(
    answer(
      `${id} rename locations and text`,
      Method.rename,
      expected.map((item) => `${item}=${NEW_NAME}`),
      async (session) => {
        const changes = textChanges(await rename(session))
        const edits = changes.flatMap((change) =>
          change.edits.map((edit) => `${key(change.uri, edit.range)}=${edit.newText}`),
        )
        edits.sort()
        return edits
      },
    ),
  )
  // These fixtures have one use per closed file. The live sibling cases have open overlays
  // and check their versioned edits separately.
  if (!versions) return rows.concat(recheckRename(id, uses, rename))
  const names = Object.keys(versions)
  names.sort()
  rows.push(
    answer(`${id} rename targets and versions`, Method.rename, names, async (session) =>
      renameTargets(await rename(session), versions),
    ),
  )
  return rows
}

function refusedRename(id: string, origin: Target, conflict: string) {
  return answer(
    `${id} refuses rename from ${origin.path}`,
    Method.rename,
    [REQUEST_FAILED],
    async (session) => {
      try {
        await session.client.request(Method.rename, {
          ...positionIn(uri(origin.path), origin.position),
          newName: NEW_NAME,
        })
      } catch (error) {
        if (!(error instanceof LspResponseError) || !error.message.includes(conflict)) throw error
        return [error.code]
      }
      throw new Error(`Expected a rename conflict in ${conflict}`)
    },
  )
}

function recheckRename(
  id: string,
  targets: readonly Target[],
  rename: ParityCase['run'],
): ParityCase {
  return answer(`${id} clean after applying rename`, Method.rename, [], async (session) => {
    const original: Record<string, string> = {}
    const updates: Record<string, string> = {}
    for (const change of textChanges(await rename(session))) {
      const file = targets.find((target) => uri(target.path) === change.uri)
      if (!file || Object.hasOwn(updates, file.path))
        throw new Error(`Unexpected edit for ${change.uri}`)
      original[file.path] = file.text
      updates[file.path] = applyTextEdits(change.edits, file.text)
    }
    if (Object.keys(updates).length !== targets.length) throw new Error('Missing rename targets')
    await publish(session, updates, UPSERT_WORKSPACE_FILES)
    try {
      return await targetDiagnostics(session, targets)
    } finally {
      await publish(session, original, UPSERT_WORKSPACE_FILES)
    }
  })
}

async function targetDiagnostics(session: ParitySession, targets: readonly Target[]) {
  const codes: string[] = []
  for (const { path } of targets) {
    const errors = await errorCodes(session, path)
    codes.push(...errors.map((code) => `${path}: TS${code}`))
  }
  return codes
}
