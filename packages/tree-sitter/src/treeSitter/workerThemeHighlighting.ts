import type * as ScopeCompatSupportModule from './scopeCompat'
import type {
  TreeSitterLanguageId,
  TreeSitterDegradedState,
  TreeSitterHighlightOpenRequest,
  TreeSitterHighlightResult,
  TreeSitterHighlightEditRequest,
  TreeSitterHighlightRecolorRequest,
  TreeSitterHighlightThemeRequest,
} from './types'
import {
  isLanguageRegistered,
  ensureRuntime,
  ensureQuery,
  registeredRuntime,
  loadMarkdown,
  ensureParserRuntime,
  loadScopeCompat,
} from './workerLanguageRuntime'
import { type ParsedDocument, type ParsedLayer, nextSnapshotUse } from './parsedDocument'
import { disposeLayer } from './workerMarkdown'
import {
  type TreeSitterPieceTableInput,
  readTreeSitterInputRange,
  createStringTreeSitterInput,
} from './source'
import type { MarkdownDocument } from 'tree-sitter-md'
import { type CancellationContext, nowMs, PARSE_BUDGET_MS } from './workerCancellation'
import { parseMarkdownFences, parseParsedDocument } from './workerLayerParsing'
import { flattenDocument } from './workerDocumentAnalysis'
import { parseRootLayer } from './workerTreeParsing'
import { disposeCachedSnapshot } from './workerSnapshots'

const ensureScopeThemeRuntime = async (
  languageId: TreeSitterLanguageId,
): Promise<ScopeCompatSupportModule.ScopeThemeRuntime | null> => {
  if (!isLanguageRegistered(languageId)) return null
  const runtime = await ensureRuntime(languageId)
  const highlightQuery = ensureQuery(runtime, 'highlight')
  const injectionQuery = ensureQuery(runtime, 'injection')
  return {
    language: runtime.language,
    parser: runtime.parser,
    highlightQuery,
    hasInjections: injectionQuery !== null || languageId === 'mdx',
  }
}

const disposePreparedLayers = (prepared: ParsedDocument): void => {
  for (const layer of prepared.layers) disposeLayer(layer)
  prepared.source.dispose()
}

const toScopeLayerInputs = async (
  layers: readonly ParsedLayer[],
): Promise<readonly ScopeCompatSupportModule.ScopeLayerInput[]> => {
  const inputs: ScopeCompatSupportModule.ScopeLayerInput[] = []
  for (const layer of layers) {
    const runtimePromise = registeredRuntime(layer.languageId)
    if (!runtimePromise) continue
    const runtime = await runtimePromise
    inputs.push({
      languageId: layer.languageId,
      depth: layer.depth,
      language: runtime.language,
      parser: runtime.parser,
      ranges: layer.ranges,
    })
  }
  return inputs
}

const createScratchMdxMarkdown = async (
  source: TreeSitterPieceTableInput,
  root: ParsedLayer,
): Promise<MarkdownDocument> => {
  const support = await loadMarkdown()
  const document = new support.MarkdownDocument()
  document.setText(
    support.markdownMdxSource(
      readTreeSitterInputRange(source, 0, source.length),
      root.tree.rootNode,
    ),
  )
  return document
}

const collectMarkdownScopeMultiLayer = async <T>(
  languageId: TreeSitterLanguageId,
  source: TreeSitterPieceTableInput,
  text: string,
  context: CancellationContext,
  consume: (data: ScopeCompatSupportModule.ScopeMultiLayerData) => T,
): Promise<T> => {
  await ensureParserRuntime()
  const support = await loadMarkdown()
  const document = new support.MarkdownDocument({ frontmatter: true })
  try {
    document.setText(text)
    const parsed: ParsedDocument = {
      readOnly: true,
      markdown: document,
      snapshotVersion: 0,
      languageId,
      source: source.retain(),
      layers: [],
      degraded: [],
      missingLanguages: [],
      size: text.length,
      lastUsed: nextSnapshotUse(),
    }
    let prepared: ParsedDocument = parsed
    try {
      prepared = await parseMarkdownFences(parsed, context, null, [])
      const flattened = await flattenDocument(prepared, context, false, true)
      const layers = await toScopeLayerInputs(prepared.layers)
      return consume({
        layers,
        captures: flattened.captures,
        missingLanguages: prepared.missingLanguages,
      })
    } finally {
      disposePreparedLayers(prepared)
    }
  } finally {
    document.dispose()
  }
}

