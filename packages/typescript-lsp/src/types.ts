import type { TypeScriptLspWorkspace, TypeScriptLspSourceFile } from './workspace'
export type { TypeScriptLspSourceFile } from './workspace'
import type { EditorDisposable } from '@singapore-editor/core'
import type { EditorPlugin } from '@singapore-editor/dom'
import type { TypeScriptLspWorkerOwnerOptions } from './workerOwner'
import type { LibrarySource, TypeScriptVersion } from './version'
import type {
  LanguageServerConnectionContext,
  LspConnectionProvider,
  LanguageServerDiagnosticActions,
  LanguageServerDocumentSyncOptions,
  LanguageServerDefinitionTarget,
  LanguageServerNavigationKind,
  LanguageServerNavigationOpenMode,
  LanguageServerNavigationOptions,
  LanguageServerReferencesResult,
  LanguageServerSemanticTokensOptions,
  LanguageServerStatus,
  OnApplyWorkspaceEdit,
} from '@singapore-editor/lsp/editor'
import type {
  LanguageServerDiagnosticCounts,
  LanguageServerDiagnosticSummary,
} from '@singapore-editor/lsp'
import type { LspWebSocketFactoryOptions } from '@singapore-editor/lsp/websocket'
import type ts from 'typescript-api'
import type * as lsp from 'vscode-languageserver-protocol'

/**
 * Where the worker's standard library comes from. `bundled`, the default, ships with this package
 * and needs no network; `cdn` fetches TypeScript's playground copy; `host` asks the plugin's
 * `libraryFiles` loader.
 */
export type TypeScriptLspLibrarySource = (typeof LibrarySource)[keyof typeof LibrarySource]

/** Reads library files by name (`lib.es5.d.ts`); a name left out of the answer does not exist. */
export type TypeScriptLspLibraryLoader = (
  names: readonly string[],
) => Promise<Readonly<Record<string, string>>>

export type TypeScriptLspStatus = LanguageServerStatus

export type TypeScriptLspDiagnosticCounts = LanguageServerDiagnosticCounts

export type TypeScriptLspDiagnosticSummary = LanguageServerDiagnosticSummary

export type TypeScriptLspDefinitionTarget = LanguageServerDefinitionTarget

export type TypeScriptLspNavigationKind = LanguageServerNavigationKind

export type TypeScriptLspNavigationOpenMode = LanguageServerNavigationOpenMode

export type TypeScriptLspNavigationOptions = LanguageServerNavigationOptions

export type TypeScriptLspReferencesResult = LanguageServerReferencesResult

type CompilerSettings =
  | {
      readonly version: typeof TypeScriptVersion.Six
      readonly compilerOptions?: ts.CompilerOptions
      readonly diagnosticDelayMs?: number
      /** The standard library is bundled unless the host opts into the CDN or supplies its own. */
      readonly libraryFiles?:
        | typeof LibrarySource.Bundled
        | typeof LibrarySource.Cdn
        | TypeScriptLspLibraryLoader
    }
  | {
      /** The default, TypeScript 7, reads the project's settings and uses its bundled libraries. */
      readonly version?: typeof TypeScriptVersion.Seven
      readonly compilerOptions?: never
      readonly diagnosticDelayMs?: never
      readonly libraryFiles?: typeof LibrarySource.Bundled
    }

export type TypeScriptLspPluginOptions = CompilerSettings & {
  readonly workspace?: TypeScriptLspWorkspace
  readonly connectionProvider?: LspConnectionProvider
  readonly documentSync?: LanguageServerDocumentSyncOptions
  /** Protocol URI for this view. Defaults to the editor's documentUri metadata. */
  readonly uri?: lsp.DocumentUri
  readonly rootUri?: lsp.DocumentUri | null
  /** Logical filesystem names mapped to their canonical source identity. */
  readonly canonicalPaths?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  /**
   * Merged over `defaultClientCapabilities()`. Build a semantic-tokens block with
   * `semanticTokensClientCapability()` from `@singapore-editor/lsp` rather than by hand — the worker
   * advertises `semanticTokensProvider`, but a server only answers a client that asked.
   */
  readonly capabilities?: lsp.ClientCapabilities
  readonly clientInfo?: lsp.InitializeParams['clientInfo']
  /**
   * Turns on the semantic token layer and is how a host gets hold of one. Supplying nothing creates
   * no layer and fires no demand signal, so an app that paints no semantic colour pays nothing.
   */
  readonly semanticTokens?: LanguageServerSemanticTokensOptions
  /**
   * Hands the host the connection the moment it exists, which is the only way to reach the
   * `LspClient` — and therefore to issue a token request, cancel one, or override its timeout. Runs
   * alongside this plugin's own registration rather than replacing it.
   */
  onConnectionCreated?(context: LanguageServerConnectionContext): EditorDisposable | void
  readonly workerFactory?: TypeScriptLspWorkerOwnerOptions['workerFactory']
  readonly webSocketRoute?: string | URL
  readonly webSocketTransportOptions?: LspWebSocketFactoryOptions
  readonly onStatusChange?: (status: TypeScriptLspStatus) => void
  readonly onDiagnostics?: (summary: TypeScriptLspDiagnosticSummary) => void
  readonly onOpenDefinition?: (
    target: TypeScriptLspDefinitionTarget,
    options?: TypeScriptLspNavigationOptions,
  ) => void | boolean
  readonly onOpenReferences?: (result: TypeScriptLspReferencesResult) => void | boolean
  /**
   * Applies rename and code-action edits. Without it, an edit that spans files cannot land and
   * reports that instead.
   */
  readonly onApplyWorkspaceEdit?: OnApplyWorkspaceEdit
  readonly getDiagnosticActions?: LanguageServerDiagnosticActions
  readonly onRequestError?: (method: string, error: unknown) => void
  readonly onError?: (error: unknown) => void
}

export type TypeScriptLspPlugin = EditorPlugin & {
  /** Replaces the workspace, including project configuration and package metadata. */
  setWorkspaceFiles(files: readonly TypeScriptLspSourceFile[]): void
  /** Updates sources in place. Configuration and package changes rebuild the affected workspace. */
  upsertWorkspaceFiles(files: readonly TypeScriptLspSourceFile[]): void
  deleteWorkspaceFiles(paths: readonly string[]): void
  clearWorkspaceFiles(): void
}
