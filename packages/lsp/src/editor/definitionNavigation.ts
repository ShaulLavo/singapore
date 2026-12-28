import type { PortableAbortSignal } from '@singapore-editor/core'
import {
  lspPositionToOffsetInSnapshot,
  offsetToLspPositionInSnapshot,
  type LspTextDocumentSnapshot,
} from '../index'
import { type OffsetRange, identifierRangeAtOffset } from '@singapore-editor/plugin-ui/offset-range'
import type { EditorSetSelectionOptions } from '@singapore-editor/dom'
import type * as lsp from 'vscode-languageserver-protocol'

import { documentUriToFileName, sameFileUri } from '../paths'
import { rangeAroundOffset } from './document/sourceText'
import type { LanguageServerFeatureRouter } from './connection/serverSet'
import type { LanguageServerDefinitionTarget, LanguageServerNavigationKind } from './types'

/**
 * Inputs required to issue a `textDocument/definition` request against the
 * LSP client. The request is expressed in editor-native coordinates
 * (`offset` into `document`) and converted to an LSP `Position` internally.
 */
export type DefinitionRequest = {
  readonly uri: lsp.DocumentUri
  readonly document: LspTextDocumentSnapshot
  readonly offset: number
  readonly signal?: PortableAbortSignal
  readonly matchEnclosingName?: boolean
}

export type NavigationRequest = DefinitionRequest & {
  readonly kind: LanguageServerNavigationKind
  readonly includeDeclaration?: boolean
}

/**
 * Normalized response from {@link requestDefinition}. The LSP protocol
 * permits a single `Location`, an array of `Location`, or an array of
 * `LocationLink` (or `null`); callers should not have to care which shape
 * was returned, so the raw result is collapsed into a flat list of
 * resolvable targets.
 */
export type DefinitionResult = {
  readonly targets: readonly LanguageServerDefinitionTarget[]
  readonly sourceRange?: OffsetRange
}

/**
 * Minimum editor surface required by {@link navigateToDefinition}. Matches
 * the corresponding subset of `EditorViewContributionContext` so the
 * contribution can pass its `context` through directly while keeping this
 * module decoupled from `@singapore-editor/core`'s full contribution surface.
 */
export type NavigationEditor = {
  readonly document: LspTextDocumentSnapshot
  setSelection(
    anchor: number,
    head: number,
    timingName: string,
    options?: EditorSetSelectionOptions,
  ): void
  focusEditor(): void
}

const SET_SELECTION_TIMING_NAME = 'lspPlugin.goToDefinition'
const DOCUMENT_HIGHLIGHT = 'textDocument/documentHighlight'

const REQUEST_METHODS: Record<Exclude<LanguageServerNavigationKind, 'references'>, string> = {
  definition: 'textDocument/definition',
  implementation: 'textDocument/implementation',
  typeDefinition: 'textDocument/typeDefinition',
}

/**
 * Issue a `textDocument/definition` request and normalize the response
 * into a flat list of {@link LanguageServerDefinitionTarget}s. The raw LSP
 * union (`Location`, `Location[]`, `LocationLink[]`, or `null`) is hidden
 * from callers so higher-level orchestration can work with a single shape.
 */
export async function requestDefinition(
  client: LanguageServerFeatureRouter,
  request: DefinitionRequest,
): Promise<DefinitionResult> {
  return requestNavigationTargets(client, { ...request, kind: 'definition' })
}

export async function requestNavigationTargets(
  client: LanguageServerFeatureRouter,
  request: NavigationRequest,
): Promise<DefinitionResult> {
  if (request.kind === 'references') return requestReferences(client, request)

  const params = {
    textDocument: { uri: request.uri },
    position: offsetToLspPositionInSnapshot(request.document, request.offset),
  } satisfies lsp.TextDocumentPositionParams
  const options = request.signal ? { signal: request.signal } : undefined
  const raw = await client.request<lsp.Location[] | lsp.Location | lsp.LocationLink[] | null>(
    REQUEST_METHODS[request.kind],
    params,
    options,
  )
  let links = definitionLocations(raw)
  if (request.matchEnclosingName && !request.signal?.aborted) {
    const enclosing = links.filter((item) => enclosesOrigin(item, params))
    if (enclosing.length && client.hasReady('documentHighlights', DOCUMENT_HIGHLIGHT)) {
      const marks = await client.request<lsp.DocumentHighlight[] | null>(
        DOCUMENT_HIGHLIGHT,
        params,
        options,
      )
      links = links.filter((item) => !enclosing.includes(item) || isReference(item, marks))
    }
  }
  const sourceRange = definitionSourceRange(links, request)
  return { targets: links.flatMap(definitionTarget), ...(sourceRange ? { sourceRange } : {}) }
}

