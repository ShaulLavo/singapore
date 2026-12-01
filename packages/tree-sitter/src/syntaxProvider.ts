import type { EditorSyntaxProvider, EditorDisposable } from '@singapore-editor/core'
import { EditorDisposableStore, defineStructuralOperation } from '@singapore-editor/core/internals'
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
import { treeSitterBackendForOwner, type TreeSitterBackend } from './treeSitter/workerClient'

import {
  TreeSitterWorkerResource,
  type TreeSitterWorkerLease,
  type TreeSitterWorkerResourceOptions,
} from './workerResource'

export type TreeSitterSyntaxProviderOptions = TreeSitterWorkerResourceOptions & {
  /**
   * Languages to compile ahead of their first document, read each time a document's first parse
   * answers, so the host's set can change (a workspace switch) and paint is never delayed. Each is
   * compiled once with its injection closure; unknown ids and load failures are skipped.
   */
  readonly warmLanguages?: () => readonly TreeSitterLanguageId[]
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
    /** Retains the current worker owner, creating it if needed. Release the lease after use. */
    acquireWorker(): TreeSitterWorkerLease | null
    /** Closes the provider and terminates its owned worker. */
    dispose(): Promise<void>
    readonly [providerRegistry]: TreeSitterLanguageRegistry
    [attachSyntaxProvider](context: EditorPluginContext): EditorDisposable
    [retainPluginLanguage](contribution: TreeSitterLanguageContribution): EditorDisposable
  }

export const createTreeSitterSyntaxProvider = (
  options: TreeSitterSyntaxProviderOptions = {},
): TreeSitterSyntaxProvider => {
  const registry = new TreeSitterLanguageRegistry(() => registryChanged())
  const worker = new TreeSitterWorkerResource(options)
  const pluginLanguages = new Map<string, { disposable: EditorDisposable; references: number }>()
  const languageKey = createLanguageRegistrationKey()
  let warmed = new WeakMap<TreeSitterBackend, string>()
  const operationListeners = new Set<() => void>()
  let operationChangePending = false

  const registerLanguage: TreeSitterSyntaxProvider['registerLanguage'] = (
    contribution,
    registrationOptions,
  ) => {
    if (worker.disposed) throw new Error('Tree-sitter syntax provider is disposed')
    return registry.registerLanguage(contribution, registrationOptions)
  }

  const warm = (backend: TreeSitterBackend) => {
    const languageIds = options.warmLanguages?.() ?? []
    const key = JSON.stringify([backend.generation, languageIds])
    if (languageIds.length === 0 || key === warmed.get(backend)) return
    warmed.set(backend, key)
    void warmTreeSitterLanguages(registry, backend, languageIds)
  }

  const attach = (context: EditorPluginContext): EditorDisposable => {
    const lease = worker.acquire()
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

  const createOperation = () =>
    defineStructuralOperation((sessionOptions) => {
      const resolved = resolveTreeSitterSourceLanguage(sessionOptions, undefined, registry)
      if (!resolved) return null
      const lease = worker.acquire()
      if (!lease) return null
      const languageId =
        registry.resolveLanguageAlias(resolved.languageId) ??
        resolved.fallbackLanguageId ??
        resolved.languageId
      try {
        const backend = treeSitterBackendForOwner(lease.workerOwner)
        return new TreeSitterSyntaxSession({
          ...sessionOptions,
          languageId,
          languageResolver: registry,
          backend,
          onFirstParse: () => warm(backend),
          onDispose: lease.dispose,
        })
      } catch (error) {
        lease.dispose()
        throw error
      }
    })

  let operation = createOperation()
  const registryChanged = () => {
    warmed = new WeakMap()
    operation = createOperation()
    if (operationChangePending || operationListeners.size === 0) return

    operationChangePending = true
    // @justification Notify each attached view once after a plugin installs or removes its grammar batch.
    queueMicrotask(() => {
      operationChangePending = false
      for (const listener of Array.from(operationListeners)) {
        if (operationListeners.has(listener)) listener()
      }
    })
  }

  const provider: TreeSitterSyntaxProvider = {
    [providerRegistry]: registry,
    get operation() {
      return operation
    },
    onDidChangeOperation(listener) {
      operationListeners.add(listener)
      return {
        dispose: () => {
          operationListeners.delete(listener)
        },
      }
    },
    registerLanguage,
    resolveLanguageAlias: (alias) => registry.resolveLanguageAlias(alias),
    resolveTreeSitterLanguage: (languageId) => registry.resolveTreeSitterLanguage(languageId),
    acquireWorker: () => worker.acquire(),
    dispose: () => {
      registry.clear()
      pluginLanguages.clear()
      operationListeners.clear()
      return worker.dispose()
    },
    [attachSyntaxProvider]: (context) => context.acquireViewResource(attach),
    [retainPluginLanguage]: (contribution) => {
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
    },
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
