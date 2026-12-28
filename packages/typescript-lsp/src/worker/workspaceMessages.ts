import { fileUriToPath } from '@singapore-editor/lsp'
import { sourcePathToFileName } from '../paths'
import { isRecord } from './protocol'

export type TypeScriptLspSourceFile = { readonly path: string; readonly text: string }

// A URL parser removes encoded dot segments before the workspace can validate them.
export function workspaceFileName(input: string): string {
  const path = /^file:/i.test(input) ? fileUriToPath(input) : input
  if (!path || /[\0\uD800-\uDFFF]/u.test(path)) throw new RangeError('Invalid workspace path')
  const name = sourcePathToFileName(path)
  if (!/\/\.{0,2}(?:\/|$)/.test(name)) return name
  const parts: string[] = []
  for (const part of name.split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (!parts.pop()) throw new RangeError('Path escapes the workspace')
  }
  if (!parts.length) throw new RangeError('Invalid workspace path')
  return '/' + parts.join('/')
}

export function workspaceFilesFrom(
  files: readonly TypeScriptLspSourceFile[],
  normalize: (path: string) => string = workspaceFileName,
): Map<string, string> {
  const sources = new Map<string, string>()
  for (const { path, text } of files) sources.set(normalize(path), text)
  return sources
}

export function canonicalPathsFrom(value: unknown) {
  if (!isRecord(value)) return
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      .map(([name, target]) => [workspaceFileName(name), workspaceFileName(target)] as const),
  )
}

// Supplied aliases write through to their source, even on first use. A generated
// package mirror is not in this map, so installing a real dependency still wins.
export function workspaceUpdates(
  files: readonly TypeScriptLspSourceFile[],
  existing: ReadonlyMap<string, string>,
  targetOf: (path: string) => string | undefined,
  normalize: (path: string) => string = workspaceFileName,
): Map<string, string> {
  const updates = workspaceFilesFrom(files, normalize)
  let targets: Map<string, string> | undefined
  for (const [name, text] of updates) {
    const target = targetOf(name)
    if (!target || (!existing.has(target) && !updates.has(target))) continue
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
