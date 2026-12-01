import { createEditorRuntimeSessionId } from '@singapore-editor/core'

export type TreeSitterLanguageId = string

export type TreeSitterLanguageAssets = {
  readonly wasmUrl: string
  readonly highlightQuerySource?: string
  readonly foldQuerySource?: string
  readonly injectionQuerySource?: string
  readonly mergeUnitQuerySource?: string
  /**
   * Grammars the language's native support loads besides `wasmUrl`. Markdown names `resolver`
   * (tree-sitter-md.wasm) and `math` (tree-sitter-markdown-math.wasm); MDX, which parses its
   * prose with the same support, also names `markdown`. They come from the language's plugin so
   * an app that never highlights Markdown never bundles them.
   */
  readonly extraWasmUrls?: Readonly<Record<string, string>>
}

type TreeSitterLanguageContributionMetadata = {
  readonly id: TreeSitterLanguageId
  readonly extensions?: readonly string[]
  readonly aliases?: readonly string[]
  readonly filenames?: readonly string[]
  readonly injectionDependencies?: readonly string[]
}

type TreeSitterInlineLanguageContribution = TreeSitterLanguageContributionMetadata &
  TreeSitterLanguageAssets & {
    readonly load?: never
  }

type TreeSitterLazyLanguageContribution = TreeSitterLanguageContributionMetadata & {
  readonly load: () => Promise<TreeSitterLanguageAssets>
  /**
   * Optional explicit cache key for deduplicating lazy language loaders across plugin instances.
   * When omitted, loader identity is tracked by function reference rather than source text.
   */
  readonly cacheKey?: string
}

export type TreeSitterLanguageContribution =
  | TreeSitterInlineLanguageContribution
  | TreeSitterLazyLanguageContribution

export type TreeSitterLanguageDescriptor = TreeSitterLanguageContributionMetadata &
  TreeSitterLanguageAssets & {
    readonly extensions: readonly string[]
    readonly aliases: readonly string[]
    /** Binds cached worker assets to the registry entry that resolved them. */
    readonly registrationKey?: string
  }

export type TreeSitterLanguageRegistrationOptions = {
  readonly replace?: boolean
}

export type TreeSitterLanguageDisposable = {
  dispose(): void
}

export type TreeSitterLanguageScope = {
  /** Active registration keys indexed by canonical language id. */
  readonly ids: Readonly<Record<TreeSitterLanguageId, string>>
  readonly aliases: Readonly<Record<string, TreeSitterLanguageId>>
}

export type TreeSitterLanguageResolver = {
  resolveTreeSitterLanguage(
    languageId: TreeSitterLanguageId,
  ): Promise<TreeSitterLanguageDescriptor | null>
  resolveLanguageAlias?(alias: string | null | undefined): TreeSitterLanguageId | null
  languageScope?(): TreeSitterLanguageScope
  resolveTreeSitterLanguageById?(
    id: TreeSitterLanguageId,
  ): Promise<TreeSitterLanguageDescriptor | null>
}

type TreeSitterLanguageRegistration = {
  readonly contribution: TreeSitterLanguageContribution
  readonly id: TreeSitterLanguageId
  readonly key: string
  readonly aliases: readonly string[]
  descriptorPromise: Promise<TreeSitterLanguageDescriptor> | null
}

export class TreeSitterLanguageRegistry implements TreeSitterLanguageResolver {
  private readonly registrations: TreeSitterLanguageRegistration[] = []
  private readonly fallbackRegistrations: TreeSitterLanguageRegistration[] = []
  private readonly fallbackLeases = new Map<
    TreeSitterLanguageContribution,
    {
      readonly registration: TreeSitterLanguageRegistration
      references: number
    }
  >()
  private effective: ReadonlyMap<string, TreeSitterLanguageRegistration> | null = null

  constructor(private readonly onEffectiveChange?: () => void) {}

  public registerLanguage(
    contribution: TreeSitterLanguageContribution,
    options: TreeSitterLanguageRegistrationOptions = {},
  ): TreeSitterLanguageDisposable {
    const registration = createRegistration(contribution)
    this.assertCanRegister(registration.id, options)
    this.registrations.push(registration)
    this.invalidateEffective()

    return {
      dispose: () => this.unregisterLanguage(this.registrations, registration),
    }
  }

  public retainFallbackLanguage(
    contribution: TreeSitterLanguageContribution,
  ): TreeSitterLanguageDisposable {
    const entry = this.fallbackLeases.get(contribution) ?? this.registerFallback(contribution)
    entry.references += 1
    let released = false
    return {
      dispose: () => {
        if (released) return
        released = true
        if (--entry.references > 0 || this.fallbackLeases.get(contribution) !== entry) return
        this.fallbackLeases.delete(contribution)
        this.unregisterLanguage(this.fallbackRegistrations, entry.registration)
      },
    }
  }

