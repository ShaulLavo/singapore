import type ts from 'typescript-api'
import { projectLayout, type ProjectLayout } from './configFiles'
import type { WorkerDocument } from './context'
import { libraryLoader, type LibraryFileReader } from './libraries'
import { mirrorPaths, workspacePackages, type WorkspaceFiles } from '../workspacePackages'
import { resolvedCompilerOptions } from './project'
import { ProjectHost, type WorkspaceProgram } from './projectHost'

type ProjectKey = WorkspaceProgram['key']

/** One file store and registry, with a lazy language service per selected configuration. */
export class WorkspaceProjects {
  readonly host: ProjectHost
  readonly #programs = new Map<ProjectKey, Promise<WorkspaceProgram | undefined>>()
  readonly #packages
  readonly #packageInputs: ReadonlySet<string>
  readonly #mirrors: Record<string, string> = {}
  readonly #libraries
  #layout: ProjectLayout
  #disposed = false

  constructor(
    private readonly workspace: WorkspaceFiles,
    private readonly documents: ReadonlyMap<string, WorkerDocument>,
    private readonly overrides: ts.CompilerOptions,
    private readonly report: (error: ts.Diagnostic) => void,
    canonicalPaths: Readonly<Record<string, string>>,
    readLibraries: LibraryFileReader,
  ) {
    const { packages, inputs } = workspacePackages(workspace, (name) => canonicalPaths[name])
    this.#packages = packages
    this.#packageInputs = inputs
    this.host = new ProjectHost(workspace, canonicalPaths, this.#mirrors)
    if (this.#packages.length) {
      for (const [path, text] of workspace) this.#updateMirrors(path, text)
    }
    this.#libraries = libraryLoader(readLibraries)
    for (const document of documents.values())
      this.host.setOpen(document.fileName, document.text, document.uri, document.languageId)
    this.#layout = this.#readLayout()
  }

  updateFile(path: string) {
    const text = this.workspace.get(path)
    if (text === undefined) this.host.deleteFile(path)
    else this.host.setFile(path, text)
    this.#updateMirrors(path, text)
  }

  // Package imports and relative imports resolve to one source, including its
  // open overlay. Do not shadow a dependency actually present at that path.
  #updateMirrors(path: string, text: string | undefined) {
    for (const alias of mirrorPaths(this.#packages, path)) {
      if (this.workspace.has(alias)) continue
      if (text === undefined) {
        this.host.deleteFile(alias)
        delete this.#mirrors[alias]
        continue
      }
      this.#mirrors[alias] = path
      this.host.setFile(alias, text)
    }
  }

  #readLayout() {
    const open = new Set(
      Array.from(this.documents.values(), (doc) => this.host.canonical(doc.fileName)),
    )
    return projectLayout(
      this.workspace,
      open,
      this.overrides,
      (path) => this.host.canonical(path),
      this.report,
    )
  }

  invalidatesLayout(fileName: string, membershipChanged: boolean): boolean {
    if (this.#layout.inputs.has(fileName) || this.#packageInputs.has(fileName)) return true
    // A real dependency appearing or disappearing can change which logical
    // names refer to one source. Rebuild aliases before changing any text.
    if (!membershipChanged) return false
    if (this.#packages.some(({ mount }) => fileName.startsWith(mount))) return true
    // Adding or removing a supplier moves its open mirrors to a different owner.
    const mirrors = mirrorPaths(this.#packages, fileName)
    if (!mirrors.length) return false
    for (const document of this.documents.values()) {
      if (mirrors.includes(document.fileName)) return true
    }
    return false
  }

  refreshRoots() {
    this.#layout = this.#readLayout()
  }

  open(document: WorkerDocument) {
    this.host.setOpen(document.fileName, document.text, document.uri, document.languageId)
    if (!this.#layout.owners.has(this.host.canonical(document.fileName))) this.refreshRoots()
  }

  close(document: WorkerDocument) {
    this.host.closeOpen(document.fileName, document.uri)
    const fileName = this.host.canonical(document.fileName)
    if (!this.workspace.has(fileName) || this.#layout.owners.get(fileName) === null)
      this.refreshRoots()
  }

  async forFile(fileName: string, related = false): Promise<WorkspaceProgram[]> {
    const layout = this.#layout
    const key = layout.owners.get(fileName)
    const configured = key !== null && key !== undefined
    const programs = configured && !related ? await this.#load([key]) : await this.all()
    if (this.#disposed) return []
    // Another document may have opened during the first library read. Select
    // against the current roots rather than dropping a still-current request.
    if (layout !== this.#layout) return this.forFile(fileName, related)
    // Inference is last. An excluded file can belong to a configured program
    // through an import, even when it acquires its own open text overlay.
    const primary = configured
      ? programs.find((p) => p.key === key)
      : programs.find((p) => p.getSourceFile(fileName))
    if (!primary) return []
    if (!related) return [primary]
    return [primary].concat(programs.filter((other) => other !== primary))
  }

  async all() {
    const keys = Array.from(this.#layout.configs.keys()).filter(
      (key) => this.#layout.configs.get(key)!.fileNames.length,
    )
    return this.#load(keys)
  }

  async #load(keys: readonly ProjectKey[]) {
    const programs = await Promise.all(keys.map((key) => this.#service(key)))
    if (this.#disposed) return []
    return programs.filter((program) => program !== undefined)
  }

  #service(key: ProjectKey) {
    const existing = this.#programs.get(key)
    if (existing) return existing
    const options = resolvedCompilerOptions(this.#layout.configs.get(key)!, this.overrides)
    const pending = this.#libraries(options).then((libraries) => {
      if (this.#disposed) return
      const service = this.host.createProject(
        () => this.#layout.configs.get(key)?.fileNames ?? [],
        options,
        libraries,
      )
      const owns = (fileName: string) => {
        const owner = this.#layout.owners.get(this.host.canonical(fileName))
        return owner === undefined || owner === null || owner === key
      }
      return { key, ...service, owns }
    })
    this.#programs.set(key, pending)
    void pending.catch(() => this.#programs.delete(key))
    return pending
  }

  dispose() {
    this.#disposed = true
    this.host.dispose()
    this.#programs.clear()
  }
}
