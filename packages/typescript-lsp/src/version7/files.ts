import { fileNameToDocumentUri } from '@singapore-editor/lsp'
import { MemoryFileSystem } from 'uwasi'
import type * as lsp from 'vscode-languageserver-protocol'
import type { TypeScriptLspSourceFile } from '../workspace'
import {
  workspaceFileName,
  workspaceFilesFrom,
  workspaceUpdates,
} from '../worker/workspaceMessages'
import { mirrorPaths, workspacePackages, type WorkspacePackage } from '../workspacePackages'

const Change = { Created: 1, Changed: 2, Deleted: 3 } as const satisfies typeof lsp.FileChangeType
const ROOT = '/'
const DEV = '/dev'
const DEV_NULL = '/dev/null'
const MARK = '\uFEFF'
const SHEBANG = '#!'
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const PACKAGE_MOUNT = /^\/node_modules\/(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*\/$/
type Symlink = Extract<Parameters<MemoryFileSystem['setNode']>[1], { type: 'symlink' }>
type Source = { readonly path: string; readonly aliases: string[]; text: string }
type Tree = Map<string, Source | null> // Parents precede children. A directory has no source.

function fileName(input: string): string {
  const name = workspaceFileName(input)
  if (name === DEV || name === DEV_NULL || name.startsWith(DEV_NULL + '/'))
    throw new RangeError('Reserved workspace path')
  return name
}

function insert(tree: Tree, path: string, source: Source): boolean {
  if (tree.has(path)) return false
  for (let i = path.indexOf('/', 1); i > 0; i = path.indexOf('/', i + 1)) {
    const parent = path.slice(0, i)
    if (tree.get(parent)) return false
    tree.set(parent, null)
  }
  tree.set(path, source)
  if (source.path !== path) source.aliases.push(path)
  return true
}

function project(
  files: ReadonlyMap<string, string>,
  canonical: ReadonlyMap<string, string>,
  mounts: readonly WorkspacePackage[],
) {
  const tree: Tree = new Map()
  for (const [path, text] of files) {
    if (!insert(tree, path, { path, text, aliases: [] }))
      throw new RangeError(`File and directory share workspace path ${path}`)
  }
  // A logical path is only present while supplied. Keep its own bytes if the target goes away.
  for (const [alias, target] of canonical) {
    const source = tree.get(target)
    if (!source || !files.has(alias)) continue
    tree.set(alias, source)
    source.aliases.push(alias)
  }
  const packages = mounts.filter(({ mount }) => PACKAGE_MOUNT.test(mount))
  if (!packages.length) return tree
  for (const path of files.keys()) {
    for (const alias of mirrorPaths(packages, path)) insert(tree, alias, tree.get(path)!)
  }
  return tree
}

function event(path: string, type: lsp.FileChangeType): lsp.FileEvent {
  return { uri: fileNameToDocumentUri(path), type }
}

function ensureDirectory(fs: MemoryFileSystem, path: string) {
  // uwasi 1.6 creates ordinary objects. Harden every parent before adding its children.
  Object.setPrototypeOf(fs.ensureDir(path).entries, null)
}

function writeLink(fs: MemoryFileSystem, path: string, source: string) {
  const target = '../'.repeat(path.split('/').length - 2) + source.slice(1)
  // setNode assigns inode and timestamps, although its declaration requires them on input.
  fs.setNode(path, { type: 'symlink', target } as Symlink)
}

// The command drops one leading byte order mark from a file on disk, but the client counts it as
// part of the text. Write a second one so that both count the same columns. A shebang must stay
// first in the decoded text, and JSON does not allow the mark.
function writeFile(fs: MemoryFileSystem, path: string, text: string) {
  const counted = text.startsWith(MARK) && !text.startsWith(SHEBANG, MARK.length)
  fs.addFile(path, counted && SCRIPT.test(path) ? MARK + text : text)
}

function writeEntry(fs: MemoryFileSystem, path: string, source: Source | null) {
  if (!source) return ensureDirectory(fs, path)
  if (source.path === path) return writeFile(fs, path, source.text)
  writeLink(fs, path, source.path)
}

/** The command keeps the same preopened directory while the client replaces its backing files. */
export class ProjectFiles {
  #disk?: MemoryFileSystem
  readonly #canonical = new Map<string, string>()
  #files = new Map<string, string>()
  #tree: Tree = new Map()
  #packageInputs: ReadonlySet<string> = new Set()

  constructor(canonicalPaths: Readonly<Record<string, string>> = {}) {
    for (const [path, target] of Object.entries(canonicalPaths)) {
      const alias = fileName(path)
      const source = fileName(target)
      if (alias !== source) this.#canonical.set(alias, source)
    }
    for (const target of this.#canonical.values()) {
      if (this.#canonical.has(target)) throw new RangeError('An alias must name a canonical file')
    }
  }

  // Only the stdio engine mounts a WASI tree. Its fetch can finish after the seed.
  get fs() {
    if (this.#disk) return this.#disk
    const fs = new MemoryFileSystem()
    ensureDirectory(fs, ROOT)
    ensureDirectory(fs, DEV)
    for (const [path, source] of this.#tree) writeEntry(fs, path, source)
    this.#disk = fs
    return fs
  }

  get sources(): ReadonlyMap<string, Readonly<Source> | null> {
    return this.#tree
  }

  replace(files: readonly TypeScriptLspSourceFile[]): readonly lsp.FileEvent[] {
    return this.#commit(workspaceFilesFrom(files, fileName))
  }

  upsert(files: readonly TypeScriptLspSourceFile[]): readonly lsp.FileEvent[] {
    const updates = workspaceUpdates(
      files,
      this.#files,
      (path) => this.#canonical.get(path),
      fileName,
    )
    let reindex = false
    for (const path of updates.keys()) {
      if (!this.#files.has(path) || this.#packageInputs.has(path)) reindex = true
    }
    if (reindex) {
      const next = new Map(this.#files)
      for (const [name, text] of updates) next.set(name, text)
      return this.#commit(next)
    }
    // Update the backing file once and notify every visible name for that source.
    const events: lsp.FileEvent[] = []
    for (const [path, text] of updates) {
      this.#files.set(path, text)
      const source = this.#tree.get(path)!
      if (source.path !== path || source.text === text) continue
      source.text = text
      if (this.#disk) writeFile(this.#disk, source.path, text)
      events.push(event(source.path, Change.Changed))
      for (const alias of source.aliases) events.push(event(alias, Change.Changed))
    }
    return events
  }

  remove(paths: readonly string[]): readonly lsp.FileEvent[] {
    const next = new Map(this.#files)
    for (const path of paths) next.delete(fileName(path))
    return next.size === this.#files.size ? [] : this.#commit(next)
  }

  #commit(files: Map<string, string>): readonly lsp.FileEvent[] {
    const { packages, inputs } = workspacePackages(files, (name) => this.#canonical.get(name))
    const tree = project(files, this.#canonical, packages)
    const events: lsp.FileEvent[] = []
    // Remove children first, including when a directory becomes a file or vice versa.
    const removed: string[] = []
    for (const [path, old] of this.#tree) {
      const next = tree.get(path)
      if (old && next) continue
      if (old === next || path === DEV) continue
      removed.push(path)
      if (old) events.push(event(path, Change.Deleted))
    }
    removed.reverse()
    for (const path of removed) this.#disk?.removeEntry(path)
    for (const [path, source] of tree) {
      const old = this.#tree.get(path)
      if (this.#disk && !source && old !== null) ensureDirectory(this.#disk, path)
      if (!source) continue
      if (old?.path === source.path && old.text === source.text) continue
      if (this.#disk && (source.path === path || old?.path !== source.path))
        writeEntry(this.#disk, path, source)
      events.push(event(path, old ? Change.Changed : Change.Created))
    }
    this.#files = files
    this.#tree = tree
    this.#packageInputs = inputs
    return events
  }
}
