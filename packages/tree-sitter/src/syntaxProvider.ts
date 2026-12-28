import {
  type EditorSyntaxProvider,
  type EditorDisposable,
  EditorDisposableStore,
} from '@singapore-editor/core'
import { defineStructuralOperation } from '@singapore-editor/core/internals'
import type { EditorPluginContext } from '@singapore-editor/dom'
import { editorSyntaxBinding } from './editorSyntaxBinding'

import type {
  TreeSitterLanguageAssets,
  TreeSitterLanguageContribution,
  TreeSitterLanguageDescriptor,
  TreeSitterLanguageDisposable,
  TreeSitterLanguageId,
  TreeSitterLanguageRegistrationOptions,
  TreeSitterLanguageResolver,
} from './treeSitter/registry'
import { TreeSitterLanguageRegistry, resolveTreeSitterLanguageClosure } from './treeSitter/registry'
import { resolveTreeSitterSourceLanguage } from './treeSitter/sourceLanguage'
import { TreeSitterSyntaxSession } from './session'
import { treeSitterSelectionRanges } from './structuralSelection'
import {
  createTreeSitterThemeController,
  type TreeSitterSessionThemeController,
  type TreeSitterThemeOptions,
  type TreeSitterThemeSelection,
} from './treeSitter/themeController'
import {
  DEFAULT_TREE_SITTER_MAX_TOKENIZATION_LINE_LENGTH,
  treeSitterBackendForOwner,
  type TreeSitterBackend,
} from './treeSitter/workerClient'

import {
  TreeSitterWorkerResource,
  type TreeSitterWorkerLease,
  type TreeSitterWorkerResourceOptions,
} from './workerResource'

export type { TreeSitterThemeOptions, TreeSitterThemeSelection }

export type TreeSitterSyntaxProviderOptions = TreeSitterWorkerResourceOptions & {
  /**
   * Languages to compile ahead of their first document, read each time a document's first parse
   * answers, so the host's set can change (a workspace switch) and paint is never delayed. Each is
   * compiled once with its injection closure; unknown ids and load failures are skipped.
   */
  readonly warmLanguages?: () => readonly TreeSitterLanguageId[]
  /** Optional theme source for unified VS Code / editor-palette token coloring. */
  readonly theme?: TreeSitterThemeOptions
}

export const attachSyntaxProvider = Symbol('tree-sitter.attach')
export const retainPluginLanguage = Symbol('tree-sitter.retain-language')
const providerRegistry = Symbol('tree-sitter.registry')

export type TreeSitterSyntaxProvider = EditorSyntaxProvider &
  TreeSitterLanguageResolver & {
    registerLanguage(
      contribution: TreeSitterLanguageContribution,
      options?: TreeSitterLanguageRegistrationOptions,
    ): TreeSitterLanguageDisposable
    /** Returns a lightweight view sharing this provider's worker and language registry under a theme. */
    withTheme(theme: TreeSitterThemeOptions): TreeSitterSyntaxProvider
    /** Retains the current worker owner, creating it if needed. Release the lease after use. */
    acquireWorker(): TreeSitterWorkerLease | null
    /** Closes the provider and terminates its owned worker (or detaches a themed view). */
    dispose(): Promise<void>
    readonly [providerRegistry]: TreeSitterLanguageRegistry
    [attachSyntaxProvider](context: EditorPluginContext): EditorDisposable
    [retainPluginLanguage](contribution: TreeSitterLanguageContribution): EditorDisposable
  }

type SharedProviderState = {
  readonly registry: TreeSitterLanguageRegistry
  readonly worker: TreeSitterWorkerResource
  readonly pluginLanguages: Map<string, { disposable: EditorDisposable; references: number }>
  readonly languageKey: (contribution: TreeSitterLanguageContribution) => string
  readonly defaultMaxLineLength: () => number
  readonly warm: (backend: TreeSitterBackend) => void
  readonly activeViewNotifiers: Set<() => void>
  registryVersion: number
  registerLanguage: TreeSitterSyntaxProvider['registerLanguage']
  retainPluginLanguage: TreeSitterSyntaxProvider[typeof retainPluginLanguage]
}

