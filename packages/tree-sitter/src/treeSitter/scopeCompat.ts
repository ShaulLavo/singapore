import {
  BUILTIN_PACKS,
  FONT_STYLE_BOLD,
  FONT_STYLE_ITALIC,
  FONT_STYLE_STRIKETHROUGH,
  FONT_STYLE_UNDERLINE,
  ScopeCompat,
  ScopeCompatError,
  getBuiltinPack,
  resolveZedPlusScopes,
  type ScopeLimits,
  type ScopePack,
  type ScopeResult,
  type ScopeTheme,
  type StyledResult,
} from '@shaulavo/tree-sitter-scope-compat'
import scopeCompatWasmUrl from '@shaulavo/tree-sitter-scope-compat/scope-compat.wasm?url'
import cssPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/css/css.scm?raw'
import goPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/go/go.scm?raw'
import htmlPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/html/html.scm?raw'
import javascriptCommonPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/shared/javascript-common.scm?raw'
import javascriptPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/javascript/javascript.scm?raw'
import jsonPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/json/json.scm?raw'
import jsxPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/jsx/jsx.scm?raw'
import pythonPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/python/python.scm?raw'
import rustPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/rust/rust.scm?raw'
import shellscriptPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/shellscript/shellscript.scm?raw'
import tomlPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/toml/toml.scm?raw'
import typescriptCommonPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/shared/typescript-common.scm?raw'
import typescriptPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/typescript/typescript.scm?raw'
import tsxPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/tsx/tsx.scm?raw'
import yamlPackQuery from '@shaulavo/tree-sitter-scope-compat/packs/yaml/yaml.scm?raw'
import { heap, loadExtension, type Language, type Query, type Tree } from 'web-tree-sitter'
import {
  importVscodeTheme,
  type EditorTheme,
  type EditorTokenStyle,
  type PackedEditorTokens,
  type TextReadSnapshot,
  type VscodeTheme,
} from '@singapore-editor/core'

import type { ParsedDocument, ParsedLayer } from './parsedDocument'
import { readTreeSitterInputRange } from './source'
import type {
  TreeSitterCapture,
  TreeSitterColorReceipt,
  TreeSitterDegradedState,
  TreeSitterLanguageId,
  TreeSitterRequestTheme,
  TreeSitterSyntaxRange,
} from './types'
import {
  RangeSnapshotReleased,
  SyntaxRequestCancelled,
  assertNotCancelled,
  isCancelled,
  nowMs,
  yieldWorker,
  type CancellationContext,
} from './workerCancellation'
import {
  ensureHighlightQuery,
  ensureRuntime,
  loadedMarkdown,
  retainRuntime,
  type Runtime,
} from './workerLanguageRuntime'
import { collectInjectedMarkdownCaptures } from './workerMarkdown'
import { layerIntersectsSyntaxRange } from './workerSyntaxRanges'

const MAX_COMPILED_THEMES = 32
const SCOPE_COMPAT_DETAIL_EXTERNAL_SPAN_LIMIT = 25
const COLOR_SLICE_UNITS = 8_192
const COLOR_SLICE_BUDGET_MS = 2
const FALLBACK_MAX_PREDICATE_UNITS = 32_768
const FALLBACK_SLICE_READ_BUDGET = 65_536
const FALLBACK_SLICE_CAPTURE_CAP = 16_384
const FALLBACK_SLICE_PROGRESS_LIMIT = 2_048

const WINDOW_SCOPE_LIMITS: ScopeLimits = {
  matchLimit: 2048,
  maxIntervals: 16_384,
  maxSegments: 32_768,
}

const PACK_QUERY_SOURCES: Readonly<Record<string, string>> = {
  css: cssPackQuery,
  go: goPackQuery,
  html: htmlPackQuery,
  javascript: `${javascriptCommonPackQuery}\n${javascriptPackQuery}`,
  json: jsonPackQuery,
  jsx: `${javascriptCommonPackQuery}\n${jsxPackQuery}`,
  python: pythonPackQuery,
  rust: rustPackQuery,
  shellscript: shellscriptPackQuery,
  toml: tomlPackQuery,
  tsx: `${typescriptCommonPackQuery}\n${tsxPackQuery}`,
  typescript: `${typescriptCommonPackQuery}\n${typescriptPackQuery}`,
  yaml: yamlPackQuery,
}

const FALLBACK_SCOPE_INFO: Readonly<
  Record<string, { readonly rootScope: string; readonly scopeSuffix: string }>
> = {
  astro: { rootScope: 'source.astro', scopeSuffix: '.astro' },
  bibtex: { rootScope: 'text.bibtex', scopeSuffix: '.bibtex' },
  c: { rootScope: 'source.c', scopeSuffix: '.c' },
  clojure: { rootScope: 'source.clojure', scopeSuffix: '.clojure' },
  cpp: { rootScope: 'source.cpp', scopeSuffix: '.cpp' },
  csharp: { rootScope: 'source.cs', scopeSuffix: '.cs' },
  dart: { rootScope: 'source.dart', scopeSuffix: '.dart' },
  diff: { rootScope: 'source.diff', scopeSuffix: '.diff' },
  dockerfile: { rootScope: 'source.dockerfile', scopeSuffix: '.dockerfile' },
  elixir: { rootScope: 'source.elixir', scopeSuffix: '.elixir' },
  fsharp: { rootScope: 'source.fsharp', scopeSuffix: '.fsharp' },
  'fsharp-signature': { rootScope: 'source.fsharp', scopeSuffix: '.fsharp' },
  gleam: { rootScope: 'source.gleam', scopeSuffix: '.gleam' },
  graphql: { rootScope: 'source.graphql', scopeSuffix: '.graphql' },
  haskell: { rootScope: 'source.haskell', scopeSuffix: '.haskell' },
  ini: { rootScope: 'source.ini', scopeSuffix: '.ini' },
  java: { rootScope: 'source.java', scopeSuffix: '.java' },
  jsdoc: { rootScope: 'comment.block.documentation.js', scopeSuffix: '.jsdoc' },
  jsonc: { rootScope: 'source.json.comments', scopeSuffix: '.json' },
  julia: { rootScope: 'source.julia', scopeSuffix: '.julia' },
  kotlin: { rootScope: 'source.kotlin', scopeSuffix: '.kotlin' },
  latex: { rootScope: 'text.tex.latex', scopeSuffix: '.tex' },
  lua: { rootScope: 'source.lua', scopeSuffix: '.lua' },
  makefile: { rootScope: 'source.makefile', scopeSuffix: '.makefile' },
  markdown: { rootScope: 'text.html.markdown', scopeSuffix: '.markdown' },
  mdx: { rootScope: 'source.mdx', scopeSuffix: '.mdx' },
  nix: { rootScope: 'source.nix', scopeSuffix: '.nix' },
  'objective-c': { rootScope: 'source.objc', scopeSuffix: '.objc' },
  'objective-cpp': { rootScope: 'source.objcpp', scopeSuffix: '.objcpp' },
  ocaml: { rootScope: 'source.ocaml', scopeSuffix: '.ocaml' },
  'ocaml-interface': { rootScope: 'source.ocaml', scopeSuffix: '.ocaml' },
  php: { rootScope: 'source.php', scopeSuffix: '.php' },
  powershell: { rootScope: 'source.powershell', scopeSuffix: '.powershell' },
  prisma: { rootScope: 'source.prisma', scopeSuffix: '.prisma' },
  r: { rootScope: 'source.r', scopeSuffix: '.r' },
  regex: { rootScope: 'source.regexp', scopeSuffix: '.regexp' },
  ruby: { rootScope: 'source.ruby', scopeSuffix: '.ruby' },
  scala: { rootScope: 'source.scala', scopeSuffix: '.scala' },
  scss: { rootScope: 'source.css.scss', scopeSuffix: '.scss' },
  sql: { rootScope: 'source.sql', scopeSuffix: '.sql' },
  svelte: { rootScope: 'source.svelte', scopeSuffix: '.svelte' },
  swift: { rootScope: 'source.swift', scopeSuffix: '.swift' },
  terraform: { rootScope: 'source.hcl.terraform', scopeSuffix: '.terraform' },
  typst: { rootScope: 'source.typst', scopeSuffix: '.typst' },
  vue: { rootScope: 'text.html.vue', scopeSuffix: '.vue' },
  xml: { rootScope: 'text.xml', scopeSuffix: '.xml' },
  zig: { rootScope: 'source.zig', scopeSuffix: '.zig' },
}

