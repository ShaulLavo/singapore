import type ts from 'typescript-api'
import type * as lsp from 'vscode-languageserver-protocol'
import { projectSpans, type DocumentContext } from './context'
import type { WorkspaceProgram } from './projectHost'
import { workspaceEdit } from './edits'
import { positionParam, REQUEST_FAILED, rpcError, stringParam } from './protocol'

/** Null where nothing can be renamed, so the client offers no prompt rather than an error. */
export function prepareRename(
  ctx: DocumentContext,
  params: unknown,
): { range: lsp.Range; placeholder: string } | null {
  const info = renameInfo(ctx, params)
  if (!info?.canRename) return null

  return { range: ctx.lines.range(info.triggerSpan), placeholder: info.displayName }
}

export function rename(
  ctx: DocumentContext,
  params: unknown,
  projects: readonly WorkspaceProgram[],
): lsp.WorkspaceEdit | null {
  const position = positionParam(params)
  const newName = stringParam(params, 'newName')
  if (!position || newName === null) return null

  const offset = ctx.lines.offset(position)
  const info = ctx.env.languageService.getRenameInfo(ctx.document.fileName, offset, ctx.preferences)
  if (!info.canRename) throw rpcError(REQUEST_FAILED, info.localizedErrorMessage)

  const agreement = renameAgreement(ctx, projects)
  const locations = projectSpans(
    ctx,
    projects,
    offset,
    (service, file, position) =>
      service.findRenameLocations(file, position, false, false, ctx.preferences),
    agreement?.record,
  )
  agreement?.verify()
  if (!locations.length) return null

  return workspaceEdit(
    ctx,
    locations.map((location) => renameChange(location, newName)),
  )
}

function renameInfo(ctx: DocumentContext, params: unknown): ts.RenameInfo | null {
  const position = positionParam(params)
  if (!position) return null

  return ctx.env.languageService.getRenameInfo(
    ctx.document.fileName,
    ctx.lines.offset(position),
    ctx.preferences,
  )
}

/** The prefix and suffix keep a shorthand property or an import binding pointing where it did. */
function renameChange(location: ts.RenameLocation, newName: string): ts.FileTextChanges {
  return {
    fileName: location.fileName,
    textChanges: [
      {
        span: location.textSpan,
        newText: `${location.prefixText ?? ''}${newName}${location.suffixText ?? ''}`,
      },
    ],
  }
}

// A shared source has one text even when its imports resolve differently in two builds.
// Compare what each configured program would change before ownership hides any use.
function renameAgreement(ctx: DocumentContext, projects: readonly WorkspaceProgram[]) {
  const configured = projects.filter((project) => project.key !== null)
  if (configured.length < 2) return

  const edits = new Map<string, { fileName: string; seen: Set<WorkspaceProgram> }>()
  function record(project: WorkspaceProgram, item: ts.RenameLocation, span: string) {
    if (project.key === null) return
    const key =
      item.prefixText || item.suffixText
        ? JSON.stringify([span, item.prefixText, item.suffixText])
        : span
    const edit = edits.get(key) ?? { fileName: item.fileName, seen: new Set<WorkspaceProgram>() }
    edit.seen.add(project)
    edits.set(key, edit)
  }

  function verifyProject(project: WorkspaceProgram) {
    const program = project.languageService.getProgram()
    const absent = new Set<string>()
    for (const { fileName, seen } of edits.values()) {
      if (seen.has(project) || absent.has(fileName)) continue
      absent.add(fileName)
      if (!ctx.env.sourcePaths(fileName).some((name) => program?.getSourceFile(name))) continue
      throw rpcError(
        REQUEST_FAILED,
        `Cannot rename because projects disagree on the edit to ${ctx.uriOf(fileName)}.`,
      )
    }
  }

  function verify() {
    if (!edits.size) return
    for (const project of configured) verifyProject(project)
  }

  return { record, verify }
}
