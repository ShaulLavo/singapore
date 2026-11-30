import type { DiffFile, DiffPreparedSyntax } from '@singapore-editor/diff'
import {
  createEditorDocumentAnalysis,
  type EditorDocumentAnalysis,
} from '@singapore-editor/core/internals'
import {
  type EditorHighlighterProvider,
  effectiveEditorTheme,
  importVscodeTheme,
  resolveEditorThemeColor,
  type EditorTheme,
  type VscodeTheme,
  createSnippetDocument,
  type EditorToken,
} from '@singapore-editor/core'

import {
  createTreeSitterHighlighterProvider,
  createTreeSitterSyntaxProvider,
  createTreeSitterWorkerOwner,
  resolveTreeSitterSourceLanguage,
  treeSitterGrammarForResult,
  type ResolvedTreeSitterSourceLanguage,
  type TreeSitterLanguageSource,
  type TreeSitterSyntaxProvider,
  type TreeSitterWorkerOwner,
  type TreeSitterWorkerOwnerSnapshot,
} from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'

import { DiffSyntaxStore, type DiffSyntaxSnapshot } from './diffs'
import { catalogLanguage } from './languages'
import { revisionName, workerThemeRegistration, type HighlightTheme } from './theme'

/** A language a host expects to open, by editor language id and optionally a path for inference. */
export type HighlightingLanguage = {
  readonly languageId: string
  readonly filename?: string
  readonly documentId?: string
}

/** Which palette documents paint with. Built-in palettes color through Tree-sitter captures. */
export type HighlightingThemeSelection =
  | { readonly format: 'editor' }
  | { readonly format: 'vscode'; readonly id: string }

export type HighlightingThemeSource = {
  readonly current: () => HighlightingThemeSelection
  /** Called when `current` may answer differently; returns an unsubscribe. */
  readonly subscribe?: (listener: () => void) => () => void
  /** The imported theme a document keeps if it asks for colors while a built-in palette is on. */
  readonly importedFallback?: () => string
}

export type HighlightingServiceOptions = {
  /** Loads an imported theme by the id a `vscode` selection names. */
  readonly resolveTheme?: (id: string) => Promise<VscodeTheme>
  /** Languages to prepare after first paint; `null` prepares Editor's default grammar set. */
  readonly preloadLanguages?: () => readonly HighlightingLanguage[] | null
  readonly treeSitterWorker?: () => Worker
  /** Read on every document open and snippet; documents pick up a change on their next request. */
  readonly maxTokenizationLineLength?: () => number
}

export type HighlightOptions = {
  readonly language: string
  readonly filename?: string
  readonly theme?: HighlightTheme
  readonly signal?: AbortSignal
}

export type HighlightResult = {
  /** The grammar used, or `text` when the language has none. */
  readonly language: string
  readonly themeRevision: string
  /** UTF-16 offsets into exactly the submitted text. */
  readonly tokens: readonly Readonly<EditorToken>[]
  readonly foreground: string
  readonly background: string
}

/** A document backend in the shape `@singapore-editor/diff` accepts. */
export type HighlightingDocumentBackend =
  | { readonly kind: 'highlighter'; readonly provider: EditorHighlighterProvider }
  | { readonly kind: 'tree-sitter'; readonly provider: TreeSitterSyntaxProvider }

export type HighlightingServiceSnapshot = {
  readonly disposed: boolean
  readonly pendingHighlights: number
  /** Contributions retained by standalone snippets until their request ends. */
  readonly snippetSessions: number
  readonly diffs: DiffSyntaxSnapshot
  readonly treeSitter: TreeSitterWorkerOwnerSnapshot | null
}