export class FallbackSliceBudgetExceeded extends Error {
  public constructor(message: string) {
    super(message)
    this.name = 'FallbackSliceBudgetExceeded'
  }
}

type MaskedLine = {
  readonly start: number
  readonly end: number
}

type CompiledPackEntry = {
  readonly pack: ScopePack
  readonly language: Language
  refCount: number
  retired: boolean
}

export type CompiledThemeEntry = {
  readonly revision: string
  readonly scopeTheme: ScopeTheme
  readonly editorTheme: EditorTheme
  refCount: number
  retired: boolean
}

type TreeWithTextCallback = Tree & {
  textCallback?: (index: number, position?: unknown, endIndex?: number) => string | undefined
}

export type ColorizePacing = {
  readonly isCurrent: () => boolean
  resumedAt: number
}

export type ColorizeDocumentRangeOptions = {
  readonly document: ParsedDocument
  readonly range: TreeSitterSyntaxRange
  readonly themeRequest: TreeSitterRequestTheme
  readonly pinnedTheme: CompiledThemeEntry
  readonly compat: ScopeCompat
  readonly context: CancellationContext
  readonly includeCaptures: boolean
  readonly pacing?: ColorizePacing
  readonly assertSnapshotLive: () => void
  readonly degraded: TreeSitterDegradedState[]
  readonly reusedCapturesByLayer?: Map<string, TreeSitterCapture[]>
}

export type ColorizeDocumentRangeResult = {
  readonly tokensPacked: PackedEditorTokens
  readonly theme: EditorTheme
  readonly untokenizedLines: number
  readonly grammarId: string
  readonly colorReceipt: TreeSitterColorReceipt
}

let compatPromise: Promise<ScopeCompat> | null = null
let wasmModulePromise: Promise<WebAssembly.Module> | null = null
const compiledPacks = new Map<string, CompiledPackEntry>()
const compiledThemes = new Map<string, CompiledThemeEntry>()
const incompatiblePacks = new WeakMap<Language, Set<string>>()

const loadScopeCompatWasmModule = async (): Promise<WebAssembly.Module> => {
  if (wasmModulePromise) return wasmModulePromise
  const pending = compileScopeCompatWasm(scopeCompatWasmUrl).catch((error) => {
    wasmModulePromise = null
    throw error
  })
  wasmModulePromise = pending
  return pending
}

