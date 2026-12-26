import { MarkdownLanguage } from './types'
import parserWasmUrl from 'web-tree-sitter/web-tree-sitter.wasm?url'
import type * as MarkdownSupportModule from './markdown'
import type * as ScopeCompatSupportModule from './scopeCompat'
import type { TreeSitterLanguageDescriptor, TreeSitterLanguageScope } from './registry'
import { Language, Query, Parser, heap } from 'web-tree-sitter'
import type { TreeSitterLanguageId, TreeSitterWorkerRetentionSnapshot } from './types'
import { bumpGrammarReplacementVersion, yieldWorker } from './workerCancellation'

export type HighlightRuntime = {
  readonly descriptor: TreeSitterLanguageDescriptor
  readonly language: Language
  highlightQuery: Query | null
}

export type Runtime = HighlightRuntime & {
  readonly parser: Parser
  foldQuery: Query | null
  injectionQuery: Query | null
  mergeUnitQuery: Query | null
  refCount: number
  retired: boolean
}

let parserInitPromise: Promise<void> | null = null

const languageDescriptors = new Map<TreeSitterLanguageId, TreeSitterLanguageDescriptor>()

const languageDescriptorOrder: TreeSitterLanguageId[] = []

let languageRegistryVersion = 0

const runtimePromises = new Map<TreeSitterLanguageId, Promise<Runtime>>()

export const isLanguageRegistered = (
  languageId: TreeSitterLanguageId,
  scope?: TreeSitterLanguageScope,
): boolean => {
  const descriptor = languageDescriptors.get(languageId)
  if (!descriptor) return false
  return (
    !scope ||
    (Object.hasOwn(scope.ids, languageId) && descriptor.registrationKey === scope.ids[languageId])
  )
}

export const currentLanguageRegistryVersion = (): number => languageRegistryVersion

export const registeredRuntime = (
  languageId: TreeSitterLanguageId,
  wasmUrl?: string,
): Promise<Runtime> | undefined => {
  if (wasmUrl !== undefined && languageDescriptors.get(languageId)?.wasmUrl !== wasmUrl)
    return undefined
  return runtimePromises.get(languageId)
}

export const ensureParserRuntime = async (): Promise<void> => {
  if (parserInitPromise) return parserInitPromise

  parserInitPromise = Parser.init({ locateFile: () => parserWasmUrl }).catch((error) => {
    parserInitPromise = null
    throw error
  })
  return parserInitPromise
}

export const registerLanguages = (
  descriptors: readonly TreeSitterLanguageDescriptor[],
  invalidateSnapshots: (languageId: TreeSitterLanguageId) => void,
): void => {
  for (const descriptor of descriptors) registerLanguage(descriptor, invalidateSnapshots)
}

const registerLanguage = (
  descriptor: TreeSitterLanguageDescriptor,
  invalidateSnapshots: (languageId: TreeSitterLanguageId) => void,
): void => {
  const normalized = normalizeLanguageDescriptor(descriptor)
  const existing = languageDescriptors.get(normalized.id)
  const wasLast = languageDescriptorOrder[languageDescriptorOrder.length - 1] === normalized.id

  languageDescriptors.set(normalized.id, normalized)
  moveLanguageToEnd(normalized.id)

  if (!existing) {
    languageRegistryVersion += 1
    return
  }
  const unchanged = languageDescriptorsEqual(existing, normalized)
  if (!unchanged || !wasLast) languageRegistryVersion += 1
  if (unchanged) return

  bumpGrammarReplacementVersion()
  disposeRuntimeForLanguage(normalized.id)
  invalidateSnapshots(normalized.id)
}

/**
 * Compiles grammars and queries ahead of their first document, one language per macrotask so a
 * parse that arrives meanwhile waits for at most one compile.
 */
export const warmLanguages = async (
  languageIds: readonly TreeSitterLanguageId[],
): Promise<undefined> => {
  for (const languageId of languageIds) {
    if (runtimePromises.has(languageId) || !languageDescriptors.has(languageId)) continue
    await yieldWorker()
    await warmLanguage(languageId).catch(() => undefined)
  }
  return undefined
}