function precedes(left: lsp.Position, right: lsp.Position): boolean {
  return left.line < right.line || (left.line === right.line && left.character < right.character)
}

function contains(outer: lsp.Range, inner: lsp.Range): boolean {
  return !precedes(inner.start, outer.start) && !precedes(outer.end, inner.end)
}

function enclosesOrigin(
  item: lsp.Location | lsp.LocationLink,
  params: lsp.TextDocumentPositionParams,
): boolean {
  if (!('targetUri' in item) || !item.originSelectionRange) return false
  const origin = item.originSelectionRange
  if (precedes(params.position, origin.start) || precedes(origin.end, params.position)) return false
  if (!sameFileUri(params.textDocument.uri, item.targetUri)) return false
  return contains(item.targetRange, origin) && !contains(origin, item.targetSelectionRange)
}

// A keyword can spell its method's name, while an indexed reference may include quotes.
// Only a real reference puts both the origin and the declaration in one occurrence group.
function isReference(
  item: lsp.Location | lsp.LocationLink,
  marks: readonly lsp.DocumentHighlight[] | null,
): boolean {
  if (!('targetUri' in item) || !item.originSelectionRange || !marks) return false
  const origin = item.originSelectionRange
  if (contains(item.targetSelectionRange, origin)) return false
  return (
    marks.some(({ range }) => contains(origin, range)) &&
    marks.some(({ range }) => contains(item.targetSelectionRange, range))
  )
}

async function requestReferences(
  client: LanguageServerFeatureRouter,
  request: NavigationRequest,
): Promise<DefinitionResult> {
  const raw = await client.request<lsp.Location[] | null>(
    'textDocument/references',
    {
      textDocument: { uri: request.uri },
      position: offsetToLspPositionInSnapshot(request.document, request.offset),
      context: {
        includeDeclaration: request.includeDeclaration ?? true,
      },
    } satisfies lsp.ReferenceParams,
    request.signal ? { signal: request.signal } : undefined,
  )
  return { targets: definitionLocations(raw).flatMap(definitionTarget) }
}

/**
 * Navigate the editor to `target` by translating its LSP range into
 * offsets in the editor's current text and applying the selection. The
 * caller is responsible for ensuring `editor.document` is the text of the same
 * document `target` refers to (i.e. a same-document jump); cross-document
 * jumps should be routed through `onOpenDefinition`, not this function.
 */
export function navigateToDefinition(
  target: LanguageServerDefinitionTarget,
  editor: NavigationEditor,
): void {
  navigateToTarget(target, editor, SET_SELECTION_TIMING_NAME)
}

export function navigateToTarget(
  target: LanguageServerDefinitionTarget,
  editor: NavigationEditor,
  timingName: string,
): void {
  const start = lspPositionToOffsetInSnapshot(editor.document, target.range.start)
  const end = lspPositionToOffsetInSnapshot(editor.document, target.range.end)
  editor.setSelection(start, end, timingName, { revealBlock: 'center', revealOffset: start })
  editor.focusEditor()
}

/**
 * Pick the best target to jump to from a definition result. Prefers
 * targets inside the active document, then targets outside `node_modules`,
 * then any target; returns `null` when no targets were returned.
 */
export function preferredDefinitionTarget(
  activeUri: lsp.DocumentUri,
  result: DefinitionResult,
): LanguageServerDefinitionTarget | null {
  return preferredTarget(activeUri, result.targets)
}

