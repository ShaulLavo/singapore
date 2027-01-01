import {
  type BracketInfo,
  createStringTextSnapshot,
  EditorTokenStore,
  type TextReadSnapshot,
  type EditorDisposable,
  createError,
} from '@singapore-editor/core'
import { LineStartsView } from './virtualization/lineStartIndex'
import { EditorViewResources } from './viewResources'
import type {
  EditorCapabilityContributionContext,
  EditorEditContributionContext,
  EditorPluginContext,
  EditorLineStartsView,
  EditorInternalViewContributionContext,
  EditorViewSnapshot,
} from './plugins'

// The hand-written contexts every test double is built from. Each default object is typed as the
// whole context, so a member added to a context fails to compile here instead of in every test.

const noDisposal: EditorDisposable = { dispose: () => undefined }

function missing(member: string): never {
  throw createError({
    code: 'EDITOR_TEST_CONTEXT_MISSING',
    message: `This test context was created without ${member}`,
    fix: `Pass ${member} to the test context factory.`,
  })
}

export function createTestPluginContext(
  overrides: Partial<EditorPluginContext> = {},
): EditorPluginContext {
  const resources = new EditorViewResources<EditorPluginContext>(() => context)
  const defaults: EditorPluginContext = {
    acquireViewResource: (create) => resources.acquire(create),
    log: () => undefined,
    registerLogger: () => noDisposal,
    registerHighlighter: () => noDisposal,
    registerViewportHighlighter: () => ({ ...noDisposal, invalidate: () => undefined }),
    registerSyntaxProvider: () => ({ ...noDisposal, registrationId: Symbol() }),
    getEffectiveSyntaxRegistration: () => null,
    onDidChangeSyntaxProviders: () => noDisposal,
    registerViewContribution: () => noDisposal,
    registerCommandContribution: () => noDisposal,
    registerCapabilityContribution: () => noDisposal,
    registerEditContribution: () => noDisposal,
    registerDecorationContribution: () => noDisposal,
    registerGutterContribution: () => noDisposal,
    registerInjectedTextRowProvider: () => noDisposal,
    registerInlineReplacementProvider: () => ({ ...noDisposal, invalidate: () => undefined }),
    registerSelectionRangeProvider: () => noDisposal,
  }
  const context = { ...defaults, ...overrides }
  return context
}

export function createTestCapabilityContributionContext(
  overrides: Partial<EditorCapabilityContributionContext> = {},
): EditorCapabilityContributionContext {
  const defaults: EditorCapabilityContributionContext = {
    registerFeature: () => noDisposal,
    registerProvider: () => noDisposal,
  }
  return { ...defaults, ...overrides }
}

export function createTestEditContributionContext(
  overrides: Partial<EditorEditContributionContext> = {},
): EditorEditContributionContext {
  const defaults: EditorEditContributionContext = {
    ...createTestCapabilityContributionContext(),
    hasDocument: () => true,
    log: () => undefined,
    materializeFullText: () => missing('materializeFullText'),
    getTextSnapshot: () => null,
    getCurrentDocumentSnapshot: () => null,
    getDocumentSyncPoint: () => missing('getDocumentSyncPoint'),
    changesSinceDocumentSyncPoint: () => null,
    changesBetweenDocumentSyncPoints: () => null,
    getSelections: () => [],
    focusEditor: () => undefined,
    applyEdits: () => false,
    startSnippetSession: () => undefined,
  }
  return { ...defaults, ...overrides }
}

export function createTestViewContributionContext(
  overrides: Partial<EditorInternalViewContributionContext> = {},
): EditorInternalViewContributionContext {
  const ownerDocument = overrides.scrollElement?.ownerDocument ?? document
  const scrollElement = overrides.scrollElement ?? ownerDocument.createElement('div')
  const container = overrides.container ?? ownerDocument.createElement('div')
  if (!overrides.container && !overrides.scrollElement) container.appendChild(scrollElement)

  const defaults: EditorInternalViewContributionContext = {
    ...createTestCapabilityContributionContext(),
    unstableEditor: null,
    insertText: () => false,
    requireReadOnly: () => noDisposal,
    suspendWordWrap: () => noDisposal,
    getSelections: () => [],
    applyEdits: () => false,
    registerCommand: () => noDisposal,
    refreshInputs: () => undefined,
    registerTextGate: () => noDisposal,
    setCursorStyle: () => undefined,
    container,
    scrollElement,
    contentElement: scrollElement,
    viewportOverlayElement: scrollElement,
    highlightPrefix: 'editor-test',
    hasDocument: () => true,
    getSnapshot: () => missing('getSnapshot'),
    getBaseInlineRowText: () => null,
    getDocumentContributions: () => null,
    requestViewUpdate: () => undefined,
    authorEdits: () => noDisposal,
    onDidTransaction: () => noDisposal,
    reconcile: () => undefined,
    onDidType: () => noDisposal,
    registerPressParticipant: () => noDisposal,
    registerKeymapNode: () => noDisposal,
    registerKeymapContextKey: () => noDisposal,
    registerNonCaretRows: () => noDisposal,
    get: () => null,
    getProviders: () => [],
    log: () => undefined,
    getRowTopForOffset: () => 0,
    revealLine: () => undefined,
    focusEditor: () => undefined,
    announce: () => undefined,
    setSelection: () => undefined,
    setSelections: () => undefined,
    setScrollPosition: () => undefined,
    reserveOverlayWidth: () => undefined,
    getReservedOverlayWidth: () => 0,
    onDidChangeReservedOverlayWidth: () => noDisposal,
    getRowPresentation: () => null,
    rowAtPoint: overrides.textOffsetFromPoint
      ? (clientX, clientY) => {
          const offset = overrides.textOffsetFromPoint!(clientX, clientY)
          if (offset === null) return null
          return { bufferRow: 0, displayRow: 0, source: 'document', region: 'text', offset }
        }
      : () => null,
    markerAtPoint: () => null,
    textOffsetFromPoint: () => null,
    getRangeClientRect: () => null,
    // Nothing edits a test double's document, so tracked spans stay where they were given.
    trackRanges: (ranges) => ({ resolve: () => ranges, dispose: () => undefined }),
    trackPoint: (anchor) => ({ resolve: () => ({ kind: 'live', offset: anchor.offset }) }),
    setRangeHighlight: () => undefined,
    clearRangeHighlight: () => undefined,
    requestSyntaxCaptures: () => noDisposal,
    getSyntaxCaptures: () => null,
    getInlineReplacementRanges: () => [],
  }
  return { ...defaults, ...overrides }
}