type MarkdownSupport = typeof MarkdownSupportModule

let markdownSupport: MarkdownSupport | undefined

type ScopeCompatSupport = typeof ScopeCompatSupportModule

let scopeCompatSupport: ScopeCompatSupport | undefined

export const loadScopeCompat = async (): Promise<ScopeCompatSupport> => {
  await ensureParserRuntime()
  scopeCompatSupport ??= await import('./scopeCompat')
  return scopeCompatSupport
}

export const loadedScopeCompat = (): ScopeCompatSupport | undefined => scopeCompatSupport

// Only Markdown and MDX use tree-sitter-md, so the worker loads it with the first of them.
export const loadMarkdown = async (): Promise<MarkdownSupport> => {
  await ensureParserRuntime()
  const support = (markdownSupport ??= await import('./markdown'))
  await support.initializeMarkdown(markdownGrammarUrls())
  return support
}

// The Markdown and MDX registrations carry tree-sitter-md's grammars, so the worker itself
// references none and apps without either never emit them.
const markdownGrammarUrls = (): MarkdownSupportModule.MarkdownGrammarUrls => {
  const markdown = languageDescriptors.get(MarkdownLanguage.markdown)
  const urls = markdown
    ? { markdown: markdown.wasmUrl, ...markdown.extraWasmUrls }
    : languageDescriptors.get(MarkdownLanguage.mdx)?.extraWasmUrls
  const grammar = urls?.['markdown']
  const resolver = urls?.['resolver']
  if (!grammar || !resolver)
    throw new Error('Markdown needs a markdown or mdx language registered with its grammars')
  return { grammar, resolver }
}

/** For code that reads a Markdown document, which only exists once `loadMarkdown` has settled. */
export const loadedMarkdown = (): MarkdownSupport => {
  if (!markdownSupport) throw new Error('Markdown support was used before it loaded')
  return markdownSupport
}

// A failure stays in `runtimePromises`, so the language's first document reports it.
const warmLanguage = async (languageId: TreeSitterLanguageId): Promise<void> => {
  if (languageId === MarkdownLanguage.markdown || languageId === MarkdownLanguage.mdx) {
    await ensureParserRuntime()
    await loadMarkdown()
    if (languageId === MarkdownLanguage.markdown) return
  }
  const runtime = await ensureRuntime(languageId)
  ensureQuery(runtime, 'highlight')
  ensureQuery(runtime, 'fold')
  ensureQuery(runtime, 'injection')
}

export const ensureRuntime = async (languageId: TreeSitterLanguageId): Promise<Runtime> => {
  const existing = runtimePromises.get(languageId)
  if (existing) return existing

  const promise = createRuntime(languageId)
  runtimePromises.set(languageId, promise)
  return promise
}

const createRuntime = async (languageId: TreeSitterLanguageId): Promise<Runtime> => {
  await ensureParserRuntime()

  const descriptor = languageDescriptors.get(languageId)
  if (!descriptor) throw new Error(`Tree-sitter language "${languageId}" is not registered`)

  const language = await Language.load(descriptor.wasmUrl)
  const parser = new Parser()
  parser.setLanguage(language)

  return {
    descriptor,
    language,
    parser,
    highlightQuery: null,
    foldQuery: null,
    injectionQuery: null,
    mergeUnitQuery: null,
    refCount: 0,
    retired: false,
  }
}

export const retainRuntime = (runtime: Runtime): (() => void) => {
  runtime.refCount += 1
  let released = false
  return () => {
    if (released) return
    released = true
    runtime.refCount = Math.max(0, runtime.refCount - 1)
    disposeRuntimeIfUnused(runtime)
  }
}

export const ensureQuery = (
  runtime: Runtime,
  kind: 'highlight' | 'fold' | 'injection',
): Query | null => {
  if (kind === 'highlight') return ensureHighlightQuery(runtime)
  if (kind === 'fold') return ensureFoldQuery(runtime)
  return ensureInjectionQuery(runtime)
}

