import ts from 'typescript-api'
import { protocolLanguageId } from '../paths'

const ROOT = '/'

type OpenFile = {
  readonly owner: string
  readonly path: string
  readonly text: string
  readonly kind: ts.ScriptKind
}

function scriptKind(fileName: string, languageId = ''): ts.ScriptKind {
  const language = protocolLanguageId(languageId)
  if (language === 'typescriptreact') return ts.ScriptKind.TSX
  if (language === 'javascriptreact') return ts.ScriptKind.JSX
  // Clients can use a family ID for both extensions. Keep JSX on their .tsx and .jsx files.
  if (language === 'typescript')
    return /\.tsx$/i.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  if (language === 'javascript')
    return /\.jsx$/i.test(fileName) ? ts.ScriptKind.JSX : ts.ScriptKind.JS
  return ts.ScriptKind.Unknown
}

/** What request handlers read: the language service and the program's view of one file. */
export type ProjectService = {
  readonly languageService: ts.LanguageService
  getSourceFile(fileName: string): ts.SourceFile | undefined
  sourcePaths(fileName: string): readonly string[]
}

export type WorkspaceProgram = ProjectService & {
  readonly key: string | null
  owns(fileName: string): boolean
}

/**
 * The workspace shared by the TypeScript programs. File versions and open overlays have one owner.
 *
 * Every file carries a version, so after an upsert the language service reparses that file and
 * reuses every other one; nothing here rebuilds the program from scratch. Open documents sit over
 * the files: their text wins until they close, and closing falls back to the file, if there is one.
 * Logical package links resolve to one canonical file, including unsaved document overlays.
 */
export class ProjectHost {
  readonly #registry = ts.createDocumentRegistry(true, ROOT)
  readonly #services = new Set<ts.LanguageService>()
  readonly #logicalFiles = new Map<string, Map<string, string>>()
  readonly #openOwners = new Map<string, Map<string, OpenFile>>()
  readonly #open = new Map<string, OpenFile>()
  readonly #versions = new Map<string, number>()
  readonly #directories = new Set<string>([ROOT])
  #projectVersion = 0

  public constructor(
    files: ReadonlyMap<string, string>,
    private readonly canonicalPaths: Readonly<Record<string, string>> = {},
    private readonly mirrors: Readonly<Record<string, string>> = {},
  ) {
    for (const [fileName, text] of files) {
      const canonical = this.#owner(fileName)
      const logical = this.#logicalFiles.get(canonical) ?? new Map<string, string>()
      logical.set(fileName, text)
      this.#logicalFiles.set(canonical, logical)
    }
    for (const fileName of files.keys()) this.#addDirectories(fileName)
  }

  public createProject(
    roots: () => string[],
    options: ts.CompilerOptions,
    libraries: ReadonlyMap<string, string> = new Map(),
  ): ProjectService {
    const languageService = ts.createLanguageService(
      this.#host(roots, options, libraries),
      this.#registry,
    )
    this.#services.add(languageService)
    return {
      languageService,
      sourcePaths: (name) => {
        const canonical = this.canonical(name)
        const names = this.#logicalFiles.get(this.#owner(name))
        if (!names) return [canonical]
        const paths: string[] = []
        for (const path of names.keys()) {
          if (this.canonical(path) === canonical) paths.push(path)
        }
        if (!names.has(canonical)) paths.push(canonical)
        return paths
      },
      getSourceFile: (name) => languageService.getProgram()?.getSourceFile(this.canonical(name)),
    }
  }