const collectScopeMultiLayer = async <T>(
  languageId: TreeSitterLanguageId,
  source: TreeSitterPieceTableInput,
  text: string,
  consume: (data: ScopeCompatSupportModule.ScopeMultiLayerData) => T,
): Promise<T> => {
  const context: CancellationContext = {
    startedAt: nowMs(),
    budgetMs: PARSE_BUDGET_MS,
    flag: null,
  }
  if (languageId === 'markdown') {
    return collectMarkdownScopeMultiLayer(languageId, source, text, context, consume)
  }
  if (!isLanguageRegistered(languageId)) {
    return consume({ layers: [], captures: [], missingLanguages: [] })
  }
  const runtime = await ensureRuntime(languageId)
  const rootLayer = parseRootLayer(runtime, source, null, context)
  let mdxMarkdown: MarkdownDocument | undefined
  let parsedDoc: ParsedDocument | null = null
  try {
    const degraded: TreeSitterDegradedState[] = []
    mdxMarkdown =
      languageId === 'mdx' ? await createScratchMdxMarkdown(source, rootLayer) : undefined
    parsedDoc = await parseParsedDocument({
      readOnly: true,
      documentId: '',
      snapshotVersion: 0,
      languageId,
      source,
      rootLayer,
      markdown: mdxMarkdown,
      context,
      oldDocument: null,
      inputEdits: [],
      injectionRanges: null,
      degraded,
    })
    const flattened = await flattenDocument(parsedDoc, context, false, true)
    const layers = await toScopeLayerInputs(parsedDoc.layers)
    return consume({
      layers,
      captures: flattened.captures,
      missingLanguages: parsedDoc.missingLanguages,
    })
  } finally {
    if (parsedDoc) disposeCachedSnapshot(parsedDoc)
    else rootLayer.tree.delete()
    mdxMarkdown?.dispose()
  }
}

const formatSourcePointKey = (point: {
  readonly segment: string
  readonly revision: number
  readonly textVersion: number
}): string => `${point.segment}:${point.revision}:${point.textVersion}`

const collectSanitizedMultiLayer = async <T>(
  languageId: TreeSitterLanguageId,
  source: TreeSitterPieceTableInput,
  originalText: string,
  sanitizedText: string,
  consume: (data: ScopeCompatSupportModule.ScopeMultiLayerData) => T,
): Promise<T> => {
  if (sanitizedText === originalText) {
    return collectScopeMultiLayer(languageId, source, sanitizedText, consume)
  }
  const maskedSource = createStringTreeSitterInput(sanitizedText, source)
  try {
    return await collectScopeMultiLayer(languageId, maskedSource, sanitizedText, consume)
  } finally {
    maskedSource.dispose()
  }
}

export const highlightThemeOpen = async (
  request: TreeSitterHighlightOpenRequest,
  source: TreeSitterPieceTableInput,
): Promise<TreeSitterHighlightResult> => {
  const support = await loadScopeCompat()
  const text = readTreeSitterInputRange(source, 0, source.length)
  return support.openScopeDocument({
    runtimeSessionId: request.runtimeSessionId,
    languageId: request.languageId,
    packLanguageId: request.packLanguageId,
    sourcePointKey: formatSourcePointKey(request.source.point),
    text,
    themeRevision: request.themeRevision,
    themeRegistration: request.themeRegistration,
    maxLineLength: request.maxLineLength,
    ensureRuntime: ensureScopeThemeRuntime,
    collectMultiLayer: (langId, sanitizedText, consume) =>
      collectSanitizedMultiLayer(langId, source, text, sanitizedText, consume),
  })
}

export const highlightThemeEdit = async (
  request: TreeSitterHighlightEditRequest,
  source: TreeSitterPieceTableInput,
): Promise<TreeSitterHighlightResult> => {
  const support = await loadScopeCompat()
  const text = readTreeSitterInputRange(source, 0, source.length)
  return support.editScopeDocument({
    runtimeSessionId: request.runtimeSessionId,
    languageId: request.languageId,
    packLanguageId: request.packLanguageId,
    sourcePointKey: formatSourcePointKey(request.source.point),
    previousPointKey: formatSourcePointKey(request.previousPoint),
    text,
    themeRevision: request.themeRevision,
    themeRegistration: request.themeRegistration,
    maxLineLength: request.maxLineLength,
    edits: request.edits,
    inputEdits: request.inputEdits,
    ensureRuntime: ensureScopeThemeRuntime,
    collectMultiLayer: (langId, sanitizedText, consume) =>
      collectSanitizedMultiLayer(langId, source, text, sanitizedText, consume),
  })
}

export const highlightThemeRecolor = async (
  request: TreeSitterHighlightRecolorRequest,
): Promise<TreeSitterHighlightResult | undefined> => {
  const support = await loadScopeCompat()
  const result = await support.recolorScopeDocument({
    runtimeSessionId: request.runtimeSessionId,
    themeRevision: request.themeRevision,
    themeRegistration: request.themeRegistration,
    maxLineLength: request.maxLineLength,
  })
  return result ?? undefined
}

export const highlightThemeLoad = async (
  request: TreeSitterHighlightThemeRequest,
): Promise<TreeSitterHighlightResult> => {
  const support = await loadScopeCompat()
  const theme = await support.loadScopeTheme(request.themeRevision, request.themeRegistration)
  return { theme }
}
