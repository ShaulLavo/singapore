import {
  withAbortSignals,
  defineHighlighterOperation,
  EditorDisposableStore,
  waitForDocumentWork,
  type DocumentRead,
  type EditorHighlighterRuntime,
  type HighlighterOperationContext,
} from '@singapore-editor/core/internals'
import {
  type PortableAbortSignal,
  type EditorHighlightResult,
  type EditorHighlighterProvider,
  editorThemeFromVscodeTheme,
  type EditorTheme,
  type VscodeThemeRegistration,
  EditorTokenStore,
  createEditorRuntimeSessionId,
} from '@singapore-editor/core'
import type { EditorPlugin } from '@singapore-editor/dom'

import { TreeSitterWorkerResource, type TreeSitterWorkerLease } from './workerResource'
import { createViewTreeSitterProvider, type TreeSitterSyntaxProvider } from './syntaxProvider'
import { editorSyntaxBinding } from './editorSyntaxBinding'
import { createTreeSitterInputEdits } from './treeSitter/edits'
import {
  resolveTreeSitterLanguageClosure,
  type TreeSitterLanguageDescriptor,
  type TreeSitterLanguageId,
  type TreeSitterLanguageResolver,
} from './treeSitter/registry'
import {
  treeSitterBackendForOwner,
  type TreeSitterWorkerClient,
  type TreeSitterWorkerOwner,
} from './treeSitter/workerClient'

import {
  resolveTreeSitterSourceLanguage,
  type TreeSitterHighlightLanguageMap,
} from './treeSitter/sourceLanguage'

const ACTUAL_GRAMMAR = Symbol('tree-sitter-highlight-grammar')

export function treeSitterGrammarForResult(result: EditorHighlightResult): string | null {
  const grammar = ACTUAL_GRAMMAR in result ? result[ACTUAL_GRAMMAR] : null
  return typeof grammar === 'string' ? grammar : null
}

export type TreeSitterThemeRegistrationResolver = (
  theme: string,
) => Promise<VscodeThemeRegistration>

export type TreeSitterHighlighterProviderOptions = {
  readonly resolveTheme: TreeSitterThemeRegistrationResolver
  readonly theme?: string | (() => string)
  readonly languages?: TreeSitterHighlightLanguageMap
  readonly languageResolver?: TreeSitterLanguageResolver
  readonly onThemeChanged?: (listener: () => void) => (() => void) | void
  readonly warmLanguages?: () => readonly TreeSitterLanguageId[]
  readonly maxTokenizationLineLength?: () => number
} & (
  | {
      /** Shares the worker and, by default, the language registry with this syntax provider. */
      readonly syntaxProvider: TreeSitterSyntaxProvider
      readonly workerOwner?: never
    }
  | { readonly syntaxProvider?: never; readonly workerOwner?: TreeSitterWorkerOwner }
)

export type TreeSitterHighlighterPluginOptions = TreeSitterHighlighterProviderOptions & {
  readonly name?: string
}

const DEFAULT_THEME = 'github-dark'

export function createTreeSitterHighlighterPlugin(
  options: TreeSitterHighlighterPluginOptions,
): EditorPlugin {
  return {
    name: options.name ?? 'tree-sitter-highlighter',
    activate(context) {
      const { workerOwner, ...themeOptions } = options
      if (workerOwner) {
        return context.registerHighlighter(
          createTreeSitterHighlighterProvider(options),
          editorSyntaxBinding,
        )
      }
      const registrations = new EditorDisposableStore()
      try {
        const syntaxProvider =
          options.syntaxProvider ??
          registrations.add(context.acquireViewResource(createViewTreeSitterProvider)).value
            .provider
        const lease = syntaxProvider.acquireWorker()
        if (!lease) throw new Error('Tree-sitter syntax provider is disposed')
        registrations.add(lease)
        registrations.add(
          context.registerHighlighter(
            createTreeSitterHighlighterProvider({ ...themeOptions, syntaxProvider }),
            editorSyntaxBinding,
          ),
        )
        return registrations
      } catch (error) {
        registrations.dispose()
        throw error
      }
    },
  }
}