export interface HighlightingService {
  /** Highlights a standalone snippet off the main thread. Rejects on abort, failure or disposal. */
  highlight(text: string, options: HighlightOptions): Promise<HighlightResult>
  /** The grammar a label or language id selects, or null for plain text. */
  grammarFor(language: string, filename?: string): string | null
  /** Structure (folds, brackets, injections, selection) and built-in palette colors. */
  syntaxProvider(): TreeSitterSyntaxProvider
  /** Imported-theme colors for documents; one provider per theme source. */
  highlighterProvider(theme: HighlightingThemeSource): EditorHighlighterProvider
  /** Whether documents under this theme take colors from the highlighter provider. */
  usesHighlighter(theme: HighlightingThemeSource): boolean
  /** The backend documents and diffs use under this theme; one object per source and engine. */
  documentBackend(theme: HighlightingThemeSource): HighlightingDocumentBackend
  /** False when the diff is prepared, on screen, or being prepared under this theme's engine. */
  canPrepareDiff(file: DiffFile, theme: HighlightingThemeSource): boolean
  /** Parses a diff ahead of its view and keeps the result; resolves true when it kept one. */
  prepareDiff(
    file: DiffFile,
    theme: HighlightingThemeSource,
    signal?: AbortSignal,
  ): Promise<boolean>
  /** A stable factory for borrowing source readers during diff pane activation. */
  borrowDiffSyntax(theme: HighlightingThemeSource): DiffPreparedSyntax
  awaitIdle(): Promise<void>
  awaitRuntimeSessionIdle(runtimeSessionId: string): Promise<void>
  inspect(): HighlightingServiceSnapshot
  dispose(): Promise<void>
}

export class HighlightingError extends Error {
  public constructor(
    public readonly code: 'aborted' | 'disposed' | 'unavailable' | 'failed',
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options)
    this.name = code === 'aborted' ? 'AbortError' : 'HighlightingError'
  }
}

const PLAIN_TEXT = 'text'
const DEFAULT_FOREGROUND = '#d4d4d4'
const DEFAULT_BACKGROUND = '#1e1e1e'
// Without a workspace census, every grammar a code workspace commonly holds, loaded behind paint.
const DEFAULT_PRELOAD_GRAMMARS = [
  'css',
  'html',
  'javascript',
  'json',
  'markdown',
  'tsx',
  'typescript',
  'python',
  'rust',
  'go',
  'shellscript',
  'yaml',
  'toml',
] as const

export function createHighlightingService(
  options: HighlightingServiceOptions = {},
): HighlightingService {
  return new EditorHighlightingService(options)
}

class EditorHighlightingService implements HighlightingService {
  private treeSitterBackend: TreeSitterWorkerOwner | null = null
  private treeSitterProvider: TreeSitterSyntaxProvider | null = null
  private readonly highlighterProviders = new WeakMap<
    HighlightingThemeSource,
    EditorHighlighterProvider
  >()
  private readonly lastImportedTheme = new WeakMap<HighlightingThemeSource, string>()
  private readonly backends = new WeakMap<
    HighlightingThemeSource,
    Partial<Record<HighlightingDocumentBackend['kind'], HighlightingDocumentBackend>>
  >()
  private readonly sourceIds = new WeakMap<HighlightingThemeSource, number>()
  private readonly diffs = new DiffSyntaxStore()
  private readonly diffBorrowers = new WeakMap<HighlightingThemeSource, DiffPreparedSyntax>()
  private defaultTheme: Promise<HighlightTheme> | null = null
  private snippetSessions = 0
  private nextSnippetId = 1
  private readonly pending = new Set<Promise<unknown>>()
  // Callers waiting on shared acquisition settle when the service goes; the acquisition itself
  // belongs to no single caller.
  private readonly lifetime = new AbortController()
  // Imported themes by id: the content revision documents were last given, and the worker name
  // that carries it, so same-id content changes reach open sessions as a theme change.
  private readonly documentThemes = new Map<string, { revision: string; name: string }>()
  // The exact registration each worker name was given, captured with its revision: resolving the
  // id again later could return newer content under an older revision's name.
  private readonly documentThemeContent = new Map<string, VscodeTheme>()
  // The latest notification per id; an acquisition that a newer one overtook publishes nothing.
  private readonly documentThemeRefreshes = new Map<string, number>()
  private disposeTask: Promise<void> | null = null

  public constructor(private readonly options: HighlightingServiceOptions) {}

  public async highlight(text: string, highlight: HighlightOptions): Promise<HighlightResult> {
    const task = this.runHighlight(text, highlight)
    this.pending.add(task)
    void task.finally(() => this.pending.delete(task)).catch(() => undefined)
    return task
  }