export const createTreeSitterSyntaxProvider = (
  options: TreeSitterSyntaxProviderOptions = {},
): TreeSitterSyntaxProvider => {
  const registry = new TreeSitterLanguageRegistry(() => registryChanged())
  const worker = new TreeSitterWorkerResource(options)
  const pluginLanguages = new Map<string, { disposable: EditorDisposable; references: number }>()
  const languageKey = createLanguageRegistrationKey()
  let warmed = new WeakMap<TreeSitterBackend, string>()
  const activeViewNotifiers = new Set<() => void>()
  let operationChangePending = false

  const defaultMaxLineLength = (): number => {
    if (options.workerOwner) return options.workerOwner.maxTokenizationLineLength()
    const configured = options.workerOptions?.maxTokenizationLineLength?.()
    if (configured !== undefined && Number.isInteger(configured) && configured >= 1) {
      return configured
    }
    return DEFAULT_TREE_SITTER_MAX_TOKENIZATION_LINE_LENGTH
  }

  const warm = (backend: TreeSitterBackend) => {
    const languageIds = options.warmLanguages?.() ?? []
    const key = JSON.stringify([backend.generation, languageIds])
    if (languageIds.length === 0 || key === warmed.get(backend)) return
    warmed.set(backend, key)
    void warmTreeSitterLanguages(registry, backend, languageIds)
  }

  const shared: SharedProviderState = {
    registry,
    worker,
    pluginLanguages,
    languageKey,
    defaultMaxLineLength,
    warm,
    activeViewNotifiers,
    registryVersion: 0,
    registerLanguage: () => {
      throw new Error('Not initialized')
    },
    retainPluginLanguage: () => {
      throw new Error('Not initialized')
    },
  }

  const registryChanged = () => {
    warmed = new WeakMap()
    shared.registryVersion += 1
    if (operationChangePending || activeViewNotifiers.size === 0) return

    operationChangePending = true
    // @justification Notify each attached view once after a plugin installs or removes its grammar batch.
    queueMicrotask(() => {
      operationChangePending = false
      for (const notify of Array.from(activeViewNotifiers)) {
        if (activeViewNotifiers.has(notify)) notify()
      }
    })
  }

  const registerLanguage: TreeSitterSyntaxProvider['registerLanguage'] = (
    contribution,
    registrationOptions,
  ) => {
    if (worker.disposed) throw new Error('Tree-sitter syntax provider is disposed')
    return registry.registerLanguage(contribution, registrationOptions)
  }

  const retainLanguage: TreeSitterSyntaxProvider[typeof retainPluginLanguage] = (contribution) => {
    const key = languageKey(contribution)
    const existing = pluginLanguages.get(key)
    const registration = existing ?? {
      disposable: registerLanguage(contribution, { replace: true }),
      references: 0,
    }
    if (!existing) pluginLanguages.set(key, registration)
    registration.references++
    let released = false
    return {
      dispose: () => {
        if (released) return
        released = true
        if (--registration.references > 0) return
        pluginLanguages.delete(key)
        registration.disposable.dispose()
      },
    }
  }

  shared.registerLanguage = registerLanguage
  shared.retainPluginLanguage = retainLanguage

  return createProviderView(shared, options.theme, true)
}

