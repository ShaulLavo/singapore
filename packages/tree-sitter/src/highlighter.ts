import type {
  EditorHighlightResult,
  EditorHighlighterProvider,
  EditorPlugin,
} from '@singapore-editor/core/extensions'
import {
  defineHighlighterOperation,
  waitForDocumentWork,
  type DocumentRead,
  type EditorHighlighterRuntime,
  type HighlighterOperationContext,
} from '@singapore-editor/core/internal/document-worker'
import {
  editorThemeFromVscodeTheme,
  type EditorTheme,
  type VscodeThemeRegistration,
} from '@singapore-editor/core/rendering'
import {
  EditorTokenStore,
  createEditorRuntimeSessionId,
  type EditorSyntaxLanguageId,
} from '@singapore-editor/core/syntax'
import { retainDefaultTreeSitterOwner, type DefaultTreeSitterOwnerLease } from './defaultProvider'
import { createTreeSitterInputEdits } from './treeSitter/edits'
import {
  extensionForDocumentId,
  inferSignatureLanguageForDocument,
  resolveTreeSitterLanguageAlias,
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

export type TreeSitterHighlightLanguageMap = Partial<Record<EditorSyntaxLanguageId, string>>

export type TreeSitterThemeRegistrationResolver = (
  theme: string,
) => Promise<VscodeThemeRegistration>

export type TreeSitterHighlighterProviderOptions = {
  readonly resolveTheme: TreeSitterThemeRegistrationResolver
  readonly theme?: string | (() => string)
  readonly languages?: TreeSitterHighlightLanguageMap
  readonly languageResolver?: TreeSitterLanguageResolver
  readonly onThemeChanged?: (listener: () => void) => (() => void) | void
  readonly workerOwner?: TreeSitterWorkerOwner
  readonly warmLanguages?: () => readonly TreeSitterLanguageId[]
  readonly maxTokenizationLineLength?: () => number
}

export type TreeSitterHighlighterPluginOptions = TreeSitterHighlighterProviderOptions & {
  readonly name?: string
}

export type ResolvedTreeSitterHighlightLanguage = {
  readonly languageId: TreeSitterLanguageId
  readonly packLanguageId?: string
  readonly fallbackLanguageId?: TreeSitterLanguageId
}

const DEFAULT_THEME = 'github-dark'

const DEFAULT_LANGUAGE_MAP: TreeSitterHighlightLanguageMap = {
  css: 'css',
  'f#': 'fsharp',
  fs: 'fsharp',
  fsharp: 'fsharp',
  html: 'html',
  javascriptreact: 'jsx',
  javascript: 'javascript',
  js: 'javascript',
  json: 'json',
  node: 'javascript',
  ocaml: 'ocaml',
  ts: 'typescript',
  tsx: 'tsx',
  typescriptreact: 'tsx',
  typescript: 'typescript',
}

export function createTreeSitterHighlighterPlugin(
  options: TreeSitterHighlighterPluginOptions,
): EditorPlugin {
  return {
    name: options.name ?? 'tree-sitter-highlighter',
    activate(context) {
      if (options.workerOwner) {
        return context.registerHighlighter(createTreeSitterHighlighterProvider(options))
      }
      const lease = retainDefaultTreeSitterOwner()
      try {
        const registration = context.registerHighlighter(
          createTreeSitterHighlighterProvider({ ...options, workerOwner: lease.owner }),
        )
        let disposed = false
        return {
          dispose: () => {
            if (disposed) return
            disposed = true
            try {
              registration.dispose()
            } finally {
              lease.release()
            }
          },
        }
      } catch (error) {
        lease.release()
        throw error
      }
    },
  }
}

/**
 * Builds a VS Code-theme highlighter provider backed by the shared Tree-sitter worker and
 * `@shaulavo/tree-sitter-scope-compat` (Wave 1 native packs + universal Zed-plus capture fallback).
 */
export function createTreeSitterHighlighterProvider(
  options: TreeSitterHighlighterProviderOptions,
): EditorHighlighterProvider {
  const themeCache = createThemeResolverCache(options.resolveTheme)
  let warmedKey: string | null = null
  const warm = (backend: TreeSitterWorkerClient) => {
    const languageIds = options.warmLanguages?.() ?? []
    const key = languageIds.join('\n')
    if (languageIds.length === 0 || key === warmedKey || !options.languageResolver) return
    warmedKey = key
    void warmHighlightLanguages(options.languageResolver, backend, languageIds)
  }

  return {
    loadTheme: async () => {
      const lease = options.workerOwner ? null : retainDefaultTreeSitterOwner()
      const owner = options.workerOwner ?? lease!.owner
      try {
        return await loadConfiguredTheme(options, themeCache, treeSitterBackendForOwner(owner))
      } finally {
        lease?.release()
      }
    },
    operation: defineHighlighterOperation((context) => {
      const lease = options.workerOwner ? null : retainDefaultTreeSitterOwner()
      const owner = options.workerOwner ?? lease!.owner
      const backend = treeSitterBackendForOwner(owner)
      try {
        const session = createSession(context, options, themeCache, backend, lease, () =>
          warm(backend),
        )
        if (!session) lease?.release()
        return session
      } catch (error) {
        lease?.release()
        throw error
      }
    }),
  }
}

const ownLanguageEntry = (
  map: TreeSitterHighlightLanguageMap | undefined,
  key: string,
): string | undefined => (map && Object.hasOwn(map, key) ? map[key] : undefined)

const resolvePackOrCanonicalLanguage = (
  raw: string,
  languageResolver?: TreeSitterLanguageResolver,
): ResolvedTreeSitterHighlightLanguage => {
  if (raw === 'jsx' || raw === 'javascriptreact') {
    return { languageId: 'javascript', packLanguageId: 'jsx' }
  }
  if (raw === 'tsx' || raw === 'typescriptreact') {
    return { languageId: 'tsx', packLanguageId: 'tsx' }
  }
  const canonical =
    languageResolver?.resolveLanguageAlias?.(raw) ?? resolveTreeSitterLanguageAlias(raw) ?? raw
  return { languageId: canonical }
}

export const treeSitterHighlightLanguageForDocument = (
  options: Pick<HighlighterOperationContext, 'documentId' | 'languageId'>,
  languages: TreeSitterHighlightLanguageMap | undefined,
  languageResolver?: TreeSitterLanguageResolver,
): ResolvedTreeSitterHighlightLanguage | null => {
  if (!options.languageId) return null

  const configured = ownLanguageEntry(languages, options.languageId)
  if (configured !== undefined) {
    return resolvePackOrCanonicalLanguage(configured, languageResolver)
  }

  if (
    options.languageId === 'jsx' ||
    options.languageId === 'javascriptreact' ||
    options.languageId === 'tsx' ||
    options.languageId === 'typescriptreact'
  ) {
    return resolvePackOrCanonicalLanguage(options.languageId, languageResolver)
  }

  const canonical =
    languageResolver?.resolveLanguageAlias?.(options.languageId) ??
    ownLanguageEntry(DEFAULT_LANGUAGE_MAP, options.languageId) ??
    resolveTreeSitterLanguageAlias(options.languageId) ??
    options.languageId

  const signature = inferSignatureLanguageForDocument(options.documentId, canonical)
  if (signature) {
    return { languageId: signature, fallbackLanguageId: canonical }
  }

  const dialect = languageForDocumentExtension(options.documentId, canonical)
  if (dialect === 'tsx') {
    return { languageId: 'tsx', packLanguageId: 'tsx', fallbackLanguageId: canonical }
  }
  if (dialect === 'jsx') {
    return { languageId: 'javascript', packLanguageId: 'jsx' }
  }
  return { languageId: canonical }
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

const createSession = (
  context: HighlighterOperationContext,
  options: TreeSitterHighlighterProviderOptions,
  themeCache: ThemeResolverCache,
  backend: TreeSitterWorkerClient,
  ownerLease: DefaultTreeSitterOwnerLease | null,
  onFirstHighlight: () => void,
): EditorHighlighterRuntime | null => {
  if (!backend.canUseWorker()) return null
  const resolved = treeSitterHighlightLanguageForDocument(
    context,
    options.languages,
    options.languageResolver,
  )
  if (!resolved) return null

  return new TreeSitterHighlighterSession({
    context,
    languageId: resolved.languageId,
    packLanguageId: resolved.packLanguageId,
    fallbackLanguageId: resolved.fallbackLanguageId,
    options,
    themeCache,
    backend,
    ownerLease,
    onFirstHighlight,
  })
}

type SessionInit = {
  readonly context: HighlighterOperationContext
  readonly languageId: TreeSitterLanguageId
  readonly packLanguageId?: string
  readonly fallbackLanguageId?: TreeSitterLanguageId
  readonly options: TreeSitterHighlighterProviderOptions
  readonly themeCache: ThemeResolverCache
  readonly backend: TreeSitterWorkerClient
  readonly ownerLease: DefaultTreeSitterOwnerLease | null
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

  public async analyze(read: DocumentRead, signal?: AbortSignal): Promise<EditorHighlightResult> {
    const work = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal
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
    this.task = release.then(
      () => {
        this.init.ownerLease?.release()
      },
      () => {
        this.init.ownerLease?.release()
      },
    )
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

  private async runAnalyze(read: DocumentRead, work: AbortSignal): Promise<EditorHighlightResult> {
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
      if (!this.init.options.languageResolver && this.selectRegisteredLanguage()) {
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
      return { tokens: this.store ?? EditorTokenStore.empty(), theme: this.currentTheme }
    } finally {
      await prepared.dispose()
    }
  }

  private async retryWithMissingLanguages(
    initial: Awaited<ReturnType<TreeSitterWorkerClient['highlightOpen']>>,
    source: Parameters<TreeSitterWorkerClient['highlightOpen']>[0]['source'],
    themeRegistration: VscodeThemeRegistration,
    maxLineLength: number,
    work: AbortSignal,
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
    signal: AbortSignal,
  ): Promise<boolean> {
    const resolver = this.init.options.languageResolver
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
    work: AbortSignal,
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
    signal: AbortSignal,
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
      return { tokens: this.store ?? EditorTokenStore.empty(), theme: this.currentTheme }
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
    if (primary) return this.applyRegisteredLanguage(primary, this.packLanguageId)
    if (!this.fallbackLanguageId) return false
    const fallback = this.init.backend.resolveRegisteredLanguage(this.fallbackLanguageId)
    if (!fallback) return false
    return this.applyRegisteredLanguage(fallback, undefined)
  }

  private async ensureLanguageRegistered(signal: AbortSignal): Promise<boolean> {
    const resolver = this.init.options.languageResolver
    if (!resolver) {
      this.selectRegisteredLanguage()
      return true
    }
    const currentGen = this.init.backend.generation
    if (this.registeredGeneration !== null && this.registeredGeneration === currentGen) {
      return this.languageSupported
    }

    this.activePackLanguageId = this.packLanguageId
    let descriptors = await waitForDocumentWork(
      resolveTreeSitterLanguageClosure(resolver, this.languageId),
      signal,
    )
    if (descriptors.length === 0 && this.fallbackLanguageId) {
      descriptors = await waitForDocumentWork(
        resolveTreeSitterLanguageClosure(resolver, this.fallbackLanguageId),
        signal,
      )
      if (descriptors.length > 0) {
        this.activePackLanguageId = undefined
      }
    }
    if (descriptors.length === 0) {
      this.languageSupported = false
      this.registeredGeneration = currentGen
      return false
    }
    this.resolvedLanguageId = descriptors[0]!.id
    await waitForDocumentWork(this.init.backend.registerLanguages(descriptors), signal)
    this.languageSupported = true
    this.registeredGeneration = this.init.backend.generation
    return true
  }

  private adoptPlainResult(
    read: DocumentRead,
    themeRegistration: VscodeThemeRegistration,
    work: AbortSignal,
  ): EditorHighlightResult {
    this.lifetime.signal.throwIfAborted()
    const theme = editorThemeFromVscodeTheme(themeRegistration)
    this.analysedRead = read
    this.opened = false
    this.store = EditorTokenStore.empty()
    this.currentTheme = theme
    this.init.backend.setHighlightUntokenizedLines(this.runtimeSessionId, 0)
    if (!this.firstHighlightFired) {
      this.firstHighlightFired = true
      this.init.onFirstHighlight()
    }
    work.throwIfAborted()
    return { tokens: this.store, theme }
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

const languageForDocumentExtension = (
  documentId: string,
  languageId: EditorSyntaxLanguageId,
): string | null => {
  const extension = extensionForDocumentId(documentId)
  if (languageId === 'typescript' && extension === '.tsx') return 'tsx'
  if (languageId === 'javascript' && extension === '.jsx') return 'jsx'
  return null
}