  public grammarFor(language: string, filename?: string): string | null {
    const resolution = this.resolveSource({ languageId: language, filename })
    return resolution?.packLanguageId ?? resolution?.languageId ?? null
  }

  public syntaxProvider(): TreeSitterSyntaxProvider {
    this.assertLive()
    if (this.treeSitterProvider) return this.treeSitterProvider

    const backend = this.ensureTreeSitterBackend()
    const provider = createTreeSitterSyntaxProvider({
      workerOwner: backend,
      warmLanguages: () => this.preloadGrammars(),
    })
    for (const contribution of TREE_SITTER_LANGUAGE_CONTRIBUTIONS) {
      provider.registerLanguage(contribution, { replace: true })
    }
    this.treeSitterProvider = provider
    return provider
  }

  public highlighterProvider(theme: HighlightingThemeSource): EditorHighlighterProvider {
    this.assertLive()
    const existing = this.highlighterProviders.get(theme)
    if (existing) return existing

    const syntax = this.syntaxProvider()
    const provider = createTreeSitterHighlighterProvider({
      syntaxProvider: syntax,
      warmLanguages: () => this.preloadGrammars(DEFAULT_PRELOAD_GRAMMARS),
      onThemeChanged: theme.subscribe && ((listener) => this.onDocumentTheme(theme, listener)),
      resolveTheme: (name) => this.importedTheme(name),
      theme: () => this.documentThemeName(this.importedThemeId(theme)),
      maxTokenizationLineLength: this.options.maxTokenizationLineLength,
    })
    this.highlighterProviders.set(theme, provider)
    return provider
  }

  public usesHighlighter(theme: HighlightingThemeSource): boolean {
    return theme.current().format === 'vscode'
  }

  public documentBackend(theme: HighlightingThemeSource): HighlightingDocumentBackend {
    this.assertLive()
    const kind = this.usesHighlighter(theme) ? 'highlighter' : 'tree-sitter'
    const cached = this.backends.get(theme) ?? {}
    this.backends.set(theme, cached)
    // Stable identity keeps diff sessions alive when only their colors change.
    cached[kind] ??=
      kind === 'highlighter'
        ? { kind, provider: this.highlighterProvider(theme) }
        : { kind, provider: this.syntaxProvider() }
    return cached[kind]
  }

  public canPrepareDiff(file: DiffFile, theme: HighlightingThemeSource): boolean {
    this.assertLive()
    return this.diffs.canPrepare(file, this.diffScope(theme), this.documentBackend(theme))
  }

  public prepareDiff(
    file: DiffFile,
    theme: HighlightingThemeSource,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (this.disposeTask) return Promise.reject(disposedError())
    return this.diffs.prepare(file, this.diffScope(theme), this.documentBackend(theme), signal)
  }

  public borrowDiffSyntax(theme: HighlightingThemeSource): DiffPreparedSyntax {
    this.assertLive()
    const current = this.diffBorrowers.get(theme)
    if (current) return current

    const borrow: DiffPreparedSyntax = ({ file, side, signal }) => {
      if (this.disposeTask) return null
      return this.diffs.borrow(
        file,
        side,
        this.diffScope(theme),
        this.documentBackend(theme),
        signal,
      )
    }
    this.diffBorrowers.set(theme, borrow)
    return borrow
  }

  public async awaitIdle(): Promise<void> {
    await Promise.allSettled(this.pending)
    await (this.treeSitterBackend?.awaitIdleFence?.() ?? Promise.resolve())
  }

  public async awaitRuntimeSessionIdle(runtimeSessionId: string): Promise<void> {
    await (this.treeSitterBackend?.awaitRuntimeSessionIdle?.(runtimeSessionId) ?? Promise.resolve())
  }

  public inspect(): HighlightingServiceSnapshot {
    return {
      disposed: this.disposeTask !== null,
      pendingHighlights: this.pending.size,
      snippetSessions: this.snippetSessions,
      diffs: this.diffs.inspect(),
      treeSitter: this.treeSitterBackend?.inspect() ?? null,
    }
  }