const compileScopeCompatWasm = async (url: string): Promise<WebAssembly.Module> => {
  const bytes = await readLocalWasmBytes(url)
  if (bytes) return WebAssembly.compile(bytes)

  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Failed to fetch scope-compat WASM (${response.status})`)
  }
  const buffer = await response.arrayBuffer()
  return WebAssembly.compile(buffer)
}

const readLocalWasmBytes = async (url: string): Promise<Uint8Array<ArrayBuffer> | null> => {
  const runtime = globalThis as {
    readonly process?: {
      readonly versions?: { readonly node?: string }
      readonly getBuiltinModule?: (id: string) => unknown
    }
  }
  if (!runtime.process?.versions?.node) return null
  if (/^https?:/i.test(url) || url.startsWith('blob:') || url.startsWith('data:')) return null

  const fsPromises = runtime.process.getBuiltinModule?.('node:fs/promises') as
    | { readonly readFile?: (path: string) => Promise<Uint8Array> }
    | undefined
  if (!fsPromises?.readFile) return null
  const filePath = url.startsWith('file:') ? decodeFileUrl(url, runtime.process) : url
  const raw = await fsPromises.readFile(filePath)
  const copy = new Uint8Array(raw.byteLength)
  copy.set(raw)
  return copy
}

const decodeFileUrl = (
  url: string,
  nodeProcess: { readonly getBuiltinModule?: (id: string) => unknown },
): string => {
  const nodeUrl = nodeProcess.getBuiltinModule?.('node:url') as
    | { readonly fileURLToPath?: (input: string) => string }
    | undefined
  if (nodeUrl?.fileURLToPath) return nodeUrl.fileURLToPath(url)
  return decodeURIComponent(new URL(url).pathname)
}

export const ensureScopeCompat = async (): Promise<ScopeCompat> => {
  if (compatPromise) return compatPromise
  const pending = loadScopeCompatWasmModule()
    .then((module) => ScopeCompat.load({ loadExtension, heap }, module))
    .catch((error) => {
      compatPromise = null
      throw error
    })
  compatPromise = pending
  return pending
}

export const resolveScopePackId = (
  languageId: TreeSitterLanguageId,
  packLanguageId?: string,
): string | null => {
  if (packLanguageId) {
    const requested = getBuiltinPack(packLanguageId)
    if (requested && Object.hasOwn(PACK_QUERY_SOURCES, requested.languageId)) {
      return requested.languageId
    }
  }
  const builtin = getBuiltinPack(languageId)
  if (!builtin || !Object.hasOwn(PACK_QUERY_SOURCES, builtin.languageId)) return null
  return builtin.languageId
}

const releaseCompiledPackIfUnused = (entry: CompiledPackEntry): void => {
  if (!entry.retired || entry.refCount > 0 || entry.pack.disposed) return
  entry.pack.dispose()
}

const getCompiledPack = (
  compat: ScopeCompat,
  packId: string,
  language: Language,
): CompiledPackEntry | null => {
  const incompatible = incompatiblePacks.get(language)
  if (incompatible?.has(packId)) return null
  const existing = compiledPacks.get(packId)
  if (existing && existing.language === language && !existing.pack.disposed) {
    return existing
  }
  if (existing) {
    compiledPacks.delete(packId)
    existing.retired = true
    releaseCompiledPackIfUnused(existing)
  }
  const metadata = BUILTIN_PACKS[packId]!
  const query = PACK_QUERY_SOURCES[packId]!
  try {
    const pack = compat.compilePack(language, {
      languageId: metadata.languageId,
      rootScope: metadata.rootScope,
      scopeSuffix: metadata.scopeSuffix,
      query,
      localInvalidation: metadata.localInvalidation,
    })
    const entry: CompiledPackEntry = { pack, language, refCount: 0, retired: false }
    compiledPacks.set(packId, entry)
    return entry
  } catch (error) {
    if (!(error instanceof ScopeCompatError) || error.reason !== 'invalid') throw error
    const rejected = incompatible ?? new Set<string>()
    rejected.add(packId)
    incompatiblePacks.set(language, rejected)
    return null
  }
}

/**
 * Synchronous ID-only lookup and pin. Returns null when the theme is absent or disposed so the
 * caller can emit `{ status: 'missing-theme' }` before any parse or snapshot mutation.
 */
export const pinCompiledThemeIfPresent = (themeRevision: string): CompiledThemeEntry | null => {
  const existing = compiledThemes.get(themeRevision)
  if (!existing || existing.scopeTheme.disposed) return null
  compiledThemes.delete(themeRevision)
  compiledThemes.set(themeRevision, existing)
  existing.refCount += 1
  return existing
}

export const acquireCompiledTheme = (
  compat: ScopeCompat,
  themeRevision: string,
  themeRegistration: VscodeTheme,
): CompiledThemeEntry => {
  const existing = pinCompiledThemeIfPresent(themeRevision)
  if (existing) return existing

  const scopeTheme = compat.compileTheme(themeRegistration)
  let editorTheme: EditorTheme
  try {
    editorTheme = importVscodeTheme(themeRegistration)
  } catch (error) {
    scopeTheme.dispose()
    throw error
  }
  const entry: CompiledThemeEntry = {
    revision: themeRevision,
    scopeTheme,
    editorTheme,
    refCount: 1,
    retired: false,
  }
  compiledThemes.set(themeRevision, entry)
  evictUnusedThemes()
  return entry
}

export const releaseCompiledTheme = (entry: CompiledThemeEntry): void => {
  entry.refCount = Math.max(0, entry.refCount - 1)
  if (entry.retired && entry.refCount === 0 && !entry.scopeTheme.disposed) {
    entry.scopeTheme.dispose()
  }
  evictUnusedThemes()
}

const evictUnusedThemes = (): void => {
  if (compiledThemes.size <= MAX_COMPILED_THEMES) return
  for (const [key, entry] of compiledThemes) {
    if (compiledThemes.size <= MAX_COMPILED_THEMES) break
    if (entry.refCount > 0) continue
    compiledThemes.delete(key)
    entry.retired = true
    if (!entry.scopeTheme.disposed) entry.scopeTheme.dispose()
  }
}

export const disposeScopePacksForLanguage = (languageId: TreeSitterLanguageId): void => {
  const packIds = languageId === 'javascript' ? ['javascript', 'jsx'] : [languageId]
  for (const packId of packIds) {
    const entry = compiledPacks.get(packId)
    if (!entry) continue
    compiledPacks.delete(packId)
    entry.retired = true
    releaseCompiledPackIfUnused(entry)
  }
}

export const disposeAllScopeCompat = (): void => {
  for (const entry of compiledPacks.values()) {
    entry.retired = true
    releaseCompiledPackIfUnused(entry)
  }
  compiledPacks.clear()
  for (const entry of compiledThemes.values()) {
    entry.retired = true
    if (entry.refCount === 0 && !entry.scopeTheme.disposed) entry.scopeTheme.dispose()
  }
  compiledThemes.clear()
  compatPromise = null
}

export const inspectScopeCompatRetention = () => ({
  packCount: compiledPacks.size,
  themeCount: compiledThemes.size,
})

/**
 * Enforces logical single-predicate and cumulative slice read budgets across Tree-sitter's
 * 4,096-unit `getText` chunking loop. Restores the original callback in `finally`.
 */
export function withBoundedPredicateReads<T>(tree: Tree, run: () => T): T {
  const handle = tree as TreeWithTextCallback
  const original = handle.textCallback
  if (typeof original !== 'function') return run()

  let lastEndIndex: number | undefined
  let expectedNextIndex = -1
  let cumulativeReadUnits = 0

  handle.textCallback = (index, position, endIndex) => {
    if (endIndex !== lastEndIndex || index !== expectedNextIndex) {
      if (endIndex !== undefined && endIndex - index > FALLBACK_MAX_PREDICATE_UNITS) {
        throw new FallbackSliceBudgetExceeded(
          `Tree-sitter predicate read span (${endIndex - index} units) exceeded ${FALLBACK_MAX_PREDICATE_UNITS} units`,
        )
      }
      lastEndIndex = endIndex
    }
    const chunk = original(index, position, endIndex)
    const chunkLen = chunk?.length ?? 0
    cumulativeReadUnits += chunkLen
    if (cumulativeReadUnits > FALLBACK_SLICE_READ_BUDGET) {
      throw new FallbackSliceBudgetExceeded(
        `Tree-sitter slice predicate reads (${cumulativeReadUnits} units) exceeded ${FALLBACK_SLICE_READ_BUDGET} units`,
      )
    }
    expectedNextIndex = index + chunkLen
    return chunk
  }

  try {
    return run()
  } finally {
    handle.textCallback = original
  }
}

const fallbackScopeInfo = (
  languageId: string,
): { readonly rootScope: string; readonly scopeSuffix: string } => {
  const builtin = getBuiltinPack(languageId)
  if (builtin && typeof builtin === 'object' && typeof builtin.rootScope === 'string') {
    return { rootScope: builtin.rootScope, scopeSuffix: builtin.scopeSuffix }
  }
  const known = Object.hasOwn(FALLBACK_SCOPE_INFO, languageId)
    ? FALLBACK_SCOPE_INFO[languageId]
    : undefined
  if (known) return known
  const safe = languageId.replace(/[^A-Za-z0-9_-]/g, '') || 'text'
  return { rootScope: `source.${safe}`, scopeSuffix: `.${safe}` }
}

const collectMaskedLinesInRange = (
  text: TextReadSnapshot,
  rangeStart: number,
  rangeEnd: number,
  documentSize: number,
  maxLineLength: number,
): { readonly maskedLines: MaskedLine[]; readonly untokenizedLines: number } => {
  const maskedLines: MaskedLine[] = []
  let untokenizedLines = 0
  if (rangeStart >= rangeEnd || documentSize === 0) {
    return { maskedLines, untokenizedLines }
  }
  const firstLine = text.lineAt(rangeStart)
  const lastLine = text.lineAt(Math.min(documentSize - 1, rangeEnd - 1))
  for (let line = firstLine; line <= lastLine; line += 1) {
    const rawRange = text.lineRange(line)
    const rawEnd = Math.min(documentSize, rawRange.end)
    const contentEnd =
      rawEnd > rawRange.start && text.readRange(rawEnd - 1, rawEnd) === '\r' ? rawEnd - 1 : rawEnd
    if (contentEnd - rawRange.start <= maxLineLength) continue
    untokenizedLines += 1
    const clippedStart = Math.max(rangeStart, rawRange.start)
    const clippedEnd = Math.min(rangeEnd, contentEnd)
    if (clippedEnd > clippedStart) maskedLines.push({ start: clippedStart, end: clippedEnd })
  }
  return { maskedLines, untokenizedLines }
}

const sliceMaskedLines = (
  maskedLines: readonly MaskedLine[],
  sliceStart: number,
  sliceEnd: number,
): MaskedLine[] => {
  const result: MaskedLine[] = []
  for (const line of maskedLines) {
    if (line.end <= sliceStart) continue
    if (line.start >= sliceEnd) break
    result.push({
      start: Math.max(sliceStart, line.start),
      end: Math.min(sliceEnd, line.end),
    })
  }
  return result
}

const isSliceFullyMasked = (
  sliceText: string,
  sliceStart: number,
  sliceMasked: readonly MaskedLine[],
): boolean => {
  if (sliceMasked.length === 0) return false
  let cursor = sliceStart
  const sliceEnd = sliceStart + sliceText.length
  let maskIndex = 0
  while (cursor < sliceEnd) {
    const code = sliceText.charCodeAt(cursor - sliceStart)
    if (code === 10 || code === 13) {
      cursor += 1
      continue
    }
    const masked = sliceMasked[maskIndex]
    if (!masked || cursor < masked.start) return false
    if (cursor >= masked.end) {
      maskIndex += 1
      continue
    }
    cursor = masked.end
    maskIndex += 1
  }
  return true
}

type StylePaletteAccumulator = {
  readonly styles: EditorTokenStyle[]
  readonly byKey: Map<string, number>
  readonly emitted: number[]
  readonly defaultStyleId: number
  readonly defaultBackgroundRgba: number
}

const createStylePaletteAccumulator = (scopeTheme: ScopeTheme): StylePaletteAccumulator => {
  const styles: EditorTokenStyle[] = []
  const byKey = new Map<string, number>()
  const defaultStyleId = internTokenStyle(
    styles,
    byKey,
    scopeTheme.defaultForegroundRgba,
    0,
    0,
    scopeTheme.defaultBackgroundRgba,
  )
  return {
    styles,
    byKey,
    emitted: [],
    defaultStyleId,
    defaultBackgroundRgba: scopeTheme.defaultBackgroundRgba,
  }
}

const internTokenStyle = (
  styles: EditorTokenStyle[],
  byKey: Map<string, number>,
  fg: number,
  bg: number,
  mask: number,
  defaultBackgroundRgba: number,
): number => {
  const effectiveBg = bg !== 0 && bg !== defaultBackgroundRgba ? bg : 0
  const key = `${fg}:${effectiveBg}:${mask}`
  const existing = byKey.get(key)
  if (existing !== undefined) return existing
  const style = buildEditorTokenStyle(fg, effectiveBg, mask)
  if (!style) return -1
  const id = styles.length
  styles.push(style)
  byKey.set(key, id)
  return id
}

const buildEditorTokenStyle = (
  fg: number,
  bg: number,
  fontMask: number,
): EditorTokenStyle | null => {
  const style: EditorTokenStyle = {}
  if (fg !== 0) style.color = formatRgbaHex(fg)
  if (bg !== 0) style.backgroundColor = formatRgbaHex(bg)
  if (fontMask & FONT_STYLE_ITALIC) style.fontStyle = 'italic'
  if (fontMask & FONT_STYLE_BOLD) style.fontWeight = 700
  const decorations: string[] = []
  if (fontMask & FONT_STYLE_UNDERLINE) decorations.push('underline')
  if (fontMask & FONT_STYLE_STRIKETHROUGH) decorations.push('line-through')
  if (decorations.length > 0) style.textDecoration = decorations.join(' ')
  return Object.keys(style).length > 0 ? style : null
}

const formatRgbaHex = (rgba: number): string => {
  const unsigned = rgba >>> 0
  const alpha = unsigned & 0xff
  if (alpha === 0xff) {
    return `#${(unsigned >>> 8).toString(16).padStart(6, '0').toUpperCase()}`
  }
  return `#${unsigned.toString(16).padStart(8, '0').toUpperCase()}`
}