function createProviderView(
  shared: SharedProviderState,
  themeOptions: TreeSitterThemeOptions | undefined,
  ownsParentResources: boolean,
): TreeSitterSyntaxProvider {
  const themeController: TreeSitterSessionThemeController | undefined = themeOptions
    ? createTreeSitterThemeController(themeOptions, shared.defaultMaxLineLength)
    : undefined
  const operationListeners = new Set<() => void>()
  let viewDisposed = false

  const notifyOperationListeners = () => {
    if (viewDisposed) return
    for (const listener of Array.from(operationListeners)) {
      if (operationListeners.has(listener)) listener()
    }
  }

  const createOperation = () =>
    defineStructuralOperation((sessionOptions) => {
      if (viewDisposed) return null
      const resolved = resolveTreeSitterSourceLanguage(sessionOptions, undefined, shared.registry)
      if (!resolved) return null
      const lease = shared.worker.acquire()
      if (!lease) return null
      const primary = shared.registry.resolveLanguageAlias(resolved.languageId)
      const languageId = primary ?? resolved.fallbackLanguageId ?? resolved.languageId
      const packLanguageId =
        languageId === resolved.languageId ? resolved.packLanguageId : undefined
      try {
        const backend = treeSitterBackendForOwner(lease.workerOwner)
        return new TreeSitterSyntaxSession({
          ...sessionOptions,
          languageId,
          packLanguageId,
          languageResolver: shared.registry,
          backend,
          themeController,
          onFirstParse: () => shared.warm(backend),
          onDispose: lease.dispose,
        })
      } catch (error) {
        lease.dispose()
        throw error
      }
    })

  let cachedOperationVersion = shared.registryVersion
  let cachedOperation = createOperation()

  const attach = (context: EditorPluginContext): EditorDisposable => {
    const lease = shared.worker.acquire()
    if (!lease) throw new Error('Tree-sitter syntax provider is disposed')
    const registrations = new EditorDisposableStore()
    registrations.add(lease)
    try {
      registrations.add(context.registerSyntaxProvider(provider, editorSyntaxBinding))
      registrations.add(
        context.registerSelectionRangeProvider((selection) =>
          treeSitterSelectionRanges(selection.folds),
        ),
      )
      return registrations
    } catch (error) {
      registrations.dispose()
      throw error
    }
  }

  const themedMembers: Pick<
    EditorSyntaxProvider,
    'colorKey' | 'themeId' | 'loadTheme' | 'onDidChangeTheme'
  > = themeController
    ? {
        colorKey: () => themeController.colorKey(),
        themeId: () => themeController.themeId(),
        loadTheme: (signal) => themeController.loadTheme(signal),
        onDidChangeTheme: (listener) => themeController.subscribe(listener),
      }
    : {}

  const registeredLanguage = (languageId: string, filename?: string) => {
    const resolved = resolveTreeSitterSourceLanguage(
      { languageId, filename },
      undefined,
      shared.registry,
    )
    if (!resolved) return null
    return (
      shared.registry.resolveLanguageAlias(resolved.languageId) ??
      shared.registry.resolveLanguageAlias(resolved.fallbackLanguageId)
    )
  }

  const provider: TreeSitterSyntaxProvider = {
    [providerRegistry]: shared.registry,
    supportsLanguage: (languageId, filename) => registeredLanguage(languageId, filename) !== null,
    async prepareLanguage(languageId, filename) {
      if (viewDisposed) return
      const id = registeredLanguage(languageId, filename)
      if (!id) return
      const lease = shared.worker.acquire()
      if (!lease) return
      // The attached view holds its own lease. A slow asset loader must not
      // extend the worker's lifetime after the last view goes away.
      // Initialize the parser only. The actual session registers the resolved grammar.
      const runtime = treeSitterBackendForOwner(lease.workerOwner).warmLanguages([])
      lease.dispose()
      await Promise.all([runtime, shared.registry.resolveTreeSitterLanguageById(id)])
    },
    get operation() {
      if (cachedOperationVersion !== shared.registryVersion) {
        cachedOperationVersion = shared.registryVersion
        cachedOperation = createOperation()
      }
      return cachedOperation
    },
    onDidChangeOperation(listener) {
      if (viewDisposed) return { dispose: () => undefined }
      operationListeners.add(listener)
      if (operationListeners.size === 1) {
        shared.activeViewNotifiers.add(notifyOperationListeners)
      }
      return {
        dispose: () => {
          operationListeners.delete(listener)
          if (operationListeners.size === 0) {
            shared.activeViewNotifiers.delete(notifyOperationListeners)
          }
        },
      }
    },
    ...themedMembers,
    registerLanguage: shared.registerLanguage,
    resolveLanguageAlias: (alias) => shared.registry.resolveLanguageAlias(alias),
    resolveTreeSitterLanguage: (languageId) =>
      shared.registry.resolveTreeSitterLanguage(languageId),
    withTheme: (theme) => createProviderView(shared, theme, false),
    acquireWorker: () => shared.worker.acquire(),
    dispose: () => {
      viewDisposed = true
      operationListeners.clear()
      shared.activeViewNotifiers.delete(notifyOperationListeners)
      themeController?.dispose()
      if (!ownsParentResources) return Promise.resolve()
      shared.registry.clear()
      shared.pluginLanguages.clear()
      shared.activeViewNotifiers.clear()
      return shared.worker.dispose()
    },
    [attachSyntaxProvider]: (context) => context.acquireViewResource(attach),
    [retainPluginLanguage]: shared.retainPluginLanguage,
  }
  return provider
}