  public dispose(): Promise<void> {
    if (this.disposeTask) return this.disposeTask

    const completion = Promise.withResolvers<void>()
    this.disposeTask = completion.promise
    this.lifetime.abort()
    const pending = Array.from(this.pending)
    const treeSitter = this.treeSitterBackend
    const provider = this.treeSitterProvider
    this.treeSitterBackend = null
    this.treeSitterProvider = null
    this.defaultTheme = null
    this.documentThemes.clear()
    this.documentThemeContent.clear()
    this.documentThemeRefreshes.clear()
    this.diffs.dispose()
    void Promise.allSettled(pending)
      .then(() => Promise.allSettled([provider?.dispose(), treeSitter?.dispose()]))
      .then(() => completion.resolve(), completion.reject)
    return this.disposeTask
  }

  private async runHighlight(text: string, highlight: HighlightOptions): Promise<HighlightResult> {
    const { signal } = highlight
    this.assertLive()
    throwIfAborted(signal)
    const requested = highlight.theme ?? (await this.live(this.loadDefaultTheme(), signal))
    const source = { languageId: highlight.language, filename: highlight.filename }
    const resolution = this.resolveSource(source)
    if (requested.format === 'editor') {
      if (resolution) {
        return this.highlightStructure(text, source, resolution.languageId, requested, signal)
      }
      const palette = effectiveEditorTheme(requested.definition)
      const revision = revisionName(requested.name ?? 'editor', requested.definition)
      return highlightResult(PLAIN_TEXT, revision, [], palette)
    }
    const registration = workerThemeRegistration(requested.definition)
    const revision = revisionName(registration.name, registration)
    this.assertLive()
    const snippet = createSnippetDocument(text, 'as-submitted')
    const analysis = createEditorDocumentAnalysis({
      buffer: snippet.buffer,
      documentId: `highlight-snippet-${this.nextSnippetId++}`,
    })
    const syntax = this.syntaxProvider()
    const provider = createTreeSitterHighlighterProvider({
      syntaxProvider: syntax,
      resolveTheme: async () => ({ ...registration, name: revision }),
      theme: revision,
      maxTokenizationLineLength: this.options.maxTokenizationLineLength,
    })
    this.snippetSessions++
    try {
      const result = resolution
        ? await this.live(
            analysis.contributions
              .request(provider.operation, source, {
                kind: 'latest',
                audience: analysis.contributions.createAudience({ signal }),
                signal,
              })
              .settled.then((outcome) => {
                if (outcome.kind === 'completed') return outcome.result
                if (outcome.kind === 'failed') throw outcome.failure
                throw new HighlightingError(
                  'unavailable',
                  'This environment cannot complete a highlighting request',
                )
              }),
            signal,
          )
        : null
      if (resolution && !result) {
        throw new HighlightingError(
          'unavailable',
          'This environment cannot start a highlighting worker',
        )
      }
      const tokens = result ? snippet.submittedTokens(result.tokens).map(freezeToken) : []
      const palette = result ? result.theme : await this.live(provider.loadTheme!(), signal)
      this.assertLive()
      const language = result ? (treeSitterGrammarForResult(result) ?? PLAIN_TEXT) : PLAIN_TEXT
      return highlightResult(language, revision, tokens, palette ?? importVscodeTheme(registration))
    } catch (error) {
      if (error instanceof HighlightingError) throw error
      throw new HighlightingError('failed', 'The highlighting worker failed', { cause: error })
    } finally {
      this.finishSnippet(analysis)
    }
  }

