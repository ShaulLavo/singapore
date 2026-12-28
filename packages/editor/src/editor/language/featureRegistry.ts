import type { EditorDisposable, EditorSyntaxLanguageId } from '@singapore-editor/core'
import type { EditorDemandPluginLoader, EditorLanguageFeatureToken } from '../../plugins'
import type { EditorLanguageFeatureSelector } from '../../runtime/extensionInputs'
import { disposableOnce } from '../../runtime/disposables'

const LANGUAGE_SELECTOR_SCORE = 10
const WILDCARD_SELECTOR_SCORE = 5

type LanguageFeatureEntry = {
  readonly provider: unknown
  readonly selector: EditorLanguageFeatureSelector
  readonly sequence: number
}

type LanguageFeatureChannel = {
  readonly entries: LanguageFeatureEntry[]
  readonly ordered: Map<EditorSyntaxLanguageId | null, readonly unknown[]>
  loadPlugin?: EditorDemandPluginLoader
}

/**
 * The sources answering each language feature, and the order a consumer asks them in.
 *
 * How closely a provider's selector fits the document decides the order before anything the
 * provider asked for itself does: one that named this language outranks one that took every
 * document, so a general source cannot push a language's own source aside by claiming a priority.
 * Priority separates only providers that fit equally well, and registration order separates the
 * rest — leaving the sequence a consumer walks the same on every query.
 */
export class EditorLanguageFeatureRegistry {
  readonly #channels = new Map<string, LanguageFeatureChannel>()
  private readonly demandListeners = new Set<(id: string) => void>()
  private sequence = 0

  public demandFor(id: string): EditorDemandPluginLoader | undefined {
    return this.#channels.get(id)?.loadPlugin
  }

  public subscribeToDemand(listener: (id: string) => void): EditorDisposable {
    this.demandListeners.add(listener)
    for (const [id, channel] of this.#channels) {
      if (channel.loadPlugin) listener(id)
    }
    return disposableOnce(() => this.demandListeners.delete(listener))
  }

  public register<T>(
    token: EditorLanguageFeatureToken<T>,
    selector: EditorLanguageFeatureSelector,
    provider: T,
  ): EditorDisposable {
    const channel = this.#channelFor(token.id)
    channel.loadPlugin ??= token.loadPlugin
    const entry: LanguageFeatureEntry = { provider, selector, sequence: this.sequence++ }
    channel.entries.push(entry)
    channel.ordered.clear()
    if (channel.loadPlugin) this.notifyDemand(token.id)

    return disposableOnce(() => this.unregister(token.id, entry))
  }

  public ordered<T>(
    token: EditorLanguageFeatureToken<T>,
    languageId: EditorSyntaxLanguageId | null,
  ): readonly T[] {
    const channel = this.#channels.get(token.id)
    if (!channel) return []

    // Language features are queried per keystroke, so the answer for a language is held until a
    // registration moves and consumers can skip work on the array they already have.
    const cached = channel.ordered.get(languageId)
    if (cached) return cached as readonly T[]

    const providers = orderedLanguageFeatureProviders(channel.entries, languageId)
    channel.ordered.set(languageId, providers)

    return providers as readonly T[]
  }

  #channelFor(id: string): LanguageFeatureChannel {
    const existing = this.#channels.get(id)
    if (existing) return existing

    const channel: LanguageFeatureChannel = { entries: [], ordered: new Map() }
    this.#channels.set(id, channel)

    return channel
  }

  private unregister(id: string, entry: LanguageFeatureEntry): void {
    const channel = this.#channels.get(id)
    if (!channel) return

    const index = channel.entries.indexOf(entry)
    if (index === -1) return

    channel.entries.splice(index, 1)
    channel.ordered.clear()
    if (channel.entries.length === 0) this.#channels.delete(id)
    if (channel.loadPlugin) this.notifyDemand(id)
  }

  private notifyDemand(id: string): void {
    for (const listener of this.demandListeners) listener(id)
  }
}

function orderedLanguageFeatureProviders(
  entries: readonly LanguageFeatureEntry[],
  languageId: EditorSyntaxLanguageId | null,
): readonly unknown[] {
  const matched: { readonly entry: LanguageFeatureEntry; readonly score: number }[] = []
  for (const entry of entries) {
    const score = languageFeatureSelectorScore(entry.selector, languageId)
    if (score > 0) matched.push({ entry, score })
  }

  matched.sort(
    (a, b) =>
      b.score - a.score ||
      (b.entry.selector.priority ?? 0) - (a.entry.selector.priority ?? 0) ||
      a.entry.sequence - b.entry.sequence,
  )

  return matched.map((match) => match.entry.provider)
}

function languageFeatureSelectorScore(
  selector: EditorLanguageFeatureSelector,
  languageId: EditorSyntaxLanguageId | null,
): number {
  if (selector.language === '*') return WILDCARD_SELECTOR_SCORE

  return selector.language === languageId ? LANGUAGE_SELECTOR_SCORE : 0
}