  private registerFallback(contribution: TreeSitterLanguageContribution) {
    const registration = createRegistration(contribution)
    const entry = { registration, references: 0 }
    this.fallbackLeases.set(contribution, entry)
    this.fallbackRegistrations.push(registration)
    if (!this.registrations.some((candidate) => candidate.id === registration.id)) {
      this.invalidateEffective()
    }
    return entry
  }

  public hasLanguage(languageId: string | null | undefined): boolean {
    const id = normalizeOptionalLanguageId(languageId)
    if (!id) return false
    return this.activeRegistrationForId(id) !== null
  }

  public languageScope(): TreeSitterLanguageScope {
    const ids = new Map<TreeSitterLanguageId, string>()
    const aliases = new Map<string, TreeSitterLanguageId>()
    for (const registration of this.effectiveRegistrations().values()) {
      ids.set(registration.id, registration.key)
      for (const name of registration.aliases.concat(registration.id.toLowerCase())) {
        if (!aliases.has(name)) aliases.set(name, registration.id)
      }
    }
    return {
      ids: Object.fromEntries(ids),
      aliases: Object.fromEntries(aliases),
    }
  }

  public resolveLanguageAlias(alias: string | null | undefined): TreeSitterLanguageId | null {
    const normalized = normalizeOptionalAlias(alias)
    if (!normalized) return null

    const registration = this.findActiveRegistration((candidate) => {
      if (candidate.id.toLowerCase() === normalized) return true
      return candidate.aliases.includes(normalized)
    })
    return registration?.id ?? null
  }

  public async resolveTreeSitterLanguage(
    languageId: TreeSitterLanguageId,
  ): Promise<TreeSitterLanguageDescriptor | null> {
    const id = this.resolveLanguageAlias(languageId) ?? normalizeLanguageId(languageId)
    return this.resolveTreeSitterLanguageById(id)
  }

  public async resolveTreeSitterLanguageById(
    id: TreeSitterLanguageId,
  ): Promise<TreeSitterLanguageDescriptor | null> {
    const registration = this.activeRegistrationForId(id)
    if (!registration) return null

    if (!registration.descriptorPromise) {
      registration.descriptorPromise = resolveTreeSitterLanguageContribution(
        registration.contribution,
      ).then((descriptor) => ({ ...descriptor, registrationKey: registration.key }))
    }

    return registration.descriptorPromise
  }

  public clear(): void {
    this.registrations.length = 0
    this.fallbackRegistrations.length = 0
    this.fallbackLeases.clear()
    this.effective = null
  }

  private assertCanRegister(
    languageId: TreeSitterLanguageId,
    options: TreeSitterLanguageRegistrationOptions,
  ): void {
    if (options.replace || !this.registrations.some((entry) => entry.id === languageId)) return
    throw new Error(`Tree-sitter language "${languageId}" is already registered`)
  }

  private unregisterLanguage(
    tier: TreeSitterLanguageRegistration[],
    registration: TreeSitterLanguageRegistration,
  ): void {
    const index = tier.indexOf(registration)
    if (index === -1) return
    const active = this.activeRegistrationForId(registration.id) === registration
    tier.splice(index, 1)
    if (active) this.invalidateEffective()
  }

  private findActiveRegistration(
    predicate: (registration: TreeSitterLanguageRegistration) => boolean,
  ): TreeSitterLanguageRegistration | null {
    for (const registration of this.effectiveRegistrations().values()) {
      if (predicate(registration)) return registration
    }
    return null
  }

  private activeRegistrationForId(
    languageId: TreeSitterLanguageId,
  ): TreeSitterLanguageRegistration | null {
    return this.effectiveRegistrations().get(languageId) ?? null
  }

  private effectiveRegistrations(): ReadonlyMap<string, TreeSitterLanguageRegistration> {
    if (this.effective) return this.effective
    const entries = new Map<string, TreeSitterLanguageRegistration>()
    this.addTier(entries, this.registrations)
    this.addTier(entries, this.fallbackRegistrations)
    return (this.effective = entries)
  }

  private addTier(
    entries: Map<string, TreeSitterLanguageRegistration>,
    tier: readonly TreeSitterLanguageRegistration[],
  ): void {
    for (let index = tier.length - 1; index >= 0; index -= 1) {
      const registration = tier[index]!
      if (!entries.has(registration.id)) entries.set(registration.id, registration)
    }
  }

  private invalidateEffective(): void {
    this.effective = null
    this.onEffectiveChange?.()
  }
}

export const createTreeSitterLanguageRegistry = (): TreeSitterLanguageRegistry =>
  new TreeSitterLanguageRegistry()

export const resolveTreeSitterLanguageContribution = async (
  contribution: TreeSitterLanguageContribution,
): Promise<TreeSitterLanguageDescriptor> => {
  const assets = await loadTreeSitterLanguageAssets(contribution)
  return createTreeSitterLanguageDescriptor(contribution, assets)
}