/** Builds a VS Code theme highlighter using Tree-sitter and its scope compatibility queries. */
export function createTreeSitterHighlighterProvider(
  options: TreeSitterHighlighterProviderOptions,
): EditorHighlighterProvider {
  const owned = options.syntaxProvider
    ? null
    : new TreeSitterWorkerResource(
        options.workerOwner ? { workerOwner: options.workerOwner } : { idleTimeoutMs: 0 },
      )
  const acquire = () => options.syntaxProvider?.acquireWorker() ?? owned?.acquire()
  const languageResolver = options.languageResolver ?? options.syntaxProvider
  const themeCache = createThemeResolverCache(options.resolveTheme)
  const warmed = new WeakMap<TreeSitterWorkerClient, string>()
  const warm = (backend: TreeSitterWorkerClient) => {
    const languageIds = options.warmLanguages?.() ?? []
    const key = JSON.stringify([backend.generation, languageIds])
    if (languageIds.length === 0 || key === warmed.get(backend) || !languageResolver) return
    warmed.set(backend, key)
    void warmHighlightLanguages(languageResolver, backend, languageIds)
  }

  return {
    loadTheme: async () => {
      const lease = acquire()
      if (!lease) return undefined
      try {
        const backend = treeSitterBackendForOwner(lease.workerOwner)
        return await loadConfiguredTheme(options, themeCache, backend)
      } finally {
        lease.dispose()
      }
    },
    operation: defineHighlighterOperation((context) => {
      const lease = acquire()
      if (!lease) return null
      try {
        const backend = treeSitterBackendForOwner(lease.workerOwner)
        const resolved = backend.canUseWorker()
          ? resolveTreeSitterSourceLanguage(context, options.languages, languageResolver)
          : null
        if (!resolved) {
          lease.dispose()
          return null
        }
        return new TreeSitterHighlighterSession({
          context,
          ...resolved,
          options,
          languageResolver,
          themeCache,
          backend,
          lease,
          onFirstHighlight: () => warm(backend),
        })
      } catch (error) {
        lease.dispose()
        throw error
      }
    }),
  }
}

type ThemeResolverCache = {
  resolve(theme: string): Promise<VscodeThemeRegistration>
}

const createThemeResolverCache = (
  resolveTheme: TreeSitterThemeRegistrationResolver,
): ThemeResolverCache => {
  const inflight = new Map<string, Promise<VscodeThemeRegistration>>()
  return {
    resolve(theme: string): Promise<VscodeThemeRegistration> {
      const existing = inflight.get(theme)
      if (existing) return existing
      const pending = resolveTheme(theme).then((registration) => {
        if (!registration.name) {
          throw new Error('Tree-sitter highlight themes require a non-empty name')
        }
        return registration
      })
      inflight.set(theme, pending)
      void pending.catch(() => inflight.delete(theme))
      return pending
    },
  }
}

const configuredThemeName = (options: TreeSitterHighlighterProviderOptions): string => {
  const theme = options.theme
  if (typeof theme === 'function') return theme()
  return theme ?? DEFAULT_THEME
}

const loadConfiguredTheme = async (
  options: TreeSitterHighlighterProviderOptions,
  themeCache: ThemeResolverCache,
  backend: TreeSitterWorkerClient,
): Promise<EditorTheme | null | undefined> => {
  const themeRevision = configuredThemeName(options)
  const themeRegistration = await themeCache.resolve(themeRevision)
  if (!backend.canUseWorker()) return undefined
  const result = await backend.highlightTheme({ themeRevision, themeRegistration })
  return result?.theme
}

type SessionInit = {
  readonly context: HighlighterOperationContext
  readonly languageId: TreeSitterLanguageId
  readonly packLanguageId?: string
  readonly fallbackLanguageId?: TreeSitterLanguageId
  readonly options: TreeSitterHighlighterProviderOptions
  readonly themeCache: ThemeResolverCache
  readonly backend: TreeSitterWorkerClient
  readonly lease: TreeSitterWorkerLease
  readonly languageResolver: TreeSitterLanguageResolver | undefined
  readonly onFirstHighlight: () => void
}

