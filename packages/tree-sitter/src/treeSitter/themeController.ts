import {
  importVscodeTheme,
  type EditorDisposable,
  type EditorTheme,
  type PortableAbortSignal,
  type VscodeTheme,
  type VscodeThemeTokenSetting,
} from '@singapore-editor/core'
import { waitForDocumentWork } from '@singapore-editor/core/internals'

import { computeVscodeThemeRevision } from './themeRevision'
import type { TreeSitterRequestTheme } from './types'

export const ThemeFormat = { editor: 'editor', vscode: 'vscode' } as const

export type TreeSitterThemeSelection =
  | { readonly format: typeof ThemeFormat.editor }
  | { readonly format: typeof ThemeFormat.vscode; readonly theme: string }

export type TreeSitterThemeOptions = {
  readonly current: () => TreeSitterThemeSelection
  readonly resolveTheme: (theme: string) => Promise<VscodeTheme>
  readonly peekTheme?: (theme: string) => VscodeTheme | undefined
  readonly onThemeChanged?: (listener: () => void) => (() => void) | void
  readonly maxTokenizationLineLength?: () => number
}

export type ResolvedVscodeTheme = {
  readonly themeId: string
  readonly themeRevision: string
  readonly registration: VscodeTheme
}

export type TreeSitterColorSnapshot =
  | {
      readonly format: typeof ThemeFormat.editor
      readonly colorKey: string
      readonly themeId: null
      readonly maxLineLength: number
    }
  | {
      readonly format: typeof ThemeFormat.vscode
      readonly colorKey: string
      readonly themeId: string
      readonly maxLineLength: number
      readonly epoch: number
    }

export type TreeSitterSessionThemeController = {
  colorKey(): string
  themeId(): string | null
  captureSnapshot(): TreeSitterColorSnapshot
  peekResolvedTheme(
    snapshot: Extract<TreeSitterColorSnapshot, { format: typeof ThemeFormat.vscode }>,
  ): ResolvedVscodeTheme | null
  resolveTheme(
    snapshot: Extract<TreeSitterColorSnapshot, { format: typeof ThemeFormat.vscode }>,
    signal?: PortableAbortSignal,
  ): Promise<ResolvedVscodeTheme>
  loadTheme(signal?: PortableAbortSignal): Promise<EditorTheme | null>
  subscribe(listener: () => void): EditorDisposable
  dispose(): void
}

