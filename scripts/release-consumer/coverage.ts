import { createEditorTextBuffer } from '@singapore-editor/core/document'
import { createEditorDocumentAnalysis } from '@singapore-editor/core/editor'
import {
  createHighlightingService,
  type HighlightingService,
  type HighlightResult,
  type HighlightTheme,
} from '@singapore-editor/highlighting'
import {
  describeSource,
  type GrammarCoverageManifest,
  type RequiredGrammar,
} from './coverage-manifest'

const probeColor = '#13a5c7'

export async function qualifyGrammarCoverage(manifest: GrammarCoverageManifest) {
  const service = createHighlightingService()
  try {
    const stale = manifest.allowedMissing.find(
      (entry) => service.grammarFor(entry.language, entry.filename) !== null,
    )
    if (stale) throw new Error(`Stale grammar loss allowlist entry: ${describeSource(stale)}`)
    for (const entry of manifest.required) {
      await qualifyParser(service, entry)
      await qualifyHighlighting(service, entry)
    }
    return {
      required: manifest.required.length,
      allowedMissing: manifest.allowedMissing.map((entry) => ({
        source: describeSource(entry),
        reason: entry.reason,
      })),
    }
  } finally {
    await service.dispose()
  }
}

async function qualifyParser(service: HighlightingService, entry: RequiredGrammar): Promise<void> {
  const label = describeSource(entry)
  const buffer = createEditorTextBuffer(entry.sample)
  const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'opaque-coverage-id' })
  const lease = analysis.borrowStructural({
    provider: service.syntaxProvider(),
    languageId: entry.language,
    filename: entry.filename,
    syntaxMode: 'full',
  })
  try {
    if (!lease) throw new Error(`Missing parser session: ${label}`)
    const result = await lease.refresh(buffer.getTextSnapshot())
    if (result.degraded) throw new Error(`Parser unavailable for ${label}: ${result.degraded.kind}`)
    const actual = result.projection.language.languageId
    if (actual !== entry.parser)
      throw new Error(`Expected parser ${entry.parser} for ${label}, received ${actual}`)
    if (result.errors.length) throw new Error(`Parser rejected the coverage sample: ${label}`)
    if (result.captures.length === 0) throw new Error(`Parser returned no captures: ${label}`)
  } finally {
    lease?.dispose()
    analysis.dispose()
  }
}

async function qualifyHighlighting(
  service: HighlightingService,
  entry: RequiredGrammar,
): Promise<void> {
  const label = describeSource(entry)
  const expected = entry.scopePack ?? entry.parser
  const result = await service.highlight(entry.sample, {
    language: entry.language,
    filename: entry.filename,
    theme: entry.scopeProbe ? probeTheme(entry.scopeProbe.selector) : undefined,
  })
  if (result.language !== expected)
    throw new Error(
      `Expected highlighting grammar ${expected} for ${label}, received ${result.language}`,
    )
  assertScopeProbe(entry, result.tokens)
  if (result.tokens.length === 0) throw new Error(`Highlighter returned no tokens: ${label}`)
}

function probeTheme(selector: string): HighlightTheme {
  return {
    format: 'vscode',
    definition: {
      name: 'grammar-coverage-probe',
      type: 'dark',
      tokenColors: [{ scope: selector, settings: { foreground: probeColor } }],
    },
  }
}

function assertScopeProbe(entry: RequiredGrammar, tokens: HighlightResult['tokens']): void {
  const probe = entry.scopeProbe
  if (!probe) return
  const start = entry.sample.indexOf(probe.text)
  const end = start + probe.text.length
  const matched = tokens.some(
    (token) =>
      token.start <= start && token.end >= end && token.style.color?.toLowerCase() === probeColor,
  )
  if (!matched) {
    throw new Error(
      `Expected ${entry.scopePack} to color ${JSON.stringify(probe.text)} with ${probe.selector} for ${describeSource(entry)}`,
    )
  }
}