export function preferredReferenceTarget(
  activeUri: lsp.DocumentUri,
  activeDocument: LspTextDocumentSnapshot,
  sourceOffset: number,
  result: DefinitionResult,
): LanguageServerDefinitionTarget | null {
  const sourceRange =
    rangeAroundOffset(activeDocument, sourceOffset, identifierRangeAtOffset) ??
    ({ start: sourceOffset, end: sourceOffset } satisfies OffsetRange)
  const sameDocumentTargets = result.targets.flatMap((target) =>
    targetWithOffset(activeUri, activeDocument, target),
  )
  const nextTarget = sameDocumentTargets.find((target) => target.start > sourceRange.end)
  if (nextTarget) return nextTarget.target

  const otherTarget = sameDocumentTargets.find((target) => !rangesOverlap(sourceRange, target))
  return otherTarget?.target ?? preferredTarget(activeUri, result.targets)
}

/**
 * Pick the best target to render a ctrl/cmd-hover definition link for.
 * Same preference rules as {@link preferredDefinitionTarget} but filters
 * out targets that would point back at (or overlap with) the hovered
 * identifier itself — the user would not be able to "jump" to the
 * definition they are already looking at.
 */
export function preferredJumpableDefinitionTarget(
  activeUri: lsp.DocumentUri,
  activeDocument: LspTextDocumentSnapshot,
  sourceRange: OffsetRange,
  result: DefinitionResult,
): LanguageServerDefinitionTarget | null {
  const targets = result.targets.filter(
    (target) => !targetIsSourceRange(activeUri, activeDocument, sourceRange, target),
  )
  return preferredTarget(activeUri, targets)
}

function preferredTarget(
  activeUri: lsp.DocumentUri,
  targets: readonly LanguageServerDefinitionTarget[],
): LanguageServerDefinitionTarget | null {
  return (
    targets.find((target) => sameFileUri(target.uri, activeUri)) ??
    targets.find((target) => !target.path.includes('/node_modules/')) ??
    targets[0] ??
    null
  )
}

function targetWithOffset(
  activeUri: lsp.DocumentUri,
  activeDocument: LspTextDocumentSnapshot,
  target: LanguageServerDefinitionTarget,
): readonly (OffsetRange & {
  readonly target: LanguageServerDefinitionTarget
})[] {
  if (!sameFileUri(target.uri, activeUri)) return []

  return [
    {
      start: lspPositionToOffsetInSnapshot(activeDocument, target.range.start),
      end: lspPositionToOffsetInSnapshot(activeDocument, target.range.end),
      target,
    },
  ]
}

function targetIsSourceRange(
  activeUri: lsp.DocumentUri,
  activeDocument: LspTextDocumentSnapshot,
  sourceRange: OffsetRange,
  target: LanguageServerDefinitionTarget,
): boolean {
  if (!sameFileUri(target.uri, activeUri)) return false

  const targetStart = lspPositionToOffsetInSnapshot(activeDocument, target.range.start)
  const targetEnd = lspPositionToOffsetInSnapshot(activeDocument, target.range.end)
  return rangesOverlap(sourceRange, { start: targetStart, end: targetEnd })
}

function rangesOverlap(left: OffsetRange, right: OffsetRange): boolean {
  return left.start < right.end && right.start < left.end
}

function definitionLocations(
  result: lsp.Location[] | lsp.Location | lsp.LocationLink[] | null,
): readonly (lsp.Location | lsp.LocationLink)[] {
  if (!result) return []
  return Array.isArray(result) ? result : [result]
}

function definitionSourceRange(
  items: readonly (lsp.Location | lsp.LocationLink)[],
  request: DefinitionRequest,
): OffsetRange | null {
  for (const item of items) {
    if (!('originSelectionRange' in item) || !item.originSelectionRange) continue
    const start = lspPositionToOffsetInSnapshot(request.document, item.originSelectionRange.start)
    const end = lspPositionToOffsetInSnapshot(request.document, item.originSelectionRange.end)
    if (request.offset >= start && request.offset < end) return { start, end }
  }
  return null
}

function definitionTarget(
  item: lsp.Location | lsp.LocationLink,
): readonly LanguageServerDefinitionTarget[] {
  const uri = 'targetUri' in item ? item.targetUri : item.uri
  const range = 'targetSelectionRange' in item ? item.targetSelectionRange : item.range
  const fileName = documentUriToFileName(uri)
  if (!fileName) return []

  return [
    {
      uri,
      path: fileName.replace(/^\/+/, ''),
      range,
    },
  ]
}