const appendStyledSlice = (
  accumulator: StylePaletteAccumulator,
  styled: StyledResult,
  sliceText: string,
  sliceStart: number,
  maskedLines: readonly MaskedLine[],
): void => {
  const count = styled.foregroundRgba.length
  const styleIdByResolvedIndex = new Int32Array(count)
  for (let index = 0; index < count; index += 1) {
    styleIdByResolvedIndex[index] = internTokenStyle(
      accumulator.styles,
      accumulator.byKey,
      styled.foregroundRgba[index]!,
      styled.backgroundRgba[index]!,
      styled.fontMask[index]!,
      accumulator.defaultBackgroundRgba,
    )
  }

  let maskedIndex = 0
  const segments = styled.segments
  for (let index = 0; index < segments.length; index += 3) {
    const segFrom = segments[index]!
    const segTo = segments[index + 1]!
    const styleId = styleIdByResolvedIndex[segments[index + 2]!]!
    if (segFrom >= segTo) continue

    while (maskedIndex < maskedLines.length && maskedLines[maskedIndex]!.end <= segFrom) {
      emitMaskedLine(accumulator.emitted, maskedLines[maskedIndex]!, accumulator.defaultStyleId)
      maskedIndex += 1
    }

    maskedIndex = emitSegmentSplitByLineEndings(
      accumulator.emitted,
      sliceText,
      sliceStart,
      segFrom,
      segTo,
      styleId,
      maskedLines,
      maskedIndex,
      accumulator.defaultStyleId,
    )
  }

  while (maskedIndex < maskedLines.length) {
    emitMaskedLine(accumulator.emitted, maskedLines[maskedIndex]!, accumulator.defaultStyleId)
    maskedIndex += 1
  }
}

const emitPlainSlice = (
  accumulator: StylePaletteAccumulator,
  sliceText: string,
  sliceStart: number,
): void => {
  if (accumulator.defaultStyleId < 0 || sliceText.length === 0) return
  emitSegmentSplitByLineEndings(
    accumulator.emitted,
    sliceText,
    sliceStart,
    sliceStart,
    sliceStart + sliceText.length,
    accumulator.defaultStyleId,
    [],
    0,
    accumulator.defaultStyleId,
  )
}

const emitMaskedLine = (emitted: number[], line: MaskedLine, defaultStyleId: number): void => {
  if (defaultStyleId < 0 || line.start >= line.end) return
  const len = emitted.length
  if (len > 0 && emitted[len - 2]! >= line.end) return
  pushCoalescedToken(emitted, line.start, line.end, defaultStyleId)
}

const emitSegmentSplitByLineEndings = (
  emitted: number[],
  sliceText: string,
  sliceStart: number,
  from: number,
  to: number,
  styleId: number,
  maskedLines: readonly MaskedLine[],
  startMaskedIndex: number,
  defaultStyleId: number,
): number => {
  let cursor = from
  let maskedIndex = startMaskedIndex
  while (cursor < to) {
    const code = sliceText.charCodeAt(cursor - sliceStart)
    if (code === 10 || code === 13) {
      cursor += 1
      continue
    }
    while (maskedIndex < maskedLines.length && maskedLines[maskedIndex]!.end <= cursor) {
      emitMaskedLine(emitted, maskedLines[maskedIndex]!, defaultStyleId)
      maskedIndex += 1
    }
    const masked = maskedLines[maskedIndex]
    if (masked && cursor >= masked.start && cursor < masked.end) {
      emitMaskedLine(emitted, masked, defaultStyleId)
      const nextCursor = Math.min(to, masked.end)
      if (nextCursor >= masked.end) maskedIndex += 1
      cursor = nextCursor
      continue
    }
    const runStart = cursor
    const limit = masked && masked.start > runStart ? Math.min(to, masked.start) : to
    while (cursor < limit) {
      const ch = sliceText.charCodeAt(cursor - sliceStart)
      if (ch === 10 || ch === 13) break
      cursor += 1
    }
    if (cursor > runStart && styleId >= 0) pushCoalescedToken(emitted, runStart, cursor, styleId)
  }
  return maskedIndex
}

const pushCoalescedToken = (
  emitted: number[],
  start: number,
  end: number,
  styleId: number,
): void => {
  const len = emitted.length
  if (len > 0 && emitted[len - 2] === start && emitted[len - 1] === styleId) {
    emitted[len - 2] = end
    return
  }
  emitted.push(start, end, styleId)
}

const finalizePackedTokens = (accumulator: StylePaletteAccumulator): PackedEditorTokens => {
  const emitted = accumulator.emitted
  const count = emitted.length / 3
  const starts = new Uint32Array(count)
  const ends = new Uint32Array(count)
  const styleIds = new Uint32Array(count)
  let previousStart = -Infinity
  let previousEnd = -Infinity
  let maxEnd = 0
  let sortedByStart = true
  let nonOverlapping = true
  let monotonicEnd = true

  for (let tokenIndex = 0; tokenIndex < count; tokenIndex += 1) {
    const base = tokenIndex * 3
    const start = emitted[base]!
    const end = emitted[base + 1]!
    if (start < previousStart) sortedByStart = false
    if (start < previousEnd) nonOverlapping = false
    if (end < maxEnd) monotonicEnd = false
    starts[tokenIndex] = start
    ends[tokenIndex] = end
    styleIds[tokenIndex] = emitted[base + 2]!
    previousStart = start
    previousEnd = end
    if (end > maxEnd) maxEnd = end
  }

  return {
    starts,
    ends,
    styleIds,
    styles: accumulator.styles,
    monotonicEnd,
    nonOverlapping,
    sortedByStart,
  }
}

const pauseColorSlice = async (
  context: CancellationContext,
  pacing: ColorizePacing | undefined,
  assertSnapshotLive: () => void,
): Promise<void> => {
  if (!pacing || nowMs() - pacing.resumedAt < COLOR_SLICE_BUDGET_MS) return
  await yieldWorker()
  pacing.resumedAt = nowMs()
  assertNotCancelled(context)
  if (!pacing.isCurrent()) throw new RangeSnapshotReleased()
  assertSnapshotLive()
}

