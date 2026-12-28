import { sourcePathToFileName } from '../paths'
import { isRecord } from './protocol'

export type TypeScriptLspSourceFile = { readonly path: string; readonly text: string }

export function canonicalPathsFrom(value: unknown) {
  if (!isRecord(value)) return
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  )
}

// A write through an existing logical name changes the backing file as well.
// A real file newly installed over a generated package link is independent.
export function workspaceUpdates(
  files: readonly TypeScriptLspSourceFile[],
  existing: ReadonlyMap<string, string>,
  targetOf: (path: string) => string | undefined,
  normalize: (path: string) => string = sourcePathToFileName,
): Map<string, string> {
  const updates = new Map<string, string>()
  for (const { path, text } of files) updates.set(normalize(path), text)
  let targets: Map<string, string> | undefined
  for (const [name, text] of updates) {
    const target = targetOf(name)
    if (!target || !existing.has(name) || !existing.has(target)) continue
    targets ??= new Map()
    targets.set(target, updates.get(target) ?? text)
  }
  // Apply an explicit source last in either order. Both names share one compiler snapshot.
  if (!targets) return updates
  for (const [target, text] of targets) {
    updates.delete(target)
    updates.set(target, text)
  }
  return updates
}

export function filesFromParams(params: unknown): readonly TypeScriptLspSourceFile[] {
  if (!isRecord(params)) return []
  if (!Array.isArray(params.files)) return []
  return params.files.flatMap(parseSourceFile)
}

export function pathsFromParams(params: unknown): readonly string[] {
  if (!isRecord(params)) return []
  if (!Array.isArray(params.paths)) return []
  return params.paths.filter((path): path is string => typeof path === 'string')
}

function parseSourceFile(value: unknown): readonly TypeScriptLspSourceFile[] {
  if (!isRecord(value)) return []
  if (typeof value.path !== 'string') return []
  if (typeof value.text !== 'string') return []
  return [{ path: value.path, text: value.text }]
}
