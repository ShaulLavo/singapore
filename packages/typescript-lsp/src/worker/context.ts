import type ts from 'typescript-api'
import type * as lsp from 'vscode-languageserver-protocol'
import type { LineIndex } from './lineIndex'
import type { ProjectService, WorkspaceProgram } from './projectHost'

export type WorkerDocument = {
  readonly uri: lsp.DocumentUri
  readonly fileName: string
  readonly languageId: string
  readonly version: number
  readonly text: string
}

/** What a request handler may read: the language service and the files it answers about. */
export type ServiceContext = {
  readonly env: ProjectService
  readonly formatSettings: ts.FormatCodeSettings
  readonly preferences: ts.UserPreferences
  /** Lines of the text the service holds for a file, or null when it holds none. */
  linesOf(fileName: string): LineIndex | null
  /** The URI a client knows a file by, undoing the `node_modules` mirror of workspace packages. */
  uriOf(fileName: string): lsp.DocumentUri
  fileNameOf(uri: lsp.DocumentUri): string | null
  /** The version the client holds for an open document, or null for a file it has not opened. */
  versionOf(uri: lsp.DocumentUri): number | null
  /** Whether the client asked for versioned `documentChanges` rather than a `changes` map. */
  readonly documentChanges: boolean
  /** True once the client has cancelled the request, so long work can stop early. */
  cancelled(): boolean
}

export type DocumentContext = ServiceContext & {
  readonly document: WorkerDocument
  readonly lines: LineIndex
}

export type TypeScriptSpanItem = {
  readonly fileName: string
  readonly textSpan: ts.TextSpan
}

export function locationOf(ctx: ServiceContext, item: TypeScriptSpanItem): lsp.Location | null {
  const lines = ctx.linesOf(item.fileName)
  if (!lines) return null

  return { uri: ctx.uriOf(item.fileName), range: lines.range(item.textSpan) }
}

export function locationsOf(
  ctx: ServiceContext,
  items: readonly TypeScriptSpanItem[],
): lsp.Location[] {
  return items.flatMap((item) => locationOf(ctx, item) ?? [])
}

// Follow a declaration into another program only when TypeScript included
// it in the first result. Renaming a local import alias must stay local.
export function projectSpans<T extends TypeScriptSpanItem>(
  ctx: DocumentContext,
  projects: readonly WorkspaceProgram[],
  offset: number,
  query: (service: ts.LanguageService, path: string, position: number) => readonly T[] | undefined,
  observeShared?: (project: WorkspaceProgram, item: T, span: string) => void,
): readonly T[] {
  const file = ctx.document.fileName
  const service = ctx.env.languageService
  const initial = query(service, file, offset) ?? []
  if (!initial.length) return initial

  const key = (item: TypeScriptSpanItem) =>
    JSON.stringify([ctx.uriOf(item.fileName), item.textSpan.start, item.textSpan.length])
  const matches = new Set(initial.map(key))
  const definitions = service.getDefinitionAtPosition(file, offset) ?? []
  // With preserveSymlinks one program may use the package path and another
  // its workspace source. Ask each at the declaration under its own spelling.
  const shared = definitions
    .filter((item) => matches.has(key(item)))
    .flatMap((item) =>
      ctx.env.sourcePaths(item.fileName).map((name) => ({
        name,
        original: item.fileName,
        position: item.textSpan.start,
      })),
    )
  const spans = new Map<string, T>()
  // A file can be included by two configs and resolve the very same import
  // differently. Only its owning program can identify the occurrences in it.
  function collect(project: WorkspaceProgram, items: readonly T[]) {
    for (const item of items) {
      const span = key(item)
      if (shared.length) observeShared?.(project, item, span)
      if (project.owns(item.fileName)) spans.set(span, item)
    }
  }
  for (const project of projects) {
    const primary = project === ctx.env
    if (primary) collect(project, initial)
    if (!shared.length) continue
    const program = project.languageService.getProgram()
    for (const target of shared) {
      if (primary && target.name === target.original) continue
      if (!program?.getSourceFile(target.name)) continue
      const found = query(project.languageService, target.name, target.position)
      if (found) collect(project, found)
    }
  }
  return Array.from(spans.values())
}