export function isTreeSitterSyntaxProvider(
  provider: EditorSyntaxProvider,
): provider is TreeSitterSyntaxProvider {
  return providerRegistry in provider
}

export function sharesTreeSitterRegistry(
  a: TreeSitterSyntaxProvider,
  b: TreeSitterSyntaxProvider,
): boolean {
  return a[providerRegistry] === b[providerRegistry]
}

export function retainTreeSitterFallbackLanguage(
  provider: TreeSitterSyntaxProvider,
  contribution: TreeSitterLanguageContribution,
): EditorDisposable {
  return provider[providerRegistry].retainFallbackLanguage(contribution)
}

export const createViewTreeSitterProvider = () => {
  const provider = createTreeSitterSyntaxProvider()
  return {
    provider,
    dispose: () => {
      void provider.dispose().catch(() => undefined)
    },
  }
}

const warmTreeSitterLanguages = async (
  resolver: TreeSitterLanguageResolver,
  backend: TreeSitterBackend,
  languageIds: readonly TreeSitterLanguageId[],
): Promise<void> => {
  if (!backend.warmLanguages) return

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
  // Best effort: a worker that cannot start fails the first document too, which reports it.
  await backend.warmLanguages(Array.from(descriptors.values())).catch(() => undefined)
}

const createLanguageRegistrationKey = () => {
  const loaderIds = new WeakMap<() => Promise<TreeSitterLanguageAssets>, number>()
  let nextLoaderId = 0

  const loaderSignature = (contribution: TreeSitterLanguageContribution) => {
    if (!contribution.load) return null
    if (contribution.cacheKey !== undefined) return { key: contribution.cacheKey }
    const id = loaderIds.get(contribution.load) ?? ++nextLoaderId
    loaderIds.set(contribution.load, id)
    return { id }
  }

  return (contribution: TreeSitterLanguageContribution): string =>
    JSON.stringify({
      aliases: sortedItems(contribution.aliases),
      assets: inlineAssetSignature(contribution),
      extensions: sortedItems(contribution.extensions),
      filenames: sortedItems(contribution.filenames),
      id: contribution.id,
      injectionDependencies: sortedItems(contribution.injectionDependencies),
      loader: loaderSignature(contribution),
    })
}

const inlineAssetSignature = (
  contribution: TreeSitterLanguageContribution,
): TreeSitterLanguageAssets | null => {
  if ('load' in contribution) return null

  return {
    foldQuerySource: contribution.foldQuerySource,
    highlightQuerySource: contribution.highlightQuerySource,
    injectionQuerySource: contribution.injectionQuerySource,
    mergeUnitQuerySource: contribution.mergeUnitQuerySource,
    wasmUrl: contribution.wasmUrl,
    extraWasmUrls: contribution.extraWasmUrls,
  }
}

const sortedItems = (items: readonly string[] | undefined): readonly string[] =>
  (items ?? []).toSorted()
