import type { EditorDisposable } from '@singapore-editor/core'
import type { LspClient } from '@singapore-editor/lsp'
import {
  canonicalPathsFrom,
  workspaceFileName,
  workspaceFilesFrom,
  workspaceUpdates,
  type TypeScriptLspSourceFile,
} from './worker/workspaceMessages'
import {
  SET_WORKSPACE_FILES,
  UPSERT_WORKSPACE_FILES,
  DELETE_WORKSPACE_FILES,
} from './worker/customMethods'

export type { TypeScriptLspSourceFile } from './worker/workspaceMessages'
type Lease = { readonly onError?: (error: unknown) => void }
type ClientState = {
  readonly leases: Set<Lease>
  initialization: LspClient['initializeResult']
  revision: number
}

/** One source-file set shared by document plugins borrowing the same worker connection. */
export class TypeScriptLspWorkspace {
  private readonly clients = new Map<LspClient, ClientState>()
  private files = new Map<string, string>()
  private revision = 0
  private aliases?: Readonly<Record<string, string>> | null

  /** The first plugin fixes the logical file identities shared by every connection. */
  public bindCanonicalPaths(paths?: Readonly<Record<string, string>>) {
    const normalized = canonicalPathsFrom(paths)
    const entries = Object.entries(normalized ?? {})
    if (this.aliases !== undefined) {
      if (
        paths &&
        (Object.keys(this.aliases ?? {}).length !== entries.length ||
          entries.some(([alias, target]) => this.aliases?.[alias] !== target))
      )
        throw new Error('A shared TypeScript workspace requires the same canonical paths.')
      return this.aliases ?? undefined
    }
    this.aliases = entries.length && normalized ? Object.freeze(normalized) : null
    return this.aliases ?? undefined
  }

  public setWorkspaceFiles(files: readonly TypeScriptLspSourceFile[]): void {
    this.files = workspaceFilesFrom(files)
    this.revision++
    for (const client of this.clients.keys()) this.syncClient(client)
  }

  public upsertWorkspaceFiles(files: readonly TypeScriptLspSourceFile[]): void {
    const updates = workspaceUpdates(files, this.files, (path) => this.aliases?.[path])
    let changed = false
    for (const [path, text] of updates) {
      if (this.files.get(path) !== text) {
        this.files.set(path, text)
        changed = true
      } else if (!this.aliases) updates.delete(path)
    }
    if (!changed) return
    this.revision++
    // An unchanged explicit source must still take precedence over a changed alias.
    this.notifyClients(UPSERT_WORKSPACE_FILES, {
      files: Array.from(updates, ([path, text]) => ({ path, text })),
    })
  }

  public deleteWorkspaceFiles(paths: readonly string[]): void {
    const removed = paths.map(workspaceFileName).filter((path) => this.files.delete(path))
    if (removed.length === 0) return
    this.revision++
    this.notifyClients(DELETE_WORKSPACE_FILES, { paths: removed })
  }

  public registerClient(
    client: LspClient,
    onError: ((error: unknown) => void) | undefined,
  ): EditorDisposable {
    const state = this.clients.get(client) ?? {
      leases: new Set<Lease>(),
      initialization: null,
      revision: -1,
    }
    this.clients.set(client, state)
    const lease = { onError }
    state.leases.add(lease)
    return {
      dispose: () => {
        if (!state.leases.delete(lease)) return
        if (state.leases.size === 0) this.clients.delete(client)
      },
    }
  }

  public syncClient(client: LspClient): void {
    const state = this.clients.get(client)
    if (!state || !client.initialized) return
    if (state.initialization === client.initializeResult && state.revision === this.revision) return
    this.notify(client, state, SET_WORKSPACE_FILES, {
      files: Array.from(this.files, ([path, text]) => ({ path, text })),
    })
  }

  private notifyClients(method: string, params: unknown): void {
    for (const [client, state] of this.clients) {
      if (!client.initialized) continue
      if (state.initialization !== client.initializeResult) {
        this.syncClient(client)
        continue
      }
      this.notify(client, state, method, params)
    }
  }

  private notify(client: LspClient, state: ClientState, method: string, params: unknown): void {
    state.initialization = client.initializeResult
    state.revision = this.revision
    void client.notify(method, params).catch((error) => {
      for (const lease of state.leases) lease.onError?.(error)
    })
  }
}