/** The line queries a hand-built view snapshot carries, read off `source`. */
export function createTestLineStartsView(source: TextReadSnapshot): EditorLineStartsView {
  return new LineStartsView(source)
}

/** The two source fields every hand-built view snapshot needs, from one string. */
export function createTestViewSnapshotSource(
  text: string,
): Pick<EditorViewSnapshot, 'textSnapshot' | 'lineStartsView'> {
  const textSnapshot = createStringTextSnapshot(text)
  return { textSnapshot, lineStartsView: createTestLineStartsView(textSnapshot) }
}

const TEST_DOCUMENT_SYNC_SEGMENT = Object.freeze(
  {},
) as EditorViewSnapshot['documentSyncPoint']['segment']

/**
 * A complete hand-built view snapshot of `text`: highlights painted, syntax ready, 20px rows of 8px
 * characters, one visible row per line and a 120x80 viewport. `overrides` replace any field, and
 * the document sync point follows `overrides.textVersion` unless it is given too.
 */
export function createTestViewSnapshot(
  text: string,
  overrides: Partial<EditorViewSnapshot> = {},
): EditorViewSnapshot {
  const lineStarts = createTestLineStarts(text)
  const textVersion = overrides.textVersion ?? 1
  return {
    baseInlineMapVersion: 0,
    documentId: 'test-document',
    languageId: 'typescript',
    ...createTestViewSnapshotSource(text),
    textVersion,
    initialHighlightStatus: 'painted',
    syntaxStatus: 'ready',
    paintLayers: [],
    documentSyncPoint: { revision: textVersion, segment: TEST_DOCUMENT_SYNC_SEGMENT, textVersion },
    changesSinceDocumentSyncPoint: () => null,
    lineStarts,
    tokens: EditorTokenStore.empty(),
    brackets: [],
    selections: [],
    metrics: { rowHeight: 20, characterWidth: 8 },
    lineCount: lineStarts.length,
    contentWidth: 160,
    totalHeight: 120,
    gutterWidth: 0,
    gutterLayout: { leadingInset: 0, fixedWidth: 0, lanes: [] },
    tabSize: 2,
    foldMarkers: [],
    visibleRows: createTestVisibleRows(text),
    viewport: {
      scrollRow: 0,
      scrollTop: 0,
      scrollLeft: 0,
      scrollHeight: 120,
      scrollWidth: 160,
      clientHeight: 80,
      clientWidth: 120,
      borderBoxHeight: 80,
      borderBoxWidth: 120,
      visibleRange: { start: 0, end: 6 },
    },
    toVisibleSnapshot: () => null,
    ...overrides,
  }
}

/** One 20px plain text row per line of `text`, stacked from the top. */
export function createTestVisibleRows(text: string): EditorViewSnapshot['visibleRows'] {
  const starts = createTestLineStarts(text)
  return starts.map((start, index) => {
    const nextStart = starts[index + 1] ?? text.length + 1
    const end = Math.max(start, Math.min(text.length, nextStart - 1))
    return {
      index,
      bufferRow: index,
      source: 'document',
      startOffset: start,
      endOffset: end,
      text: text.slice(start, end),
      kind: 'text',
      primaryText: true,
      firstWrapSegment: true,
      top: index * 20,
      height: 20,
      leftSpacerWidth: 0,
      contentCursorLine: false,
      gutterNumberCursorLine: false,
      gutterCursorLineBackgroundLaneIds: [],
      mountedPaintSupport: 'replayable',
      chunks: [],
      foldMarker: null,
    }
  })
}

/** The offset each line of `text` starts at. */
export function createTestLineStarts(text: string): number[] {
  const starts = [0]
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') starts.push(index + 1)
  }
  return starts
}

/**
 * The bracket list the syntax worker would ship for `text`, following its rules: sorted by index,
 * depth counted with the opener included, and a closer keeping the depth it saw before popping.
 * The depth is the worker's, so a consumer that recomputes depth from the offsets is not handed a
 * trustworthy answer. Only bracket characters are recorded, so text the worker would treat as a
 * string or comment must not contain brackets.
 */
export function createTestBrackets(text: string): BracketInfo[] {
  const pairs: Record<string, string | undefined> = { '(': ')', '[': ']', '{': '}' }
  const closers = new Set(Object.values(pairs))
  const stack: string[] = []
  const brackets: BracketInfo[] = []

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === undefined) continue

    if (pairs[char] !== undefined) {
      stack.push(char)
      brackets.push({ char, depth: stack.length, index })
      continue
    }
    if (!closers.has(char)) continue

    const depth = stack.length > 0 ? stack.length : 1
    const top = stack[stack.length - 1]
    if (top !== undefined && pairs[top] === char) stack.pop()
    brackets.push({ char, depth, index })
  }

  return brackets
}