class TreeSitterHighlighterSession implements EditorHighlighterRuntime {
  private readonly documentId: string
  private readonly runtimeSessionId: string
  private readonly languageId: TreeSitterLanguageId
  private readonly fallbackLanguageId: TreeSitterLanguageId | undefined
  private resolvedLanguageId: TreeSitterLanguageId
  private readonly packLanguageId: string | undefined
  private activePackLanguageId: string | undefined
  private actualGrammar: string | null = null
  public readonly onDidChangeTheme: TreeSitterHighlighterProviderOptions['onThemeChanged']
  private themeRevision: string
  private themeRegistration: Promise<VscodeThemeRegistration>
  private analysedRead: DocumentRead | null = null
  private store: EditorTokenStore | null = null
  private currentTheme: EditorTheme | null | undefined
  private opened = false
  private workerGeneration = 0
  private registeredGeneration: number | null = null
  private languageSupported = true
  private openedLineLimit = 0
  private firstHighlightFired = false
  private disposed = false
  private readonly lifetime = new AbortController()
  private task: Promise<void> = Promise.resolve()

  public constructor(private readonly init: SessionInit) {
    this.documentId = init.context.documentId
    this.runtimeSessionId = init.context.runtimeSessionId ?? createEditorRuntimeSessionId()
    this.languageId = init.languageId
    this.fallbackLanguageId = init.fallbackLanguageId
    this.resolvedLanguageId = init.languageId
    this.packLanguageId = init.packLanguageId
    this.activePackLanguageId = init.packLanguageId
    this.onDidChangeTheme = init.options.onThemeChanged
    this.themeRevision = configuredThemeName(init.options)
    this.themeRegistration = init.themeCache.resolve(this.themeRevision)
    void this.themeRegistration.catch(() => undefined)
  }

  public configurationKey(): number | null {
    return this.disposed ? null : this.lineLimit()
  }

  public async analyze(
    read: DocumentRead,
    signal?: PortableAbortSignal,
  ): Promise<EditorHighlightResult> {
    if (!signal) return this.analyzeWithSignal(read, this.lifetime.signal)
    return withAbortSignals([this.lifetime.signal, signal], (work) =>
      this.analyzeWithSignal(read, work),
    )
  }

  private async analyzeWithSignal(
    read: DocumentRead,
    work: PortableAbortSignal,
  ): Promise<EditorHighlightResult> {
    work.throwIfAborted()
    if (this.init.context.source.read(read.revision) !== read) {
      throw new DOMException('Document revision belongs to another source', 'InvalidStateError')
    }
    return this.enqueueRequest(() => this.runAnalyze(read, work))
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.lifetime.abort()
    this.opened = false
    this.init.backend.setHighlightUntokenizedLines(this.runtimeSessionId, null)
    const release = this.task.then(
      () => this.init.backend.disposeDocument(this.runtimeSessionId),
      () => this.init.backend.disposeDocument(this.runtimeSessionId),
    )
    this.task = release.then(this.init.lease.dispose, this.init.lease.dispose)
  }

