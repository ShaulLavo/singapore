import { createHash } from 'node:crypto'
import { fixture } from './fixture.mjs'

export const editors = ['singapore', 'monaco', 'codemirror']
export const lexicalMode = { preview: 'preview', standalone: 'lexer' }
export const lexicalEditors = Object.values(lexicalMode)
const allEditors = editors.concat(lexicalEditors)
export const kilobytes = { '10KB': 10000 / 2 ** 20, '200KB': 200000 / 2 ** 20 }
export const sizes = [1, 10, 50, 100, 200]

export function buildTargets(modular = false) {
  const variants = modular ? ['base', 'setup'] : ['core', 'typescript']
  const selected = modular ? ['singapore', 'codemirror'] : editors
  const targets = selected.flatMap((editor) => variants.map((variant) => ({ editor, variant })))
  if (modular) return targets
  return targets.concat(lexicalEditors.map((editor) => ({ editor, variant: 'typescript' })))
}

export function comparisonMode(values) {
  const flags = ['core', 'base', 'setup'].filter((flag) => values[flag])
  if (flags.length > 1) throw new RangeError('Select only one editor variant')
  const variant = flags[0] ?? 'typescript'
  const modular = variant === 'base' || variant === 'setup'
  const available = buildTargets(modular)
    .filter((target) => target.variant === variant)
    .map((target) => target.editor)
  const defaults = available.filter((name) => !lexicalEditors.includes(name))
  const selected = comparisonEditors({ editors: values.editors?.split(',') ?? defaults })
  if (values['full-document'] && selected.some((name) => lexicalEditors.includes(name)))
    throw new RangeError('Lexical setups measure the normal viewport only')
  if (selected.some((editor) => !available.includes(editor)))
    throw new RangeError(`The ${variant} variant supports ${available.join(', ')}`)
  return { variant, modular, selected }
}

export function fixtureIdentity(mib, corpus = 'repeated') {
  const text = fixture(mib, corpus)
  return {
    mib,
    corpus,
    bytes: Buffer.byteLength(text),
    utf16Length: text.length,
    lines: text.split('\n').length,
    sha256: createHash('sha256').update(text).digest('hex'),
  }
}

export function percentile(values, fraction) {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? null
}

export function summarize(values) {
  return {
    n: values.length,
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    max: values.length ? Math.max(...values) : null,
  }
}

export function order(repetition, selected = editors) {
  // A shared control in a four-way round goes last, then first, in every pair.
  if (selected.length === 4) return repetition % 2 ? selected.toReversed() : selected
  return selected.map((_, index) => selected[(index + repetition) % selected.length])
}

export function comparisonEditors(config) {
  const selected = config.editors ?? editors
  if (
    !Array.isArray(selected) ||
    !selected.length ||
    new Set(selected).size !== selected.length ||
    selected.some((editor) => !allEditors.includes(editor))
  )
    throw new RangeError(`Select distinct editors from ${allEditors.join(', ')}`)
  return selected
}

export function scrollTraceName(editor, mib) {
  return `${editor}-${mib}-scroll.trace.json.gz`
}

export function scrollCosts(events, frameStarts, thread) {
  const names = new Set([
    'FunctionCall',
    'RunMicrotasks',
    'EventDispatch',
    'Layout',
    'UpdateLayoutTree',
    'Paint',
    'PrePaint',
  ])
  const costs = frameStarts.slice(0, -1).map((start, index) => {
    const end = frameStarts[index + 1]
    const spans = events
      .filter(
        (event) =>
          event.ph === 'X' &&
          names.has(event.name) &&
          (!thread || (event.pid === thread.pid && event.tid === thread.tid)) &&
          event.ts < end &&
          event.ts + event.dur > start,
      )
      .map((event) => [Math.max(start, event.ts), Math.min(end, event.ts + event.dur)])
      .sort((a, b) => a[0] - b[0])
    let cost = 0
    let lastEnd = start
    for (const [from, to] of spans) {
      cost += Math.max(0, to - Math.max(from, lastEnd))
      lastEnd = Math.max(lastEnd, to)
    }
    return cost / 1000
  })
  return { names: [...names], ms: summarize(costs), samplesMs: costs }
}

export function verifyGeometry(open) {
  const geometry = open.geometry
  const font = geometry?.visibleStyle
  if (
    geometry?.width !== 1280 ||
    geometry?.height !== 720 ||
    geometry?.scrollViewport?.height < 690 ||
    geometry?.scrollViewport?.height > 720 ||
    !Number.isFinite(geometry?.scrollViewport?.height) ||
    geometry?.scrollViewport?.width < 1200 ||
    geometry?.scrollViewport?.width > 1280 ||
    !Number.isFinite(geometry?.scrollViewport?.width) ||
    !Number.isInteger(geometry?.renderedRows) ||
    geometry.renderedRows < 1 ||
    geometry.renderedRows > 300 ||
    font?.fontSize !== '14px' ||
    font?.lineHeight !== '20px' ||
    !/monospace/i.test(font?.fontFamily ?? '')
  )
    throw new RangeError(`Editor geometry differs from the protocol: ${JSON.stringify(geometry)}`)
}