export const ensureHighlightQuery = (runtime: HighlightRuntime): Query | null => {
  if (!runtime.descriptor.highlightQuerySource) return null
  if (runtime.descriptor.highlightQuerySource.trim().length === 0) return null
  if (runtime.highlightQuery) return runtime.highlightQuery

  runtime.highlightQuery = new Query(runtime.language, runtime.descriptor.highlightQuerySource)
  return runtime.highlightQuery
}

const ensureFoldQuery = (runtime: Runtime): Query | null => {
  if (!runtime.descriptor.foldQuerySource) return null
  if (runtime.foldQuery) return runtime.foldQuery

  runtime.foldQuery = new Query(runtime.language, runtime.descriptor.foldQuerySource)
  return runtime.foldQuery
}

const ensureInjectionQuery = (runtime: Runtime): Query | null => {
  if (!runtime.descriptor.injectionQuerySource) return null
  if (runtime.descriptor.injectionQuerySource.trim().length === 0) return null
  if (runtime.injectionQuery) return runtime.injectionQuery

  runtime.injectionQuery = new Query(runtime.language, runtime.descriptor.injectionQuerySource)
  return runtime.injectionQuery
}

export const resolveRegisteredLanguageAlias = (
  alias: string | null | undefined,
  scope?: TreeSitterLanguageScope,
): TreeSitterLanguageId | null => {
  const id = resolveInjectionLanguageId(alias, scope)
  return id && isLanguageRegistered(id, scope) ? id : null
}

/** Resolves a scoped name even if its configured grammar still needs to be loaded. */
export const resolveInjectionLanguageId = (
  alias: string | null | undefined,
  scope?: TreeSitterLanguageScope,
): TreeSitterLanguageId | null => {
  if (!alias) return null

  const normalized = alias.trim().toLowerCase()
  if (!normalized) return null
  if (scope) return Object.hasOwn(scope.aliases, normalized) ? scope.aliases[normalized]! : null

  for (let index = languageDescriptorOrder.length - 1; index >= 0; index -= 1) {
    const languageId = languageDescriptorOrder[index]!
    const descriptor = languageDescriptors.get(languageId)
    if (!descriptor) continue
    if (descriptor.id.toLowerCase() === normalized) return descriptor.id
    if (descriptor.aliases.map((item) => item.toLowerCase()).includes(normalized)) {
      return descriptor.id
    }
  }

  return null
}

const disposeRuntime = (runtime: Runtime): void => {
  runtime.highlightQuery?.delete()
  runtime.highlightQuery = null
  runtime.foldQuery?.delete()
  runtime.foldQuery = null
  runtime.injectionQuery?.delete()
  runtime.injectionQuery = null
  runtime.mergeUnitQuery?.delete()
  runtime.mergeUnitQuery = null
  runtime.parser.delete()
}

const disposeRuntimeIfUnused = (runtime: Runtime): void => {
  if (!runtime.retired || runtime.refCount > 0) return
  disposeRuntime(runtime)
}

const retireRuntime = (runtime: Runtime): void => {
  if (runtime.retired) return
  runtime.retired = true
  disposeRuntimeIfUnused(runtime)
}

const disposeRuntimeForLanguage = (languageId: TreeSitterLanguageId): void => {
  scopeCompatSupport?.disposeScopePacksForLanguage(languageId)
  const runtime = runtimePromises.get(languageId)
  if (!runtime) return

  runtimePromises.delete(languageId)
  void runtime.then(retireRuntime).catch(() => undefined)
}

export const disposeAllScopeCompat = (): void => {
  scopeCompatSupport?.disposeAllScopeCompat()
}

export const scopeCompatRetentionCounts = (): TreeSitterWorkerRetentionSnapshot['highlight'] =>
  scopeCompatSupport?.inspectScopeCompatRetention() ?? {
    packCount: 0,
    themeCount: 0,
  }

export const disposeLanguageRuntimes = (): void => {
  languageDescriptors.clear()
  languageDescriptorOrder.length = 0
  languageRegistryVersion += 1
  bumpGrammarReplacementVersion()
  for (const promise of runtimePromises.values()) {
    void promise.then(retireRuntime).catch(() => undefined)
  }
  runtimePromises.clear()
  parserInitPromise = null
}

