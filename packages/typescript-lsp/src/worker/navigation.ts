import ts from 'typescript-api'
import type * as lsp from 'vscode-languageserver-protocol'
import { locationsOf, projectSpans, type DocumentContext } from './context'
import type { WorkspaceProgram } from './projectHost'
import { isRecord, positionParam } from './protocol'

const DOCUMENT_HIGHLIGHT_TEXT = 1
const DOCUMENT_HIGHLIGHT_READ = 2
const DOCUMENT_HIGHLIGHT_WRITE = 3

export function definition(
  ctx: DocumentContext,
  params: unknown,
  linkSupport: boolean,
): lsp.Location[] | lsp.LocationLink[] {
  const offset = requestOffset(ctx, params)
  if (offset === null) return []

  const service = ctx.env.languageService
  const fileName = ctx.document.fileName
  const withSpan = service.getDefinitionAndBoundSpan(fileName, offset)
  const definitions =
    withSpan?.definitions ?? service.getDefinitionAtPosition(fileName, offset) ?? []
  if (!linkSupport) return locationsOf(ctx, definitions)

  const originSelectionRange = withSpan && ctx.lines.range(withSpan.textSpan)
  return definitions.flatMap((item) => {
    const lines = ctx.linesOf(item.fileName)
    if (!lines) return []
    const targetSelectionRange = lines.range(item.textSpan)
    const targetRange =
      item.contextSpan && ts.textSpanContainsTextSpan(item.contextSpan, item.textSpan)
        ? lines.range(item.contextSpan)
        : targetSelectionRange
    return {
      originSelectionRange,
      targetUri: ctx.uriOf(item.fileName),
      targetRange,
      targetSelectionRange,
    }
  })
}

export function references(
  ctx: DocumentContext,
  params: unknown,
  projects: readonly WorkspaceProgram[],
): lsp.Location[] {
  const offset = requestOffset(ctx, params)
  if (offset === null) return []

  const includeDeclaration = referencesIncludeDeclaration(params)
  const entries = projectSpans(ctx, projects, offset, (service, file, position) =>
    service.getReferencesAtPosition(file, position),
  )
  return locationsOf(
    ctx,
    entries.filter((entry) => includeDeclaration || !referenceIsDefinition(entry)),
  )
}

export function implementation(ctx: DocumentContext, params: unknown): lsp.Location[] {
  const offset = requestOffset(ctx, params)
  if (offset === null) return []

  return locationsOf(
    ctx,
    ctx.env.languageService.getImplementationAtPosition(ctx.document.fileName, offset) ?? [],
  )
}

export function typeDefinition(ctx: DocumentContext, params: unknown): lsp.Location[] {
  const offset = requestOffset(ctx, params)
  if (offset === null) return []

  return locationsOf(
    ctx,
    ctx.env.languageService.getTypeDefinitionAtPosition(ctx.document.fileName, offset) ?? [],
  )
}

/** Occurrences in this document only; TypeScript also reports other files, which LSP does not ask for. */
export function documentHighlight(ctx: DocumentContext, params: unknown): lsp.DocumentHighlight[] {
  const offset = requestOffset(ctx, params)
  if (offset === null) return []

  const fileName = ctx.document.fileName
  const highlights =
    ctx.env.languageService.getDocumentHighlights(fileName, offset, [fileName]) ?? []
  return highlights
    .filter((entry) => entry.fileName === fileName)
    .flatMap((entry) => entry.highlightSpans)
    .map((span) => ({ range: ctx.lines.range(span.textSpan), kind: highlightKind(span.kind) }))
}

function highlightKind(kind: ts.HighlightSpanKind): lsp.DocumentHighlightKind {
  if (kind === 'writtenReference') return DOCUMENT_HIGHLIGHT_WRITE
  if (kind === 'none') return DOCUMENT_HIGHLIGHT_TEXT
  return DOCUMENT_HIGHLIGHT_READ
}

function requestOffset(ctx: DocumentContext, params: unknown): number | null {
  const position = positionParam(params)
  if (!position) return null
  return ctx.lines.offset(position)
}

function referencesIncludeDeclaration(params: unknown): boolean {
  if (!isRecord(params)) return true
  if (!isRecord(params.context)) return true
  return params.context.includeDeclaration !== false
}

function referenceIsDefinition(reference: ts.ReferenceEntry): boolean {
  return (reference as { readonly isDefinition?: boolean }).isDefinition === true
}
