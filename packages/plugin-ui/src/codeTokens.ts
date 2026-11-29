import type { EditorSnippetTokensFeature } from '@singapore-editor/core/extensions'
import type { EditorToken } from '@singapore-editor/core/syntax'

const MAX_CACHED_SNIPPETS = 64

// Long enough for a worker round trip behind the document's own work, short enough that a hover
// held for it never reads as late.
const TOKEN_HOLD_MS = 250

export type TooltipCodeBlock = {
  readonly text: string
  readonly languageId: string
}

/**
 * The editor's own tokens for a hover's fenced code. Settled answers are kept because a hover
 * re-renders whole as each participant reports, and a block that repainted from plain on every
 * render would flash. Tokens can carry a theme's literal colours, so a theme change clears them.
 */
export type TooltipCodeTokenizer = {
  cached(text: string, languageId: string): readonly EditorToken[] | null
  tokenize(text: string, languageId: string): Promise<readonly EditorToken[]>
  /**
   * Null when every block can paint in colour now, or was already waited for once. Otherwise
   * settles when they can or the hold runs out, so a hover opens coloured instead of turning.
   */
  prepare(blocks: readonly TooltipCodeBlock[]): Promise<void> | null
  clear(): void
}

type TokenCache = {
  readonly entries: Map<string, readonly EditorToken[] | null>
  readonly inFlight: Map<string, Promise<readonly EditorToken[]>>
  readonly holds: Set<() => void>
}

export function createTooltipCodeTokenizer(
  feature: Pick<EditorSnippetTokensFeature, 'tokenize'>,
): TooltipCodeTokenizer {
  const cache: TokenCache = { entries: new Map(), inFlight: new Map(), holds: new Set() }
  let revision = 0
  const keyFor = (text: string, languageId: string): string => `${languageId}\n${text}`

  const tokenize = (text: string, languageId: string): Promise<readonly EditorToken[]> => {
    const requestedRevision = revision
    const key = keyFor(text, languageId)
    const known = cache.entries.get(key)
    if (known) return Promise.resolve(known)

    const running = cache.inFlight.get(key)
    if (running) return running

    // A failed parse settles as plain, so a broken grammar is not asked again on every render.
    const request = feature
      .tokenize(text, languageId)
      .catch((): readonly EditorToken[] => [])
      .then((tokens) => {
        if (requestedRevision !== revision) return []
        cache.inFlight.delete(key)
        remember(cache, key, tokens)
        return tokens
      })
    cache.inFlight.set(key, request)
    return request
  }

  return {
    cached: (text, languageId) => cache.entries.get(keyFor(text, languageId)) ?? null,
    tokenize,
    prepare: (blocks) => {
      const waiting: Promise<unknown>[] = []
      for (const block of blocks) {
        const key = keyFor(block.text, block.languageId)
        if (cache.entries.has(key)) continue

        remember(cache, key, null)
        waiting.push(tokenize(block.text, block.languageId))
      }
      if (waiting.length === 0) return null

      return holdForTokens(cache, waiting)
    },
    clear: () => {
      revision += 1
      cache.entries.clear()
      cache.inFlight.clear()
      for (const finish of cache.holds) finish()
    },
  }
}

function remember(cache: TokenCache, key: string, tokens: readonly EditorToken[] | null): void {
  cache.entries.delete(key)
  cache.entries.set(key, tokens)
  const oldest = cache.entries.keys().next().value
  if (cache.entries.size > MAX_CACHED_SNIPPETS && oldest !== undefined) cache.entries.delete(oldest)
}

function holdForTokens(cache: TokenCache, waiting: readonly Promise<unknown>[]): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      if (!cache.holds.delete(finish)) return
      clearTimeout(timer)
      resolve()
    }
    // @justification Bounds the hover reveal wait. Completion and invalidation clear the timer.
    const timer = setTimeout(finish, TOKEN_HOLD_MS)
    cache.holds.add(finish)
    void Promise.all(waiting).then(finish)
  })
}

export function paintCodeTokens(
  document: Document,
  code: HTMLElement,
  text: string,
  tokens: readonly EditorToken[],
): void {
  if (tokens.length === 0) return

  const nodes: Node[] = []
  let cursor = 0
  for (const token of tokens) {
    const start = Math.max(token.start, cursor)
    const end = Math.min(token.end, text.length)
    if (end <= start) continue

    if (start > cursor) nodes.push(document.createTextNode(text.slice(cursor, start)))
    nodes.push(tokenElement(document, text.slice(start, end), token))
    cursor = end
  }
  if (cursor < text.length) nodes.push(document.createTextNode(text.slice(cursor)))
  code.replaceChildren(...nodes)
}

function tokenElement(document: Document, text: string, token: EditorToken): HTMLElement {
  const element = document.createElement('span')
  element.textContent = text
  const { color, fontStyle, fontWeight, textDecoration } = token.style
  if (color) element.style.color = color
  if (fontStyle) element.style.fontStyle = fontStyle
  if (fontWeight !== undefined) element.style.fontWeight = String(fontWeight)
  if (textDecoration) element.style.textDecoration = textDecoration
  return element
}