  /**
   * A built-in palette colors through Tree-sitter captures, as its documents do: one transient
   * session, disposed however the request ends, with capture variables resolved against the palette.
   */
  private async highlightStructure(
    text: string,
    source: { readonly languageId: string; readonly filename?: string },
    languageId: string,
    theme: Extract<HighlightTheme, { format: 'editor' }>,
    signal: AbortSignal | undefined,
  ): Promise<HighlightResult> {
    if (typeof Worker === 'undefined') {
      throw new HighlightingError('unavailable', 'This environment cannot start a syntax worker')
    }
    const palette = effectiveEditorTheme(theme.definition)
    const foreground = palette.foregroundColor ?? DEFAULT_FOREGROUND
    const snippet = createSnippetDocument(text, 'as-document')
    const analysis = createEditorDocumentAnalysis({
      buffer: snippet.buffer,
      documentId: `highlight-snippet-${this.nextSnippetId++}`,
    })
    const session = analysis.borrowStructural({
      provider: this.syntaxProvider(),
      ...source,
      includeHighlights: true,
    })
    if (!session) {
      analysis.dispose()
      throw new HighlightingError('failed', `No syntax operation for ${languageId}`)
    }

    this.snippetSessions += 1
    try {
      const result = await this.live(session.refresh(snippet.textSnapshot), signal).catch(
        (error: unknown) => {
          if (error instanceof HighlightingError) throw error
          throw new HighlightingError('failed', 'The syntax worker failed', { cause: error })
        },
      )
      this.assertLive()
      const tokens = snippet
        .submittedTokens(result.tokens)
        .map((token) => paletteToken(token, palette, foreground))
      const revision = revisionName(theme.name ?? 'editor', theme.definition)
      return highlightResult(
        result.projection.language.languageId ?? PLAIN_TEXT,
        revision,
        tokens,
        palette,
      )
    } finally {
      this.finishSnippet(analysis, () => session.dispose())
    }
  }

  private resolveSource(source: TreeSitterLanguageSource): ResolvedTreeSitterSourceLanguage | null {
    const provider = this.treeSitterProvider
    if (!provider) return catalogLanguage(source)
    const resolved = resolveTreeSitterSourceLanguage(source, undefined, provider)
    if (!resolved) return null
    const registered = provider.resolveLanguageAlias?.(resolved.languageId)
    if (registered)
      return registered === resolved.languageId ? resolved : { languageId: registered }
    const fallback = provider.resolveLanguageAlias?.(resolved.fallbackLanguageId)
    return fallback ? { languageId: fallback } : null
  }

  private finishSnippet(analysis: EditorDocumentAnalysis, releaseSession?: () => void): void {
    let failed = false
    let failure: unknown
    try {
      releaseSession?.()
    } catch (error) {
      failed = true
      failure = error
    }
    try {
      analysis.dispose()
    } catch (error) {
      if (!failed) {
        failed = true
        failure = error
      }
    }
    this.snippetSessions--
    if (failed) throw failure
  }

  /** `task` for one caller: rejects when that caller aborts or the service is disposed. */
  private live<T>(task: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    const lifetime = this.lifetime.signal
    if (lifetime.aborted) return Promise.reject(disposedError())
    return new Promise<T>((resolve, reject) => {
      const onDispose = () => reject(disposedError())
      lifetime.addEventListener('abort', onDispose, { once: true })
      abortable(task, signal)
        .then(resolve, reject)
        .finally(() => {
          lifetime.removeEventListener('abort', onDispose)
        })
    })
  }

  private loadDefaultTheme(): Promise<HighlightTheme> {
    // Import only the default static theme JSON so consumer bundlers emit zero Shiki runtime.
    this.defaultTheme ??= import('@shikijs/themes/github-dark').then((module): HighlightTheme => ({
      format: 'vscode',
      definition: module.default,
    }))
    return this.defaultTheme
  }

  private diffScope(theme: HighlightingThemeSource): string {
    let id = this.sourceIds.get(theme)
    if (id === undefined) {
      id = this.nextSnippetId++
      this.sourceIds.set(theme, id)
    }
    return `${this.documentBackend(theme).kind}:${id}`
  }

  private ensureTreeSitterBackend(): TreeSitterWorkerOwner {
    this.assertLive()
    if (this.treeSitterBackend) return this.treeSitterBackend

    this.treeSitterBackend = createTreeSitterWorkerOwner({
      workerFactory: this.options.treeSitterWorker,
      maxTokenizationLineLength: this.options.maxTokenizationLineLength,
    })
    return this.treeSitterBackend
  }

  // `name` is the id, or the id's revision name after its content changed.
  private async importedTheme(name: string) {
    const captured = this.documentThemeContent.get(name)
    if (captured) return workerThemeRegistration(captured, name)

    const registration = await this.resolveImported(name)
    if (!this.disposeTask && !this.documentThemes.has(name)) {
      this.documentThemes.set(name, { revision: revisionName(name, registration), name })
      this.documentThemeContent.set(name, registration)
    }
    return workerThemeRegistration(registration, name)
  }

