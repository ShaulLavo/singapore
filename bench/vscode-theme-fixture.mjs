// Shared GitHub-style VS Code theme fixtures and CSS highlight color verification
// used by both bench/compare and bench/100k-lines.

export const GITHUB_STYLE_DARK_THEME = {
  name: 'bench-github-style-dark',
  type: 'dark',
  colors: {
    'editor.background': '#0d1117',
    'editor.foreground': '#e6edf3',
    'editor.lineHighlightBackground': '#161b22',
    'editor.selectionBackground': '#264f78',
    'editorLineNumber.foreground': '#6e7681',
    'editorCursor.foreground': '#58a6ff',
  },
  tokenColors: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#8b949e' } },
    { scope: ['keyword', 'storage', 'storage.type'], settings: { foreground: '#ff7b72' } },
    { scope: ['entity.name.type', 'support.type'], settings: { foreground: '#ffa657' } },
    { scope: ['entity.name.function', 'support.function'], settings: { foreground: '#d2a8ff' } },
    { scope: ['string', 'punctuation.definition.string'], settings: { foreground: '#a5d6ff' } },
    { scope: ['constant.numeric', 'constant.language'], settings: { foreground: '#79c0ff' } },
    {
      scope: ['variable', 'variable.other', 'variable.parameter'],
      settings: { foreground: '#e6edf3' },
    },
    { scope: ['keyword.operator', 'punctuation'], settings: { foreground: '#c9d1d9' } },
    { scope: ['entity.name.tag'], settings: { foreground: '#7ee787' } },
    { scope: ['entity.other.attribute-name'], settings: { foreground: '#79c0ff' } },
    { scope: ['markup.heading', 'entity.name.section'], settings: { foreground: '#79c0ff' } },
  ],
}

export const GITHUB_STYLE_LIGHT_THEME = {
  name: 'bench-github-style-light',
  type: 'light',
  colors: {
    'editor.background': '#ffffff',
    'editor.foreground': '#1f2328',
    'editor.lineHighlightBackground': '#f6f8fa',
    'editor.selectionBackground': '#b6e3ff',
    'editorLineNumber.foreground': '#8c959f',
    'editorCursor.foreground': '#0969da',
  },
  tokenColors: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#57606a' } },
    { scope: ['keyword', 'storage', 'storage.type'], settings: { foreground: '#cf222e' } },
    { scope: ['entity.name.type', 'support.type'], settings: { foreground: '#953800' } },
    { scope: ['entity.name.function', 'support.function'], settings: { foreground: '#8250df' } },
    { scope: ['string', 'punctuation.definition.string'], settings: { foreground: '#0a3069' } },
    { scope: ['constant.numeric', 'constant.language'], settings: { foreground: '#0550ae' } },
    {
      scope: ['variable', 'variable.other', 'variable.parameter'],
      settings: { foreground: '#1f2328' },
    },
    { scope: ['keyword.operator', 'punctuation'], settings: { foreground: '#24292f' } },
  ],
}

export const DARK_IMPORTED_TOKEN_HEXES = [
  '#ff7b72',
  '#d2a8ff',
  '#ffa657',
  '#a5d6ff',
  '#79c0ff',
  '#7ee787',
]

export const LIGHT_IMPORTED_TOKEN_HEXES = ['#cf222e', '#8250df', '#953800', '#0a3069', '#0550ae']

export function normalizeColorToHex(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed
  if (/^#[0-9a-f]{8}$/.test(trimmed) && trimmed.endsWith('ff')) return trimmed.slice(0, 7)
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*1(?:\.0+)?)?\s*\)$/.exec(trimmed)
  if (!rgb) return null
  const toHex = (part) => Number(part).toString(16).padStart(2, '0')
  return `#${toHex(rgb[1])}${toHex(rgb[2])}${toHex(rgb[3])}`
}

function collectHighlightColorsFromSheet(sheet, target) {
  let rules
  try {
    rules = sheet.cssRules
  } catch {
    return
  }
  if (!rules) return
  for (const rule of rules) {
    const selector = typeof rule.selectorText === 'string' ? rule.selectorText : ''
    const match = /::highlight\((editor-shared-token-[^)]+)\)/.exec(selector)
    if (!match) continue
    const color = normalizeColorToHex(rule.style?.color)
    if (color) target.set(match[1], color)
  }
}

export function collectSharedHighlightColors(doc = document) {
  const colors = new Map()
  const sheets = Array.from(doc.styleSheets ?? []).concat(Array.from(doc.adoptedStyleSheets ?? []))
  for (const sheet of sheets) collectHighlightColorsFromSheet(sheet, colors)
  return colors
}

export function hasVisibleHighlightColor(
  host,
  expectedHexes,
  doc = document,
  registry = globalThis.CSS?.highlights,
) {
  if (!registry) return false
  const expected = new Set(expectedHexes.map((hex) => hex.toLowerCase()))
  const colors = collectSharedHighlightColors(doc)
  for (const [name, ranges] of registry) {
    const color = colors.get(name)
    if (!color || !expected.has(color)) continue
    for (const range of ranges) {
      if (host.contains(range.startContainer)) return true
    }
  }
  return false
}