type RootPackResolution = {
  readonly rootLayer: ParsedLayer | null
  readonly rootRuntime: Runtime | null
  readonly rootPackEntry: CompiledPackEntry | null
  readonly docRootScope: string
  readonly grammarId: string
  readonly release: () => void
}

const resolveRootPack = async (
  document: ParsedDocument,
  themeRequest: TreeSitterRequestTheme,
  compat: ScopeCompat,
  context: CancellationContext,
  assertSnapshotLive: () => void,
): Promise<RootPackResolution> => {
  const rootLayer = document.layers.find((layer) => layer.kind === 'root') ?? null
  if (!rootLayer) {
    const info = fallbackScopeInfo(document.languageId)
    return {
      rootLayer: null,
      rootRuntime: null,
      rootPackEntry: null,
      docRootScope: info.rootScope,
      grammarId: document.languageId,
      release: () => undefined,
    }
  }
  const runtime = await ensureRuntime(rootLayer.languageId)
  assertNotCancelled(context)
  assertSnapshotLive()
  const releaseRuntime = retainRuntime(runtime)
  const packId = resolveScopePackId(rootLayer.languageId, themeRequest.packLanguageId)
  const packEntry = packId ? getCompiledPack(compat, packId, runtime.language) : null
  if (packEntry) packEntry.refCount += 1
  const release = () => {
    if (packEntry) {
      packEntry.refCount = Math.max(0, packEntry.refCount - 1)
      releaseCompiledPackIfUnused(packEntry)
    }
    releaseRuntime()
  }
  return {
    rootLayer,
    rootRuntime: runtime,
    rootPackEntry: packEntry,
    docRootScope: packEntry
      ? packEntry.pack.rootScope
      : fallbackScopeInfo(document.languageId).rootScope,
    grammarId: packEntry ? packEntry.pack.languageId : document.languageId,
    release,
  }
}

export const colorizeDocumentRange = async (
  options: ColorizeDocumentRangeOptions,
): Promise<ColorizeDocumentRangeResult> => {
  const { document, range, themeRequest, pinnedTheme, compat, context, assertSnapshotLive } =
    options
  const rangeStart = Math.max(0, Math.min(range.startIndex, document.size))
  const rangeEnd = Math.max(rangeStart, Math.min(range.endIndex, document.size))
  const accumulator = createStylePaletteAccumulator(pinnedTheme.scopeTheme)
  const { maskedLines, untokenizedLines } = collectMaskedLinesInRange(
    document.source.read.text,
    rangeStart,
    rangeEnd,
    document.size,
    themeRequest.maxLineLength,
  )

  const rootInfo = await resolveRootPack(
    document,
    themeRequest,
    compat,
    context,
    assertSnapshotLive,
  )
  try {
    if (rangeEnd > rangeStart) {
      await colorizeRangeSlices(options, rootInfo, accumulator, maskedLines, rangeStart, rangeEnd)
    }
    const tokensPacked = finalizePackedTokens(accumulator)
    return {
      tokensPacked,
      theme: pinnedTheme.editorTheme,
      untokenizedLines,
      grammarId: rootInfo.grammarId,
      colorReceipt: {
        themeRevision: themeRequest.themeRevision,
        status: tokensPacked.starts.length > 0 ? 'colored' : 'empty',
      },
    }
  } finally {
    rootInfo.release()
  }
}

const colorizeRangeSlices = async (
  options: ColorizeDocumentRangeOptions,
  rootInfo: RootPackResolution,
  accumulator: StylePaletteAccumulator,
  maskedLines: readonly MaskedLine[],
  rangeStart: number,
  rangeEnd: number,
): Promise<void> => {
  const { document, context, pacing, assertSnapshotLive } = options
  const readSlice = (start: number, end: number): string =>
    readTreeSitterInputRange(document.source, start, end)

  for (let sliceStart = rangeStart; sliceStart < rangeEnd; sliceStart += COLOR_SLICE_UNITS) {
    if (sliceStart > rangeStart) {
      await pauseColorSlice(context, pacing, assertSnapshotLive)
    }
    assertNotCancelled(context)
    assertSnapshotLive()
    const sliceEnd = Math.min(rangeEnd, sliceStart + COLOR_SLICE_UNITS)
    const slice = { startIndex: sliceStart, endIndex: sliceEnd }
    const sliceText = readSlice(sliceStart, sliceEnd)
    const sliceMasked = sliceMaskedLines(maskedLines, sliceStart, sliceEnd)
    if (isSliceFullyMasked(sliceText, sliceStart, sliceMasked)) {
      emitPlainSlice(accumulator, sliceText, sliceStart)
      continue
    }
    await colorizeSingleSlice(options, rootInfo, accumulator, {
      slice,
      isFirstSlice: sliceStart === rangeStart,
      sliceText,
      sliceMasked,
      readSlice,
    })
  }
}

type SliceContext = {
  readonly slice: TreeSitterSyntaxRange
  readonly isFirstSlice: boolean
  readonly sliceText: string
  readonly sliceMasked: readonly MaskedLine[]
  readonly readSlice: (start: number, end: number) => string
}

const colorizeSingleSlice = async (
  options: ColorizeDocumentRangeOptions,
  rootInfo: RootPackResolution,
  accumulator: StylePaletteAccumulator,
  sliceContext: SliceContext,
): Promise<void> => {
  const { document, pinnedTheme, compat, degraded } = options
  const { slice, isFirstSlice, sliceText, sliceMasked, readSlice } = sliceContext
  const activeLayers = intersectingLayers(document.layers, slice)
  const canUseFastPath =
    !document.markdown &&
    activeLayers.length === 1 &&
    activeLayers[0]!.layer === rootInfo.rootLayer &&
    rootInfo.rootPackEntry !== null &&
    rootInfo.rootRuntime !== null

  if (canUseFastPath) {
    const scopeResult = runFastPathPackSlice(
      compat,
      rootInfo.rootPackEntry!.pack,
      rootInfo.rootLayer!,
      rootInfo.rootRuntime!,
      document.size,
      slice,
      isFirstSlice,
      readSlice,
      options.context,
      degraded,
      options.includeCaptures ? options.reusedCapturesByLayer : undefined,
    )
    if (!scopeResult) {
      emitPlainSlice(accumulator, sliceText, slice.startIndex)
      return
    }
    const styled = pinnedTheme.scopeTheme.resolve(scopeResult)
    appendStyledSlice(accumulator, styled, sliceText, slice.startIndex, sliceMasked)
    return
  }

  const scopeResult = await composeMultiLayerSlice(
    options,
    rootInfo,
    activeLayers,
    slice,
    isFirstSlice,
    readSlice,
  )
  if (!scopeResult) {
    emitPlainSlice(accumulator, sliceText, slice.startIndex)
    return
  }
  const styled = pinnedTheme.scopeTheme.resolve(scopeResult)
  appendStyledSlice(accumulator, styled, sliceText, slice.startIndex, sliceMasked)
}

const runFastPathPackSlice = (
  compat: ScopeCompat,
  pack: ScopePack,
  layer: ParsedLayer,
  runtime: Runtime,
  documentSize: number,
  slice: TreeSitterSyntaxRange,
  isFirstSlice: boolean,
  readSlice: (start: number, end: number) => string,
  context: CancellationContext,
  degraded: TreeSitterDegradedState[],
  reusedCapturesByLayer: Map<string, TreeSitterCapture[]> | undefined,
): ScopeResult | null => {
  try {
    return compat.highlightTreeWindow(pack, layer.tree, documentSize, readSlice, {
      window: { start: slice.startIndex, end: slice.endIndex },
      limits: WINDOW_SCOPE_LIMITS,
    })
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled) throw error
    if (!(error instanceof ScopeCompatError) || error.reason !== 'budget') throw error
    degraded.push({
      kind: 'optional-phase-failed',
      phase: 'scope-compat slice',
      message: error.message,
    })
    if (error.detail !== SCOPE_COMPAT_DETAIL_EXTERNAL_SPAN_LIMIT) return null
    return runBudgetedSingleLayerFallback(
      layer,
      runtime,
      pack.rootScope,
      documentSize,
      slice,
      isFirstSlice,
      readSlice,
      context,
      degraded,
      reusedCapturesByLayer,
    )
  }
}