export function createTreeSitterThemeController(
  options: TreeSitterThemeOptions,
  defaultMaxLineLength: () => number = () => 20_000,
): TreeSitterSessionThemeController {
  const listeners = new Set<() => void>()
  const resolvedCache = new Map<string, ResolvedVscodeTheme>()
  const inflightCache = new Map<string, Promise<ResolvedVscodeTheme>>()
  let upstreamUnsubscribe: (() => void) | null = null
  let selectionEpoch = 0
  let disposed = false

  const clearCaches = (): void => {
    resolvedCache.clear()
    inflightCache.clear()
  }

  const handleUpstreamChange = (): void => {
    if (disposed) return
    selectionEpoch += 1
    clearCaches()
    for (const listener of Array.from(listeners)) {
      if (listeners.has(listener)) listener()
    }
  }

  const detachUpstream = (): void => {
    const unsubscribe = upstreamUnsubscribe
    upstreamUnsubscribe = null
    unsubscribe?.()
  }

  const canCacheResolved = (): boolean => !options.onThemeChanged || upstreamUnsubscribe !== null

  const maxLineLength = (): number => {
    const configured = options.maxTokenizationLineLength?.()
    if (configured !== undefined && Number.isInteger(configured) && configured >= 1) {
      return configured
    }
    return defaultMaxLineLength()
  }

  const captureSnapshot = (): TreeSitterColorSnapshot => {
    const selection = options.current()
    const lineLimit = maxLineLength()
    if (selection.format === ThemeFormat.editor) {
      return {
        format: ThemeFormat.editor,
        colorKey: JSON.stringify([ThemeFormat.editor, null, selectionEpoch, null]),
        themeId: null,
        maxLineLength: lineLimit,
      }
    }
    return {
      format: ThemeFormat.vscode,
      colorKey: JSON.stringify([ThemeFormat.vscode, selection.theme, selectionEpoch, lineLimit]),
      themeId: selection.theme,
      maxLineLength: lineLimit,
      epoch: selectionEpoch,
    }
  }

  const cacheKey = (epoch: number, themeId: string): string => `${epoch}\0${themeId}`

  const peekResolvedTheme = (
    snapshot: Extract<TreeSitterColorSnapshot, { format: typeof ThemeFormat.vscode }>,
  ): ResolvedVscodeTheme | null => {
    const key = cacheKey(snapshot.epoch, snapshot.themeId)
    const cached = resolvedCache.get(key)
    if (cached) return cached

    let entry: ResolvedVscodeTheme | null = null
    try {
      const peeked = options.peekTheme?.(snapshot.themeId)
      if (!peeked) return null
      entry = buildResolvedTheme(snapshot.themeId, peeked)
    } catch {
      return null
    }
    if (canCacheResolved() && snapshot.epoch === selectionEpoch) {
      resolvedCache.set(key, entry)
    }
    return entry
  }

  const resolveForSnapshot = (
    snapshot: Extract<TreeSitterColorSnapshot, { format: typeof ThemeFormat.vscode }>,
  ): Promise<ResolvedVscodeTheme> => {
    const peeked = peekResolvedTheme(snapshot)
    if (peeked) return Promise.resolve(peeked)

    const key = cacheKey(snapshot.epoch, snapshot.themeId)
    const inflight = inflightCache.get(key)
    if (inflight) return inflight

    const pending = Promise.resolve()
      .then(() => options.resolveTheme(snapshot.themeId))
      .then((raw) => {
        const entry = buildResolvedTheme(snapshot.themeId, raw)
        if (!disposed && canCacheResolved() && snapshot.epoch === selectionEpoch) {
          resolvedCache.set(key, entry)
        }
        return entry
      })
    if (canCacheResolved()) {
      inflightCache.set(key, pending)
      const cleanup = () => {
        if (inflightCache.get(key) === pending) inflightCache.delete(key)
      }
      void pending.then(cleanup, cleanup)
    }
    return pending
  }

  const resolveTheme = async (
    snapshot: Extract<TreeSitterColorSnapshot, { format: typeof ThemeFormat.vscode }>,
    signal?: PortableAbortSignal,
  ): Promise<ResolvedVscodeTheme> => {
    signal?.throwIfAborted()
    const resolved = await waitForDocumentWork(resolveForSnapshot(snapshot), signal)
    signal?.throwIfAborted()
    return resolved
  }

  const loadTheme = async (signal?: PortableAbortSignal): Promise<EditorTheme | null> => {
    signal?.throwIfAborted()
    const snapshot = captureSnapshot()
    if (snapshot.format === ThemeFormat.editor) return null
    const resolved = await resolveTheme(snapshot, signal)
    return importVscodeTheme(resolved.registration)
  }

  const subscribe = (listener: () => void): EditorDisposable => {
    if (disposed) return { dispose: () => undefined }
    listeners.add(listener)
    if (listeners.size === 1 && options.onThemeChanged && !upstreamUnsubscribe) {
      const unsubscribe = options.onThemeChanged(handleUpstreamChange)
      upstreamUnsubscribe = typeof unsubscribe === 'function' ? unsubscribe : null
    }
    let active = true
    return {
      dispose: () => {
        if (!active) return
        active = false
        listeners.delete(listener)
        if (listeners.size === 0) {
          detachUpstream()
          clearCaches()
        }
      },
    }
  }

  return {
    colorKey: () => captureSnapshot().colorKey,
    themeId: () => {
      const selection = options.current()
      return selection.format === ThemeFormat.vscode ? selection.theme : null
    },
    captureSnapshot,
    peekResolvedTheme,
    resolveTheme,
    loadTheme,
    subscribe,
    dispose: () => {
      if (disposed) return
      disposed = true
      listeners.clear()
      detachUpstream()
      clearCaches()
    },
  }
}

export function buildTreeSitterRequestTheme(
  resolved: ResolvedVscodeTheme,
  maxLineLength: number,
  packLanguageId: string | undefined,
): TreeSitterRequestTheme {
  return {
    themeRevision: resolved.themeRevision,
    themeName: resolved.themeId,
    themeRegistration: resolved.registration,
    packLanguageId,
    maxLineLength,
  }
}

function buildResolvedTheme(themeId: string, raw: VscodeTheme): ResolvedVscodeTheme {
  const registration = ownedVscodeTheme(raw)
  return {
    themeId,
    themeRevision: computeVscodeThemeRevision(registration),
    registration,
  }
}

/**
 * An owned copy of `theme` registered as `name`: its arrays copied and undefined colour entries
 * dropped, so later changes to the caller's object reach neither the worker nor its revision.
 */
export function ownedVscodeTheme(
  theme: VscodeTheme,
  name = theme.name,
): VscodeTheme & { readonly name: string } {
  if (!name) throw new Error('Highlight themes require a non-empty name')
  return {
    ...theme,
    name,
    colors: definedColors(theme.colors),
    settings: theme.settings?.map(copyThemeSetting),
    tokenColors: theme.tokenColors?.map(copyThemeSetting),
  }
}

function copyThemeSetting(setting: VscodeThemeTokenSetting): VscodeThemeTokenSetting {
  return {
    ...setting,
    scope: typeof setting.scope === 'string' ? setting.scope : setting.scope?.slice(),
    settings: setting.settings ? { ...setting.settings } : undefined,
  }
}

function definedColors(source: VscodeTheme['colors']): Record<string, string> {
  const colors: Record<string, string> = {}
  for (const [name, color] of Object.entries(source ?? {})) {
    if (color === undefined) continue
    colors[name] = color
  }
  return colors
}