/** A language's descriptor followed by every language its injection queries name, transitively. */
export const resolveTreeSitterLanguageClosure = async (
  resolver: TreeSitterLanguageResolver,
  languageId: TreeSitterLanguageId,
  isCancelled: () => boolean = () => false,
): Promise<readonly TreeSitterLanguageDescriptor[]> => {
  const descriptor = await resolver.resolveTreeSitterLanguage(languageId)
  if (!descriptor || isCancelled()) return []
  return withInjectedLanguages(resolver, descriptor, isCancelled)
}

const withInjectedLanguages = async (
  resolver: TreeSitterLanguageResolver | undefined,
  descriptor: TreeSitterLanguageDescriptor,
  isCancelled: () => boolean,
): Promise<readonly TreeSitterLanguageDescriptor[]> => {
  const descriptors = [descriptor]
  const seen = new Set([descriptor.id])
  for (let index = 0; index < descriptors.length; index += 1) {
    const dependencies = descriptors[index]?.injectionDependencies ?? []
    for (const id of dependencies) {
      if (seen.has(id) || isCancelled()) continue
      seen.add(id)
      const injected = await resolver?.resolveTreeSitterLanguage(id)
      if (injected) descriptors.push(injected)
    }
  }
  return descriptors
}

export const resolveTreeSitterLanguageAlias = (
  alias: string | null | undefined,
  registry?: TreeSitterLanguageRegistry,
): TreeSitterLanguageId | null => registry?.resolveLanguageAlias(alias) ?? null

export const isTreeSitterLanguageId = (
  languageId: string | null | undefined,
): languageId is TreeSitterLanguageId => normalizeOptionalLanguageId(languageId) !== null

const createRegistration = (
  contribution: TreeSitterLanguageContribution,
): TreeSitterLanguageRegistration => ({
  contribution,
  id: normalizeLanguageId(contribution.id),
  key: createEditorRuntimeSessionId(),
  aliases: uniqueItems((contribution.aliases ?? []).map(normalizeAlias)),
  descriptorPromise: null,
})

const createTreeSitterLanguageDescriptor = (
  contribution: TreeSitterLanguageContribution,
  assets: TreeSitterLanguageAssets,
): TreeSitterLanguageDescriptor => ({
  id: normalizeLanguageId(contribution.id),
  extensions: uniqueItems((contribution.extensions ?? []).map(normalizeExtension)),
  aliases: uniqueItems((contribution.aliases ?? []).map(normalizeAlias)),
  filenames: contribution.filenames ?? [],
  injectionDependencies: contribution.injectionDependencies ?? [],
  wasmUrl: normalizeWasmUrl(assets.wasmUrl, contribution.id),
  highlightQuerySource: assets.highlightQuerySource,
  foldQuerySource: assets.foldQuerySource,
  injectionQuerySource: assets.injectionQuerySource,
  mergeUnitQuerySource: assets.mergeUnitQuerySource,
  ...(assets.extraWasmUrls ? { extraWasmUrls: assets.extraWasmUrls } : {}),
})

const loadTreeSitterLanguageAssets = async (
  contribution: TreeSitterLanguageContribution,
): Promise<TreeSitterLanguageAssets> => {
  if ('load' in contribution && contribution.load) return contribution.load()
  return contribution
}

const normalizeOptionalLanguageId = (
  languageId: string | null | undefined,
): TreeSitterLanguageId | null => {
  if (!languageId) return null

  const id = languageId.trim()
  return id.length > 0 ? id : null
}

const normalizeLanguageId = (languageId: string): TreeSitterLanguageId => {
  const id = normalizeOptionalLanguageId(languageId)
  if (id) return id

  throw new Error('Tree-sitter language id cannot be empty')
}

const normalizeOptionalAlias = (alias: string | null | undefined): string | null => {
  if (!alias) return null

  const normalized = alias.trim().toLowerCase()
  return normalized.length > 0 ? normalized : null
}

const normalizeAlias = (alias: string): string => {
  const normalized = normalizeOptionalAlias(alias)
  if (normalized) return normalized

  throw new Error('Tree-sitter language alias cannot be empty')
}

const normalizeExtension = (extension: string): string => {
  const normalized = extension.trim().toLowerCase()
  if (!normalized) throw new Error('Tree-sitter language extension cannot be empty')
  if (normalized.startsWith('.')) return normalized
  return `.${normalized}`
}

const normalizeWasmUrl = (wasmUrl: string, languageId: string): string => {
  const normalized = wasmUrl.trim()
  if (normalized) return normalized

  throw new Error(`Tree-sitter language "${languageId}" is missing a wasmUrl`)
}

const uniqueItems = <T>(items: readonly T[]): readonly T[] => Array.from(new Set(items))