const runBudgetedSingleLayerFallback = (
  layer: ParsedLayer,
  runtime: Runtime,
  docRootScope: string,
  documentSize: number,
  slice: TreeSitterSyntaxRange,
  isFirstSlice: boolean,
  readSlice: (start: number, end: number) => string,
  context: CancellationContext,
  degraded: TreeSitterDegradedState[],
  reusedCapturesByLayer: Map<string, TreeSitterCapture[]> | undefined,
): ScopeResult | null => {
  const query = ensureHighlightQuery(runtime)
  if (!query) return null
  const scopes = [docRootScope]
  const scopeIds = new Map<string, number>([[docRootScope, 0]])
  const boundaries = new Set<number>([slice.startIndex, slice.endIndex])
  const spans: MultiLayerSpan[] = []
  const ok = appendFallbackLayerSpans({
    layer,
    query,
    slice,
    isFirstSlice,
    activeRanges: [slice],
    streamIndex: 0,
    context,
    degraded,
    reusedCapturesByLayer,
    scopes,
    scopeIds,
    boundaries,
    spans,
  })
  if (!ok) return null
  return buildComposedScopeResult(documentSize, slice, readSlice, spans, boundaries, scopes)
}

type IndexedLayer = {
  readonly layerIndex: number
  readonly layer: ParsedLayer
}

const intersectingLayers = (
  layers: readonly ParsedLayer[],
  slice: TreeSitterSyntaxRange,
): IndexedLayer[] => {
  const result: IndexedLayer[] = []
  for (let index = 0; index < layers.length; index += 1) {
    const layer = layers[index]!
    if (!layerIntersectsSyntaxRange(layer, slice)) continue
    result.push({ layerIndex: index, layer })
  }
  return result
}

type MultiLayerSpan = {
  readonly from: number
  readonly to: number
  readonly depth: number
  readonly streamIndex: number
  readonly subIndex: number
  readonly origFrom: number
  readonly origTo: number
  readonly pattern: number
  readonly ordinal: number
  readonly scopeIds: readonly number[]
}

const composeMultiLayerSlice = async (
  options: ColorizeDocumentRangeOptions,
  rootInfo: RootPackResolution,
  activeLayers: readonly IndexedLayer[],
  slice: TreeSitterSyntaxRange,
  isFirstSlice: boolean,
  readSlice: (start: number, end: number) => string,
): Promise<ScopeResult | null> => {
  const { document } = options
  const scopes = [rootInfo.docRootScope]
  const scopeIds = new Map<string, number>([[rootInfo.docRootScope, 0]])
  const boundaries = new Set<number>([slice.startIndex, slice.endIndex])
  const spans: MultiLayerSpan[] = []

  if (document.markdown) {
    const streamIndex = document.languageId === 'markdown' ? 0 : 1
    const mdCaptures = loadedMarkdown().markdownCaptures(document.markdown, slice)
    appendCaptureStreamSpans({
      captures: mdCaptures,
      activeRanges: [slice],
      depth: 0,
      streamIndex,
      subIndex: 0,
      scopeSuffix: '.markdown',
      scopes,
      scopeIds,
      boundaries,
      spans,
    })
  }

  for (const { layerIndex, layer } of activeLayers) {
    const activeRanges = intersectLayerRanges(layer, slice)
    if (activeRanges.length === 0) continue
    await appendComposedLayerSpans({
      options,
      rootInfo,
      layer,
      layerIndex,
      activeRanges,
      slice,
      isFirstSlice,
      readSlice,
      scopes,
      scopeIds,
      boundaries,
      spans,
    })
  }

  return buildComposedScopeResult(document.size, slice, readSlice, spans, boundaries, scopes)
}

const resolveLayerPackEntry = (
  compat: ScopeCompat,
  rootInfo: RootPackResolution,
  layer: ParsedLayer,
  runtime: Runtime,
  packLanguageId: string | undefined,
): CompiledPackEntry | null => {
  if (layer === rootInfo.rootLayer) return rootInfo.rootPackEntry
  const packId = resolveScopePackId(
    layer.languageId,
    layer.kind === 'root' ? packLanguageId : undefined,
  )
  return packId ? getCompiledPack(compat, packId, runtime.language) : null
}

const appendComposedLayerSpans = async (input: {
  readonly options: ColorizeDocumentRangeOptions
  readonly rootInfo: RootPackResolution
  readonly layer: ParsedLayer
  readonly layerIndex: number
  readonly activeRanges: readonly TreeSitterSyntaxRange[]
  readonly slice: TreeSitterSyntaxRange
  readonly isFirstSlice: boolean
  readonly readSlice: (start: number, end: number) => string
  readonly scopes: string[]
  readonly scopeIds: Map<string, number>
  readonly boundaries: Set<number>
  readonly spans: MultiLayerSpan[]
}): Promise<void> => {
  const { options, rootInfo, layer, layerIndex, activeRanges, slice, isFirstSlice, readSlice } =
    input
  const { document, compat, themeRequest, context, assertSnapshotLive, degraded } = options
  const runtime =
    layer === rootInfo.rootLayer && rootInfo.rootRuntime
      ? rootInfo.rootRuntime
      : await ensureRuntime(layer.languageId)
  assertNotCancelled(context)
  assertSnapshotLive()
  const releaseRuntime = runtime === rootInfo.rootRuntime ? () => undefined : retainRuntime(runtime)
  try {
    const packEntry = resolveLayerPackEntry(
      compat,
      rootInfo,
      layer,
      runtime,
      themeRequest.packLanguageId,
    )
    const reusedCapturesByLayer = options.includeCaptures
      ? options.reusedCapturesByLayer
      : undefined
    if (packEntry) {
      runMultiLayerPack({
        compat,
        packEntry,
        layer,
        runtime,
        documentSize: document.size,
        activeRanges,
        isFirstSlice,
        streamIndex: layerIndex,
        readSlice,
        context,
        degraded,
        reusedCapturesByLayer,
        scopes: input.scopes,
        scopeIds: input.scopeIds,
        boundaries: input.boundaries,
        spans: input.spans,
      })
    } else {
      const query = ensureHighlightQuery(runtime)
      if (query) {
        appendFallbackLayerSpans({
          layer,
          query,
          slice,
          isFirstSlice,
          activeRanges,
          streamIndex: layerIndex,
          context,
          degraded,
          reusedCapturesByLayer,
          scopes: input.scopes,
          scopeIds: input.scopeIds,
          boundaries: input.boundaries,
          spans: input.spans,
        })
      }
    }
    if (layer.kind !== 'root' && layer.languageId === 'mdx') {
      const injectedCaptures = await collectInjectedMarkdownCaptures(
        layer,
        slice,
        degraded,
        assertSnapshotLive,
      )
      appendCaptureStreamSpans({
        captures: injectedCaptures,
        activeRanges,
        depth: layer.depth,
        streamIndex: layerIndex,
        subIndex: 1,
        scopeSuffix: '.markdown',
        scopes: input.scopes,
        scopeIds: input.scopeIds,
        boundaries: input.boundaries,
        spans: input.spans,
      })
    }
  } finally {
    releaseRuntime()
  }
}