export const settledLanguageRuntimes = async (): Promise<ReadonlySet<Runtime>> => {
  const results = await Promise.allSettled(runtimePromises.values())
  const runtimes = new Set<Runtime>()
  for (const result of results) {
    if (result.status === 'fulfilled') runtimes.add(result.value)
  }
  return runtimes
}

export const languageRuntimeCounts = () => ({
  registeredLanguages: languageDescriptors.size,
  runtimeEntries: runtimePromises.size,
})

export const inspectWasmMemory = async (): Promise<
  TreeSitterWorkerRetentionSnapshot['shared']['wasmMemory']
> => {
  const initialization = await Promise.allSettled(parserInitPromise ? [parserInitPromise] : [])
  if (initialization[0]?.status !== 'fulfilled') return { kind: 'uninitialized' }
  const bytes = heap().buffer.byteLength
  return { kind: 'committed', bytes, pages: bytes / 65_536 }
}

const normalizeLanguageDescriptor = (
  descriptor: TreeSitterLanguageDescriptor,
): TreeSitterLanguageDescriptor => ({
  id: normalizeLanguageId(descriptor.id),
  registrationKey: descriptor.registrationKey,
  wasmUrl: normalizeWasmUrl(descriptor.wasmUrl, descriptor.id),
  extensions: uniqueItems(descriptor.extensions.map(normalizeExtension)),
  aliases: uniqueItems(descriptor.aliases.map(normalizeAlias)),
  highlightQuerySource: descriptor.highlightQuerySource,
  foldQuerySource: descriptor.foldQuerySource,
  injectionQuerySource: descriptor.injectionQuerySource,
  mergeUnitQuerySource: descriptor.mergeUnitQuerySource,
  extraWasmUrls: descriptor.extraWasmUrls,
})

const moveLanguageToEnd = (languageId: TreeSitterLanguageId): void => {
  const index = languageDescriptorOrder.indexOf(languageId)
  if (index !== -1) languageDescriptorOrder.splice(index, 1)
  languageDescriptorOrder.push(languageId)
}

const languageDescriptorsEqual = (
  left: TreeSitterLanguageDescriptor,
  right: TreeSitterLanguageDescriptor,
): boolean =>
  left.id === right.id &&
  left.wasmUrl === right.wasmUrl &&
  sameItems(left.extensions, right.extensions) &&
  sameItems(left.aliases, right.aliases) &&
  left.highlightQuerySource === right.highlightQuerySource &&
  left.foldQuerySource === right.foldQuerySource &&
  left.injectionQuerySource === right.injectionQuerySource &&
  left.mergeUnitQuerySource === right.mergeUnitQuerySource &&
  sameWasmUrls(left.extraWasmUrls, right.extraWasmUrls)

const sameWasmUrls = (
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean => {
  const leftKeys = Object.keys(left ?? {})
  if (leftKeys.length !== Object.keys(right ?? {}).length) return false
  return leftKeys.every((key) => left?.[key] === right?.[key])
}

const sameItems = (left: readonly string[], right: readonly string[]): boolean => {
  if (left.length !== right.length) return false
  return left.every((item, index) => item === right[index])
}

const normalizeLanguageId = (languageId: string): TreeSitterLanguageId => {
  const normalized = languageId.trim()
  if (normalized) return normalized

  throw new Error('Tree-sitter language id cannot be empty')
}

const normalizeWasmUrl = (wasmUrl: string, languageId: string): string => {
  const normalized = wasmUrl.trim()
  if (normalized) return normalized

  throw new Error(`Tree-sitter language "${languageId}" is missing a wasmUrl`)
}

const normalizeExtension = (extension: string): string => {
  const normalized = extension.trim().toLowerCase()
  if (!normalized) throw new Error('Tree-sitter language extension cannot be empty')
  if (normalized.startsWith('.')) return normalized
  return `.${normalized}`
}

const normalizeAlias = (alias: string): string => {
  const normalized = alias.trim().toLowerCase()
  if (normalized) return normalized

  throw new Error('Tree-sitter language alias cannot be empty')
}

const uniqueItems = <T>(items: readonly T[]): readonly T[] => Array.from(new Set(items))