  private enqueueRequest(
    run: () => Promise<EditorHighlightResult>,
  ): Promise<EditorHighlightResult> {
    const result = this.task.then(run)
    this.task = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private async runAnalyze(
    read: DocumentRead,
    work: PortableAbortSignal,
  ): Promise<EditorHighlightResult> {
    work.throwIfAborted()
    const recolored = await this.synchronizeTheme(read, work)
    if (recolored) return recolored

    const supported = await this.ensureLanguageRegistered(work)
    const themeRegistration = await waitForDocumentWork(this.themeRegistration, work)
    const maxLineLength = this.lineLimit()
    work.throwIfAborted()

    if (!supported) {
      return this.adoptPlainResult(read, themeRegistration, work)
    }

    const prepared = await this.init.context.source.prepareReader(
      this.init.backend.sourceEndpoint,
      read,
      work,
    )
    if (!prepared || this.disposed) {
      await prepared?.dispose()
      throw new DOMException('Document source was released', 'AbortError')
    }

    try {
      work.throwIfAborted()
      let result = await this.dispatchHighlight(
        read,
        prepared.reference,
        themeRegistration,
        maxLineLength,
        work,
      )
      if (!this.init.languageResolver && this.selectRegisteredLanguage()) {
        work.throwIfAborted()
        result = await this.init.backend.highlightOpen(
          {
            documentId: this.documentId,
            runtimeSessionId: this.runtimeSessionId,
            languageId: this.resolvedLanguageId,
            packLanguageId: this.activePackLanguageId,
            themeRevision: this.themeRevision,
            themeRegistration,
            maxLineLength,
            source: prepared.reference,
          },
          work,
        )
      }
      result = await this.retryWithMissingLanguages(
        result,
        prepared.reference,
        themeRegistration,
        maxLineLength,
        work,
      )
      this.lifetime.signal.throwIfAborted()
      this.adoptResult(result, read, maxLineLength)
      work.throwIfAborted()
      return this.output()
    } finally {
      await prepared.dispose()
    }
  }

  private async retryWithMissingLanguages(
    initial: Awaited<ReturnType<TreeSitterWorkerClient['highlightOpen']>>,
    source: Parameters<TreeSitterWorkerClient['highlightOpen']>[0]['source'],
    themeRegistration: VscodeThemeRegistration,
    maxLineLength: number,
    work: PortableAbortSignal,
  ): Promise<Awaited<ReturnType<TreeSitterWorkerClient['highlightOpen']>>> {
    let result = initial
    const attempted = new Set<TreeSitterLanguageId>()
    for (let round = 0; round < 2; round += 1) {
      const missing = result?.missingLanguages?.filter((id) => !attempted.has(id)) ?? []
      if (missing.length === 0) break
      for (const id of missing) attempted.add(id)
      const registered = await this.registerMissingLanguages(missing, work)
      if (!registered) break
      work.throwIfAborted()
      result = await this.init.backend.highlightOpen(
        {
          documentId: this.documentId,
          runtimeSessionId: this.runtimeSessionId,
          languageId: this.resolvedLanguageId,
          packLanguageId: this.activePackLanguageId,
          themeRevision: this.themeRevision,
          themeRegistration,
          maxLineLength,
          source,
        },
        work,
      )
    }
    return result
  }

  private async registerMissingLanguages(
    languageIds: readonly TreeSitterLanguageId[],
    signal: PortableAbortSignal,
  ): Promise<boolean> {
    const resolver = this.init.languageResolver
    if (!resolver) return false
    const closures = await Promise.allSettled(
      languageIds.map((languageId) =>
        waitForDocumentWork(resolveTreeSitterLanguageClosure(resolver, languageId), signal),
      ),
    )
    signal.throwIfAborted()
    const descriptors = new Map<TreeSitterLanguageId, TreeSitterLanguageDescriptor>()
    for (const closure of closures) {
      if (closure.status === 'rejected') continue
      for (const descriptor of closure.value) {
        if (!descriptors.has(descriptor.id)) descriptors.set(descriptor.id, descriptor)
      }
    }
    if (descriptors.size === 0) return false
    await waitForDocumentWork(
      this.init.backend.registerLanguages([...descriptors.values()]),
      signal,
    )
    return true
  }

  private async dispatchHighlight(
    read: DocumentRead,
    source: Parameters<TreeSitterWorkerClient['highlightOpen']>[0]['source'],
    themeRegistration: VscodeThemeRegistration,
    maxLineLength: number,
    work: PortableAbortSignal,
  ) {
    const changes = this.analysedRead
      ? this.init.context.source.changesBetween(this.analysedRead.revision, read.revision)
      : null
    if (
      this.opened &&
      changes?.edits &&
      this.analysedRead &&
      this.openedLineLimit === maxLineLength
    ) {
      const inputEdits = createTreeSitterInputEdits(this.analysedRead.text, changes.edits)
      return this.init.backend.highlightEdit(
        {
          documentId: this.documentId,
          runtimeSessionId: this.runtimeSessionId,
          languageId: this.resolvedLanguageId,
          packLanguageId: this.activePackLanguageId,
          themeRevision: this.themeRevision,
          themeRegistration,
          maxLineLength,
          source,
          previousPoint: {
            ...source.point,
            revision: this.analysedRead.revision.point.revision,
            textVersion: this.analysedRead.revision.point.textVersion,
          },
          edits: changes.edits,
          inputEdits,
        },
        work,
      )
    }
    return this.init.backend.highlightOpen(
      {
        documentId: this.documentId,
        runtimeSessionId: this.runtimeSessionId,
        languageId: this.resolvedLanguageId,
        packLanguageId: this.activePackLanguageId,
        themeRevision: this.themeRevision,
        themeRegistration,
        maxLineLength,
        source,
      },
      work,
    )
  }

  private async synchronizeTheme(
    read: DocumentRead,
    signal: PortableAbortSignal,
  ): Promise<EditorHighlightResult | null> {
    signal.throwIfAborted()
    const snapshot = this.init.backend.inspect()
    if (snapshot.lifecycle !== 'ready' || snapshot.workerGeneration !== this.workerGeneration) {
      this.opened = false
    }
    const maxLineLength = this.lineLimit()
    const limitChanged = this.opened && this.openedLineLimit !== maxLineLength
    if (limitChanged) this.opened = false

    const nextTheme = configuredThemeName(this.init.options)
    const themeChanged = nextTheme !== this.themeRevision
    if (!themeChanged) return null

    const nextRegistration = await waitForDocumentWork(
      this.init.themeCache.resolve(nextTheme),
      signal,
    )
    if (this.disposed) return null

    this.themeRevision = nextTheme
    this.themeRegistration = Promise.resolve(nextRegistration)
    if (!this.opened) return null

    const result = await this.init.backend.highlightRecolor(
      {
        runtimeSessionId: this.runtimeSessionId,
        themeRevision: nextTheme,
        themeRegistration: nextRegistration,
        maxLineLength,
      },
      signal,
    )
    if (this.disposed) return null
    if (!result) {
      this.opened = false
      return null
    }

    this.adoptRecolorResult(result)
    signal.throwIfAborted()
    if (this.analysedRead === read) {
      return this.output()
    }
    return null
  }

  private applyRegisteredLanguage(
    languageId: TreeSitterLanguageId,
    packLanguageId: TreeSitterLanguageId | undefined,
  ): boolean {
    const changed =
      this.resolvedLanguageId !== languageId || this.activePackLanguageId !== packLanguageId
    this.resolvedLanguageId = languageId
    this.activePackLanguageId = packLanguageId
    if (changed) this.opened = false
    return changed
  }

  private selectRegisteredLanguage(): boolean {
    const primary = this.init.backend.resolveRegisteredLanguage(this.languageId)
    if (primary) return this.applyRegisteredLanguage(primary, this.packForParser(primary))
    if (!this.fallbackLanguageId) return false
    const fallback = this.init.backend.resolveRegisteredLanguage(this.fallbackLanguageId)
    if (!fallback) return false
    return this.applyRegisteredLanguage(fallback, undefined)
  }

  private packForParser(languageId: TreeSitterLanguageId): string | undefined {
    return languageId === this.languageId ? this.packLanguageId : undefined
  }

  private async ensureLanguageRegistered(signal: PortableAbortSignal): Promise<boolean> {
    const resolver = this.init.languageResolver
    if (!resolver) {
      this.selectRegisteredLanguage()
      return true
    }
    const currentGen = this.init.backend.generation
    if (this.registeredGeneration !== null && this.registeredGeneration === currentGen) {
      return this.languageSupported
    }

    let descriptors = await waitForDocumentWork(
      resolveTreeSitterLanguageClosure(resolver, this.languageId),
      signal,
    )
    if (descriptors.length === 0 && this.fallbackLanguageId) {
      descriptors = await waitForDocumentWork(
        resolveTreeSitterLanguageClosure(resolver, this.fallbackLanguageId),
        signal,
      )
    }
    if (descriptors.length === 0) {
      this.languageSupported = false
      this.registeredGeneration = currentGen
      return false
    }
    const languageId = descriptors[0]!.id
    this.applyRegisteredLanguage(languageId, this.packForParser(languageId))
    await waitForDocumentWork(this.init.backend.registerLanguages(descriptors), signal)
    this.languageSupported = true
    this.registeredGeneration = this.init.backend.generation
    return true
  }

  private adoptPlainResult(
    read: DocumentRead,
    themeRegistration: VscodeThemeRegistration,
    work: PortableAbortSignal,
  ): EditorHighlightResult {
    this.lifetime.signal.throwIfAborted()
    const theme = editorThemeFromVscodeTheme(themeRegistration)
    this.analysedRead = read
    this.opened = false
    this.store = EditorTokenStore.empty()
    this.currentTheme = theme
    this.actualGrammar = null
    this.init.backend.setHighlightUntokenizedLines(this.runtimeSessionId, 0)
    if (!this.firstHighlightFired) {
      this.firstHighlightFired = true
      this.init.onFirstHighlight()
    }
    work.throwIfAborted()
    return this.output()
  }

  private output(): EditorHighlightResult {
    const result: EditorHighlightResult & { readonly [ACTUAL_GRAMMAR]: string | null } = {
      tokens: this.store ?? EditorTokenStore.empty(),
      theme: this.currentTheme,
      [ACTUAL_GRAMMAR]: this.actualGrammar,
    }
    return result
  }

  private adoptResult(
    result: Awaited<ReturnType<TreeSitterWorkerClient['highlightOpen']>>,
    read: DocumentRead,
    maxLineLength: number,
  ): void {
    this.analysedRead = read
    this.opened = true
    this.openedLineLimit = maxLineLength
    this.workerGeneration = this.init.backend.inspect().workerGeneration
    this.adoptRecolorResult(result)
    if (!this.firstHighlightFired) {
      this.firstHighlightFired = true
      this.init.onFirstHighlight()
    }
  }

  private adoptRecolorResult(
    result: Awaited<ReturnType<TreeSitterWorkerClient['highlightOpen']>>,
  ): void {
    this.actualGrammar = result?.grammarId ?? null
    if (result?.theme !== undefined) this.currentTheme = result.theme
    if (result?.untokenizedLines !== undefined) {
      this.init.backend.setHighlightUntokenizedLines(this.runtimeSessionId, result.untokenizedLines)
    }
    if (result?.tokensPacked) {
      this.store = EditorTokenStore.fromPacked(result.tokensPacked)
    }
  }

  private lineLimit(): number {
    const configured = this.init.options.maxTokenizationLineLength?.()
    if (configured !== undefined && Number.isInteger(configured) && configured >= 1) {
      return configured
    }
    return this.init.backend.maxTokenizationLineLength()
  }
}

const warmHighlightLanguages = async (
  resolver: TreeSitterLanguageResolver,
  backend: TreeSitterWorkerClient,
  languageIds: readonly TreeSitterLanguageId[],
): Promise<void> => {
  const closures = await Promise.allSettled(
    languageIds.map((languageId) => resolveTreeSitterLanguageClosure(resolver, languageId)),
  )
  const descriptors = new Map<TreeSitterLanguageId, TreeSitterLanguageDescriptor>()
  for (const closure of closures) {
    if (closure.status === 'rejected') continue
    for (const descriptor of closure.value) {
      if (!descriptors.has(descriptor.id)) descriptors.set(descriptor.id, descriptor)
    }
  }
  await backend.warmLanguages([...descriptors.values()]).catch(() => undefined)
}