  private async resolveImported(id: string) {
    const resolve = this.options.resolveTheme
    if (!resolve) throw new Error(`No theme resolver configured for ${id}`)

    return workerThemeRegistration(await resolve(id), id)
  }

  private documentThemeName(id: string): string {
    return this.documentThemes.get(id)?.name ?? id
  }

  /**
   * Sessions hear a theme change only after the id's current content has been read, so a
   * same-id replacement arrives under a new worker name and recolours instead of being skipped.
   */
  private onDocumentTheme(theme: HighlightingThemeSource, listener: () => void): () => void {
    return (
      theme.subscribe?.(() => {
        void this.refreshDocumentTheme(theme).then(listener, listener)
      }) ?? (() => undefined)
    )
  }

  private async refreshDocumentTheme(theme: HighlightingThemeSource): Promise<void> {
    if (this.disposeTask) return
    const selection = theme.current()
    if (selection.format !== 'vscode') return

    const id = selection.id
    const refresh = (this.documentThemeRefreshes.get(id) ?? 0) + 1
    this.documentThemeRefreshes.set(id, refresh)
    const registration = await this.resolveImported(id)
    if (this.disposeTask || this.documentThemeRefreshes.get(id) !== refresh) return

    const revision = revisionName(id, registration)
    const known = this.documentThemes.get(id)
    if (known?.revision === revision) return

    const name = known ? revision : id
    this.documentThemes.set(id, { revision, name })
    this.documentThemeContent.set(name, registration)
  }

  // A document asked for colors in the instant a built-in palette replaced the imported one keeps
  // the last imported theme rather than naming one the resolver cannot load.
  private importedThemeId(theme: HighlightingThemeSource): string {
    const selection = theme.current()
    if (selection.format === 'vscode') {
      this.lastImportedTheme.set(theme, selection.id)
      return selection.id
    }
    const fallback = this.lastImportedTheme.get(theme) ?? theme.importedFallback?.()
    if (fallback) return fallback
    throw new Error('Documents requested imported-theme colors under a built-in palette')
  }

  private preloadGrammars(defaults: readonly string[] = []): readonly string[] {
    const languages = this.options.preloadLanguages?.()
    if (!languages) return defaults

    const grammars = new Set<string>()
    for (const language of languages) {
      const resolved = this.resolveSource(language)
      if (resolved) grammars.add(resolved.languageId)
    }
    return Array.from(grammars)
  }

  private assertLive(): void {
    if (!this.disposeTask) return
    throw new HighlightingError('disposed', 'The highlighting service was disposed')
  }
}

function highlightResult(
  language: string,
  themeRevision: string,
  tokens: readonly Readonly<EditorToken>[],
  palette: EditorTheme,
): HighlightResult {
  return Object.freeze({
    language,
    themeRevision,
    tokens: Object.freeze(tokens),
    foreground: palette.foregroundColor ?? DEFAULT_FOREGROUND,
    background: palette.backgroundColor ?? DEFAULT_BACKGROUND,
  })
}

function paletteToken(
  token: EditorToken,
  palette: EditorTheme,
  foreground: string,
): Readonly<EditorToken> {
  const style = { ...token.style }
  if (style.color) style.color = resolveEditorThemeColor(style.color, palette) ?? foreground
  if (style.backgroundColor) {
    const background = resolveEditorThemeColor(style.backgroundColor, palette)
    if (background) style.backgroundColor = background
    else delete style.backgroundColor
  }
  return Object.freeze({ start: token.start, end: token.end, style: Object.freeze(style) })
}

function freezeToken(token: EditorToken): Readonly<EditorToken> {
  return Object.freeze({ ...token, style: Object.freeze({ ...token.style }) })
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return
  throw new HighlightingError('aborted', 'Highlight aborted', { cause: signal.reason })
}

function disposedError(): HighlightingError {
  return new HighlightingError('disposed', 'The highlighting service was disposed')
}

// Abort settles the caller now; the shared work it was waiting on runs on for other callers.
function abortable<T>(task: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return task
  throwIfAborted(signal)

  return new Promise<T>((resolve, reject) => {
    const onAbort = () =>
      reject(new HighlightingError('aborted', 'Highlight aborted', { cause: signal.reason }))
    signal.addEventListener('abort', onAbort, { once: true })
    task.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}
