import type { LanguageService } from 'ts-rust-wasm/core'
import type * as lsp from 'vscode-languageserver-protocol'
import {
  applyContentChanges,
  didChangeParams,
  REQUEST_FAILED,
  rpcError,
  textDocumentItemFromParams,
  textDocumentUri,
} from '../worker/protocol'
import { workspaceFileName } from '../worker/workspaceMessages'
import type { ProjectFiles } from './files'
import { Method } from './bridge'

type Document = Pick<lsp.TextDocumentItem, 'uri' | 'text' | 'version'>

/** The command reads disk through WASI. The direct service takes the effective text of each path. */
export class RustWorkspace {
  readonly #documents = new Map<string, Document>()
  readonly #applied = new Map<string, string>()
  readonly #dirty = new Set<string>()
  #scan = true
  #membership = true

  constructor(private readonly project: ProjectFiles) {}

  get count() {
    return this.#documents.size
  }

  open(params: unknown) {
    this.#membership = true
    const document = textDocumentItemFromParams(params)
    if (document) this.#record(document)
  }

  change(params: unknown) {
    const change = didChangeParams(params)
    if (!change) return
    const current = this.#documents.get(change.uri)
    if (!current) return
    this.#record({
      uri: current.uri,
      text: applyContentChanges(current.text, change.contentChanges),
      version: change.version,
    })
  }

  close(params: unknown) {
    this.#membership = true
    const uri = textDocumentUri(params)
    if (uri && this.#documents.delete(uri)) this.#touch(uri)
  }

  changedFiles() {
    this.#scan = true
  }

  #record(document: Document) {
    this.#touch(document.uri)
    this.#documents.delete(document.uri)
    this.#documents.set(document.uri, document)
  }

  #touch(uri: string) {
    const path = workspaceFileName(uri)
    this.#dirty.add(path)
    const source = this.project.sources.get(path)
    if (!source) return
    this.#dirty.add(source.path)
    for (const alias of source.aliases) this.#dirty.add(alias)
  }

  #owner(path: string) {
    return this.project.sources.get(path)?.path ?? path
  }

  #overlays() {
    const overlays = new Map<string, Document>()
    for (const document of this.#documents.values())
      overlays.set(this.#owner(workspaceFileName(document.uri)), document)
    return overlays
  }

  #links() {
    const paths: Record<string, string> = {}
    for (const [path, source] of this.project.sources) {
      if (source && source.path !== path) paths[path] = source.path
    }
    return paths
  }

  requestDocument(params: unknown) {
    const uri = textDocumentUri(params)
    if (!uri) return
    const document = this.#documents.get(uri)
    if (document && this.#applied.get(workspaceFileName(uri)) !== document.text)
      throw new Error('The file has different unsaved text in another view.')
    return document
  }

  async sync(service: LanguageService) {
    if (!this.#scan && !this.#membership && !this.#dirty.size) return
    const canonicalPaths = this.#scan ? this.#links() : undefined
    const openFiles = this.#membership
      ? Array.from(this.#documents.keys(), workspaceFileName)
      : undefined
    if (this.#scan) {
      for (const path of this.#applied.keys()) this.#dirty.add(path)
      for (const [path, file] of this.project.sources) if (file) this.#dirty.add(path)
      for (const uri of this.#documents.keys()) this.#touch(uri)
    }

    const overlays = this.#overlays()
    const updates = new Map<string, string>()
    const removed: string[] = []
    for (const path of this.#dirty) {
      const source = this.project.sources.get(path)
      const text = overlays.get(source?.path ?? path)?.text ?? source?.text
      if (text === this.#applied.get(path)) continue
      if (text === undefined) removed.push(path)
      else updates.set(path, text)
    }
    if (removed.length) await service.deleteFiles(removed)
    if (updates.size || openFiles || canonicalPaths)
      await service.updateFiles(updates, { openFiles, canonicalPaths })
    this.#dirty.clear()
    this.#membership = false
    this.#scan = false
    for (const path of removed) this.#applied.delete(path)
    for (const [path, text] of updates) this.#applied.set(path, text)
  }

  // Resolve returned ranges against the same open text that supplied the
  // request. Even when documentChanges is supported, the compiler can return
  // an unversioned changes map.
  reply(method: string, result: unknown, document: Document | undefined) {
    if (!result || !this.#documents.size) return result
    switch (method) {
      case Method.Rename:
        remapEdit(result as lsp.WorkspaceEdit, this.#lookup(document))
        break
      case Method.CodeAction:
        remapActions(result as lsp.CodeAction[], this.#lookup(document))
        break
      case Method.WorkspaceSymbol:
      case Method.Definition:
      case Method.TypeDefinition:
      case Method.Implementation:
      case Method.References:
        remapLocations(result, this.#lookup(document))
    }
    return result
  }

  #lookup(document: Document | undefined) {
    const overlays = this.#overlays()
    // Equal drafts share compiler ranges. Only this reply prefers the requesting view.
    if (document) overlays.set(this.#owner(workspaceFileName(document.uri)), document)
    return (uri: string) => overlays.get(this.#owner(workspaceFileName(uri)))
  }
}

type Lookup = (uri: string) => Document | undefined

function remapLocations(value: unknown, lookup: Lookup) {
  type Entry = lsp.Location | lsp.LocationLink | lsp.WorkspaceSymbol
  const entries = (Array.isArray(value) ? value : [value]) as Entry[]
  for (const entry of entries) {
    const target = 'location' in entry ? entry.location : entry
    if ('targetUri' in target) target.targetUri = lookup(target.targetUri)?.uri ?? target.targetUri
    else target.uri = lookup(target.uri)?.uri ?? target.uri
  }
}

function remapActions(actions: readonly lsp.CodeAction[], lookup: Lookup) {
  for (const action of actions) {
    if (action.edit) remapEdit(action.edit, lookup)
  }
}

function remapEdit(edit: lsp.WorkspaceEdit, lookup: Lookup) {
  if (edit.changes) {
    const changes: Record<string, lsp.TextEdit[]> = {}
    for (const [path, edits] of Object.entries(edit.changes)) {
      const uri = lookup(path)?.uri ?? path
      if (Object.hasOwn(changes, uri))
        throw rpcError(REQUEST_FAILED, 'The edit addresses the same open file through two paths.')
      changes[uri] = edits
    }
    edit.changes = changes
  }
  for (const change of edit.documentChanges ?? []) {
    if (!('textDocument' in change)) continue
    const document = lookup(change.textDocument.uri)
    if (document) change.textDocument = { uri: document.uri, version: document.version }
  }
}