  public dispose(): void {
    for (const service of this.#services) service.dispose()
    this.#services.clear()
  }

  #clearResolutions(): void {
    for (const service of this.#services) service.cleanupSemanticCache()
  }

  public setFile(fileName: string, text: string): void {
    const canonical = this.#owner(fileName)
    const logical = this.#logicalFiles.get(canonical) ?? new Map<string, string>()
    const previous = logical.get(fileName)
    if (previous === text) return
    logical.set(fileName, text)
    this.#logicalFiles.set(canonical, logical)
    this.#addDirectories(fileName)
    if (previous === undefined) this.#clearResolutions()
    this.#changed(canonical)
  }

  public deleteFile(fileName: string): void {
    const canonical = this.#owner(fileName)
    const logical = this.#logicalFiles.get(canonical)
    if (!logical?.delete(fileName)) return
    // Cached imports must stop resolving a removed logical path, even when its source survives.
    this.#clearResolutions()
    if (!logical.size) this.#logicalFiles.delete(canonical)
    this.#changed(canonical)
  }

  public setOpen(fileName: string, text: string, owner = fileName, language?: string): void {
    const canonical = this.#owner(fileName)
    if (!this.#exists(fileName, canonical)) this.#clearResolutions()
    const owners = this.#openOwners.get(canonical) ?? new Map<string, OpenFile>()
    const file = { owner, path: fileName, text, kind: scriptKind(fileName, language) }
    const previous = owners.get(owner)
    if (
      previous?.path === fileName &&
      previous.text === text &&
      previous.kind === file.kind &&
      this.#open.get(canonical) === previous
    )
      return
    owners.delete(owner)
    owners.set(owner, file)
    this.#openOwners.set(canonical, owners)
    this.#addDirectories(fileName)
    this.#open.set(canonical, file)
    this.#changed(canonical)
  }

  public closeOpen(fileName: string, owner = fileName): void {
    const canonical = this.#owner(fileName)
    const owners = this.#openOwners.get(canonical)
    if (!owners?.delete(owner)) return
    const remaining = [...owners.values()].at(-1)
    if (remaining) this.#open.set(canonical, remaining)
    else {
      this.#openOwners.delete(canonical)
      this.#open.delete(canonical)
    }
    if (!this.#exists(fileName, canonical)) this.#clearResolutions()
    this.#changed(canonical)
  }

  #changed(fileName: string): void {
    this.#versions.set(fileName, (this.#versions.get(fileName) ?? 0) + 1)
    this.#projectVersion += 1
  }

  // File versions stay with the group even while its canonical path is absent.
  #owner(fileName: string): string {
    const path = this.mirrors[fileName] ?? fileName
    return this.canonicalPaths[path] ?? path
  }

  public canonical(fileName: string): string {
    const path = this.mirrors[fileName] ?? fileName
    const target = this.canonicalPaths[path]
    return target && this.#exists(target) ? target : path
  }

  public openOverlay(fileName: string): OpenFile | undefined {
    return this.#overlay(this.#owner(fileName), this.canonical(fileName))
  }

  #text(fileName: string): string | undefined {
    const owner = this.#owner(fileName)
    if (!this.#exists(fileName, owner)) return undefined
    const path = owner === fileName ? fileName : this.canonical(fileName)
    return this.#overlay(owner, path)?.text ?? this.#logicalFiles.get(owner)?.get(path)
  }

  // Text and script kind come from the same open file. Without the source,
  // each supplied alias and its mirrors have their own active overlay.
  #overlay(owner: string, path: string): OpenFile | undefined {
    if (path === owner) return this.#open.get(owner)
    let file: OpenFile | undefined
    for (const overlay of this.#openOwners.get(owner)?.values() ?? []) {
      if ((this.mirrors[overlay.path] ?? overlay.path) === path) file = overlay
    }
    return file
  }

  #exists(fileName: string, owner = this.#owner(fileName)): boolean {
    if (this.#logicalFiles.get(owner)?.has(fileName)) return true
    for (const overlay of this.#openOwners.get(owner)?.values() ?? []) {
      if (overlay.path === fileName) return true
    }
    return false
  }

  #addDirectories(fileName: string): void {
    for (
      let index = fileName.lastIndexOf('/');
      index > 0;
      index = fileName.lastIndexOf('/', index - 1)
    ) {
      const directory = fileName.slice(0, index)
      if (this.#directories.has(directory)) return
      this.#directories.add(directory)
    }
  }

  #host(
    roots: () => string[],
    options: ts.CompilerOptions,
    libraries: ReadonlyMap<string, string>,
  ): ts.LanguageServiceHost {
    const read = (fileName: string) => this.#text(fileName) ?? libraries.get(fileName)
    return {
      getCompilationSettings: () => options,
      getProjectVersion: () => String(this.#projectVersion),
      getScriptFileNames: roots,
      getScriptKind: (fileName) => this.openOverlay(fileName)?.kind ?? ts.ScriptKind.Unknown,
      getScriptVersion: (fileName) => String(this.#versions.get(this.#owner(fileName)) ?? 0),
      getScriptSnapshot: (fileName) => {
        const text = read(fileName)
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
      },
      getCurrentDirectory: () => ROOT,
      getDefaultLibFileName: (options) => `${ROOT}${ts.getDefaultLibFileName(options)}`,
      fileExists: (fileName) => read(fileName) !== undefined,
      readFile: read,
      directoryExists: (directory) => this.#directories.has(trimSlash(directory)),
      getDirectories: (directory) => this.#childDirectories(trimSlash(directory)),
      readDirectory: (directory, extensions) =>
        this.#readDirectory(trimSlash(directory), extensions),
      realpath: (fileName) => this.canonical(fileName),
      useCaseSensitiveFileNames: () => true,
    }
  }

  #childDirectories(parent: string): string[] {
    const prefix = parent === ROOT ? ROOT : `${parent}/`
    const children: string[] = []
    for (const directory of this.#directories) {
      if (!directory.startsWith(prefix) || directory === parent) continue
      const rest = directory.slice(prefix.length)
      if (!rest.includes('/')) children.push(rest)
    }
    return children
  }

  #readDirectory(directory: string, extensions: readonly string[] | undefined): string[] {
    const prefix = directory === ROOT ? ROOT : `${directory}/`
    const files = new Set<string>()
    const include = (name: string) => {
      if (!name.startsWith(prefix) || this.canonical(name) !== name) return
      if (!extensions || extensions.some((extension) => name.endsWith(extension))) files.add(name)
    }
    for (const names of this.#logicalFiles.values()) {
      for (const name of names.keys()) include(name)
    }
    // An open overlay still resolves after the backing file leaves the workspace.
    for (const owners of this.#openOwners.values()) {
      for (const { path } of owners.values()) include(path)
    }
    return Array.from(files)
  }
}

function trimSlash(directory: string): string {
  if (directory.length > 1 && directory.endsWith('/')) return directory.slice(0, -1)
  return directory
}