type MultiLayerPackInput = {
  readonly compat: ScopeCompat
  readonly packEntry: CompiledPackEntry
  readonly layer: ParsedLayer
  readonly runtime: Runtime
  readonly documentSize: number
  readonly activeRanges: readonly TreeSitterSyntaxRange[]
  readonly isFirstSlice: boolean
  readonly streamIndex: number
  readonly readSlice: (start: number, end: number) => string
  readonly context: CancellationContext
  readonly degraded: TreeSitterDegradedState[]
  readonly reusedCapturesByLayer: Map<string, TreeSitterCapture[]> | undefined
  readonly scopes: string[]
  readonly scopeIds: Map<string, number>
  readonly boundaries: Set<number>
  readonly spans: MultiLayerSpan[]
}

const runMultiLayerPack = (input: MultiLayerPackInput): void => {
  const { packEntry, activeRanges } = input
  packEntry.refCount += 1
  try {
    for (const sub of activeRanges) {
      runMultiLayerPackSubRange(input, sub)
    }
  } finally {
    packEntry.refCount = Math.max(0, packEntry.refCount - 1)
    releaseCompiledPackIfUnused(packEntry)
  }
}

const runMultiLayerPackSubRange = (
  input: MultiLayerPackInput,
  sub: TreeSitterSyntaxRange,
): void => {
  const { compat, packEntry, layer, documentSize, readSlice } = input
  try {
    const result = compat.highlightTreeWindow(packEntry.pack, layer.tree, documentSize, readSlice, {
      window: { start: sub.startIndex, end: sub.endIndex },
      limits: WINDOW_SCOPE_LIMITS,
    })
    appendPackResultSpans(
      result,
      sub,
      layer.depth,
      input.streamIndex,
      layer.depth === 0,
      input.scopes,
      input.scopeIds,
      input.boundaries,
      input.spans,
    )
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled) throw error
    if (!(error instanceof ScopeCompatError) || error.reason !== 'budget') throw error
    input.degraded.push({
      kind: 'optional-phase-failed',
      phase: 'scope-compat slice',
      message: error.message,
    })
    if (error.detail !== SCOPE_COMPAT_DETAIL_EXTERNAL_SPAN_LIMIT) return
    const query = ensureHighlightQuery(input.runtime)
    if (!query) return
    appendFallbackLayerSpans({
      layer,
      query,
      slice: sub,
      isFirstSlice: input.isFirstSlice,
      activeRanges: [sub],
      streamIndex: input.streamIndex,
      context: input.context,
      degraded: input.degraded,
      reusedCapturesByLayer: input.reusedCapturesByLayer,
      scopes: input.scopes,
      scopeIds: input.scopeIds,
      boundaries: input.boundaries,
      spans: input.spans,
    })
  }
}

const appendPackResultSpans = (
  result: ScopeResult,
  sub: TreeSitterSyntaxRange,
  depth: number,
  streamIndex: number,
  stripRootScope: boolean,
  scopes: string[],
  scopeIds: Map<string, number>,
  boundaries: Set<number>,
  spans: MultiLayerSpan[],
): void => {
  const { segments, paths, scopes: resultScopes } = result
  let order = 0
  for (let index = 0; index < segments.length; index += 3) {
    const from = Math.max(sub.startIndex, segments[index]!)
    const to = Math.min(sub.endIndex, segments[index + 1]!)
    if (from >= to) continue
    const rawPath = paths[segments[index + 2]!]
    if (!rawPath || rawPath.length === 0) continue
    const pathStart = stripRootScope ? 1 : 0
    if (rawPath.length <= pathStart) continue
    const mapped: number[] = []
    for (let p = pathStart; p < rawPath.length; p += 1) {
      mapped.push(internScope(resultScopes[rawPath[p]!]!, scopes, scopeIds))
    }
    spans.push({
      from,
      to,
      depth,
      streamIndex,
      subIndex: 0,
      origFrom: from,
      origTo: to,
      pattern: 0,
      ordinal: order++,
      scopeIds: mapped,
    })
    boundaries.add(from)
    boundaries.add(to)
  }
}

type FallbackLayerInput = {
  readonly layer: ParsedLayer
  readonly query: Query
  readonly slice: TreeSitterSyntaxRange
  readonly isFirstSlice: boolean
  readonly activeRanges: readonly TreeSitterSyntaxRange[]
  readonly streamIndex: number
  readonly context: CancellationContext
  readonly degraded: TreeSitterDegradedState[]
  readonly reusedCapturesByLayer: Map<string, TreeSitterCapture[]> | undefined
  readonly scopes: string[]
  readonly scopeIds: Map<string, number>
  readonly boundaries: Set<number>
  readonly spans: MultiLayerSpan[]
}

const appendFallbackLayerSpans = (input: FallbackLayerInput): boolean => {
  const { layer, query, slice, context, degraded } = input
  const rootNode = layer.tree.rootNode
  let progressChecks = 0
  let rawCaptures: ReturnType<Query['captureRanges']>
  try {
    rawCaptures = withBoundedPredicateReads(layer.tree, () =>
      query.captureRanges(rootNode, {
        startIndex: slice.startIndex,
        endIndex: slice.endIndex,
        matchLimit: 2048,
        progressCallback: () => {
          progressChecks += 1
          return progressChecks > FALLBACK_SLICE_PROGRESS_LIMIT || isCancelled(context)
        },
      }),
    )
    assertNotCancelled(context)
    if (
      progressChecks > FALLBACK_SLICE_PROGRESS_LIMIT ||
      query.didExceedMatchLimit() ||
      rawCaptures.length > FALLBACK_SLICE_CAPTURE_CAP
    ) {
      throw new FallbackSliceBudgetExceeded(
        `Fallback capture slice exceeded budget (captures=${rawCaptures.length}, progress=${progressChecks})`,
      )
    }
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled) throw error
    if (!(error instanceof FallbackSliceBudgetExceeded)) throw error
    degraded.push({
      kind: 'optional-phase-failed',
      phase: 'fallback highlight slice',
      message: error.message,
    })
    return false
  }

  if (input.reusedCapturesByLayer) {
    recordReusedCaptures(input.reusedCapturesByLayer, layer, rawCaptures, slice, input.isFirstSlice)
  }

  const suffix = fallbackScopeInfo(layer.languageId).scopeSuffix
  const nameToOrdinal = new Map<string, number>()
  const nameToScopeIds = new Map<string, readonly number[]>()
  for (let i = 0; i < query.captureNames.length; i += 1) {
    const name = query.captureNames[i]!
    if (!nameToOrdinal.has(name)) nameToOrdinal.set(name, i)
    const resolved = resolveZedPlusScopes(name, suffix)
    nameToScopeIds.set(
      name,
      resolved.map((scope) => internScope(scope, input.scopes, input.scopeIds)),
    )
  }
  for (const capture of rawCaptures) {
    if (capture.startIndex >= capture.endIndex) continue
    const ids = nameToScopeIds.get(capture.name)
    if (!ids || ids.length === 0) continue
    const ordinal = nameToOrdinal.get(capture.name) ?? 0
    for (const sub of input.activeRanges) {
      const from = Math.max(sub.startIndex, capture.startIndex)
      const to = Math.min(sub.endIndex, capture.endIndex)
      if (from >= to) continue
      input.spans.push({
        from,
        to,
        depth: layer.depth,
        streamIndex: input.streamIndex,
        subIndex: 0,
        origFrom: capture.startIndex,
        origTo: capture.endIndex,
        pattern: capture.patternIndex,
        ordinal,
        scopeIds: ids,
      })
      input.boundaries.add(from)
      input.boundaries.add(to)
    }
  }
  return true
}

const recordReusedCaptures = (
  target: Map<string, TreeSitterCapture[]>,
  layer: ParsedLayer,
  rawCaptures: ReturnType<Query['captureRanges']>,
  slice: TreeSitterSyntaxRange,
  isFirstSlice: boolean,
): void => {
  let bucket = target.get(layer.id)
  if (!bucket) {
    bucket = []
    target.set(layer.id, bucket)
  }
  for (const capture of rawCaptures) {
    if (capture.startIndex >= capture.endIndex) continue
    if (capture.startIndex >= slice.endIndex) continue
    if (
      isFirstSlice ? capture.endIndex <= slice.startIndex : capture.startIndex < slice.startIndex
    ) {
      continue
    }
    bucket.push({
      startIndex: capture.startIndex,
      endIndex: capture.endIndex,
      captureName: capture.name,
      languageId: layer.languageId,
      ...(layer.depth > 0 ? { injectionDepth: layer.depth } : {}),
    })
  }
}

type CaptureStreamInput = {
  readonly captures: readonly TreeSitterCapture[]
  readonly activeRanges: readonly TreeSitterSyntaxRange[]
  readonly depth: number
  readonly streamIndex: number
  readonly subIndex: number
  readonly scopeSuffix: string
  readonly scopes: string[]
  readonly scopeIds: Map<string, number>
  readonly boundaries: Set<number>
  readonly spans: MultiLayerSpan[]
}

const appendCaptureStreamSpans = (input: CaptureStreamInput): void => {
  let order = 0
  for (const capture of input.captures) {
    if (capture.startIndex >= capture.endIndex) continue
    const resolved = resolveZedPlusScopes(capture.captureName, input.scopeSuffix)
    if (resolved.length === 0) continue
    const ids = resolved.map((scope) => internScope(scope, input.scopes, input.scopeIds))
    for (const sub of input.activeRanges) {
      const from = Math.max(sub.startIndex, capture.startIndex)
      const to = Math.min(sub.endIndex, capture.endIndex)
      if (from >= to) continue
      input.spans.push({
        from,
        to,
        depth: input.depth,
        streamIndex: input.streamIndex,
        subIndex: input.subIndex,
        origFrom: capture.startIndex,
        origTo: capture.endIndex,
        pattern: 0,
        ordinal: order,
        scopeIds: ids,
      })
      input.boundaries.add(from)
      input.boundaries.add(to)
    }
    order += 1
  }
}

const intersectLayerRanges = (
  layer: ParsedLayer,
  slice: TreeSitterSyntaxRange,
): TreeSitterSyntaxRange[] => {
  if (layer.kind === 'root') return [slice]
  const active: TreeSitterSyntaxRange[] = []
  for (const range of layer.ranges) {
    const startIndex = Math.max(slice.startIndex, range.startIndex)
    const endIndex = Math.min(slice.endIndex, range.endIndex)
    if (endIndex > startIndex) active.push({ startIndex, endIndex })
  }
  return active
}

const buildComposedScopeResult = (
  sourceLength: number,
  slice: TreeSitterSyntaxRange,
  readSlice: (start: number, end: number) => string,
  spans: MultiLayerSpan[],
  boundaries: Set<number>,
  scopes: readonly string[],
): ScopeResult => {
  spans.sort(compareEntrySpan)
  const sepEnd = Math.min(sourceLength, slice.endIndex + 1)
  const sepText = readSlice(slice.startIndex, sepEnd)
  const separators = collectWindowLineSeparators(
    sepText,
    slice.startIndex,
    slice.endIndex,
    boundaries,
  )
  const points = Array.from(boundaries).sort((left, right) => left - right)
  return sweepMultiLayerSpans(
    sourceLength,
    { start: slice.startIndex, end: slice.endIndex },
    points,
    spans,
    separators,
    scopes,
  )
}

const compareEntrySpan = (left: MultiLayerSpan, right: MultiLayerSpan): number =>
  left.from - right.from || compareActiveSpan(left, right)

const compareActiveSpan = (left: MultiLayerSpan, right: MultiLayerSpan): number =>
  left.depth - right.depth ||
  left.streamIndex - right.streamIndex ||
  left.subIndex - right.subIndex ||
  left.origFrom - right.origFrom ||
  right.origTo - left.origTo ||
  left.pattern - right.pattern ||
  left.ordinal - right.ordinal

const internScope = (scope: string, scopes: string[], scopeIds: Map<string, number>): number => {
  const existing = scopeIds.get(scope)
  if (existing !== undefined) return existing
  const id = scopes.length
  scopes.push(scope)
  scopeIds.set(scope, id)
  return id
}

const collectWindowLineSeparators = (
  text: string,
  windowStart: number,
  windowEnd: number,
  boundaries: Set<number>,
): Map<number, number> => {
  const separators = new Map<number, number>()
  const limit = windowEnd - windowStart
  let cursor = 0
  while (cursor < limit) {
    const code = text.charCodeAt(cursor)
    if (code === 10) {
      const offset = windowStart + cursor
      separators.set(offset, offset + 1)
      boundaries.add(offset)
      boundaries.add(offset + 1)
      cursor += 1
      continue
    }
    if (code === 13 && cursor + 1 < text.length && text.charCodeAt(cursor + 1) === 10) {
      const offset = windowStart + cursor
      const end = Math.min(windowEnd, offset + 2)
      separators.set(offset, end)
      boundaries.add(offset)
      boundaries.add(end)
      cursor += 2
      continue
    }
    cursor += 1
  }
  return separators
}

const sweepMultiLayerSpans = (
  sourceLength: number,
  window: { readonly start: number; readonly end: number },
  points: readonly number[],
  spans: readonly MultiLayerSpan[],
  separators: ReadonlyMap<number, number>,
  scopes: readonly string[],
): ScopeResult => {
  const paths: (readonly number[])[] = [Object.freeze([]), Object.freeze([0])]
  const pathIndex = new Map<string, number>([
    ['', 0],
    ['0', 1],
  ])
  const active: MultiLayerSpan[] = []
  const rawSegments: number[] = []
  let spanIndex = 0
  let separatorEnd = -1

  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index]!
    const to = points[index + 1]!
    if (from >= to) continue
    pruneExpiredSpans(active, from)
    const added = advanceActiveSpans(active, spans, spanIndex, from)
    spanIndex = added.nextIndex
    if (added.changed && active.length > 1) active.sort(compareActiveSpan)
    const sep = separators.get(from)
    if (sep !== undefined) separatorEnd = sep
    const pathId = from < separatorEnd ? 0 : buildActivePath(active, paths, pathIndex)
    const len = rawSegments.length
    if (len > 0 && rawSegments[len - 2] === from && rawSegments[len - 1] === pathId) {
      rawSegments[len - 2] = to
      continue
    }
    rawSegments.push(from, to, pathId)
  }

  return Object.freeze({
    sourceLength,
    window: Object.freeze(window),
    segments: Uint32Array.from(rawSegments),
    paths: Object.freeze(paths),
    scopes: Object.freeze(scopes),
  })
}

const pruneExpiredSpans = (active: MultiLayerSpan[], from: number): void => {
  let write = 0
  for (let read = 0; read < active.length; read += 1) {
    const span = active[read]!
    if (span.to > from) active[write++] = span
  }
  active.length = write
}

const advanceActiveSpans = (
  active: MultiLayerSpan[],
  spans: readonly MultiLayerSpan[],
  index: number,
  from: number,
): { readonly nextIndex: number; readonly changed: boolean } => {
  let cursor = index
  let changed = false
  while (cursor < spans.length && spans[cursor]!.from <= from) {
    const span = spans[cursor]!
    if (span.to > from) {
      active.push(span)
      changed = true
    }
    cursor += 1
  }
  return { nextIndex: cursor, changed }
}

const buildActivePath = (
  active: readonly MultiLayerSpan[],
  paths: (readonly number[])[],
  pathIndex: Map<string, number>,
): number => {
  if (active.length === 0) return 1
  const stack = [0]
  for (const span of active) {
    for (const id of span.scopeIds) {
      if (stack[stack.length - 1] !== id) stack.push(id)
    }
  }
  const key = stack.join(',')
  const existing = pathIndex.get(key)
  if (existing !== undefined) return existing
  const id = paths.length
  paths.push(Object.freeze(stack))
  pathIndex.set(key, id)
  return id
}
