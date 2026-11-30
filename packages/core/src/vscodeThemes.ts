import type { EditorSyntaxTheme, EditorSyntaxThemeColor, EditorTheme } from './theme'

export type VscodeThemeTokenSetting = {
  readonly name?: string
  readonly scope?: string | readonly string[]
  readonly settings?: {
    readonly foreground?: string
    readonly background?: string
    readonly fontStyle?: string
  }
}

export type VscodeTheme = {
  readonly name?: string
  readonly displayName?: string
  readonly bg?: string
  readonly fg?: string
  readonly colors?: Readonly<Record<string, string | undefined>>
  readonly tokenColors?: readonly VscodeThemeTokenSetting[]
  readonly settings?: readonly VscodeThemeTokenSetting[]
  readonly type?: 'dark' | 'light'
}

export const EDITOR_SYNTAX_TEXTMATE_SCOPES: readonly {
  readonly key: EditorSyntaxThemeColor
  readonly scopes: readonly string[]
}[] = [
  {
    key: 'attribute',
    scopes: ['entity.other.attribute-name', 'meta.attribute', 'support.type.property-name'],
  },
  {
    key: 'bracket',
    scopes: ['punctuation.section', 'punctuation.definition', 'meta.brace'],
  },
  {
    key: 'comment',
    scopes: ['comment'],
  },
  {
    key: 'constant',
    scopes: [
      'constant.language',
      'constant.character',
      'constant.other',
      'variable.other.constant',
    ],
  },
  {
    key: 'function',
    scopes: ['entity.name.function', 'support.function', 'meta.function-call'],
  },
  {
    key: 'keyword',
    scopes: ['keyword', 'storage.modifier', 'storage.type', 'storage'],
  },
  {
    key: 'keywordDeclaration',
    scopes: ['keyword.declaration', 'storage.type', 'storage', 'keyword.operator.new'],
  },
  {
    key: 'keywordImport',
    scopes: [
      'keyword.control.import',
      'keyword.control.from',
      'keyword.operator.expression.import',
    ],
  },
  {
    key: 'namespace',
    scopes: ['entity.name.namespace', 'entity.name.module', 'support.module'],
  },
  {
    key: 'number',
    scopes: ['constant.numeric'],
  },
  {
    // The scope VS Code maps the `parameter` semantic type onto. Without a rule of its own a
    // parameter falls through to the theme's variable colour, which is what it looks like anyway.
    key: 'parameter',
    scopes: ['variable.parameter', 'meta.parameter', 'meta.function.parameters'],
  },
  {
    key: 'property',
    scopes: [
      'meta.property-name',
      'variable.other.property',
      'variable.argument.css',
      'meta.object-literal.key',
      'support.type.property-name',
    ],
  },
  {
    key: 'string',
    scopes: ['string', 'string.quoted'],
  },
  {
    key: 'type',
    scopes: [
      'support.type',
      'support.class',
      'entity.name.tag',
      'entity.name.type',
      'entity.name.class',
    ],
  },
  {
    key: 'typeDefinition',
    scopes: ['entity.name.type.class', 'entity.name.class', 'entity.name.type'],
  },
  {
    key: 'typeParameter',
    scopes: ['entity.name.type.type-parameter', 'meta.type.parameters'],
  },
  {
    key: 'variable',
    scopes: ['variable.other', 'variable.parameter', 'identifier'],
  },
  {
    key: 'variableBuiltin',
    scopes: ['variable.language', 'support.variable', 'support.constant'],
  },
]

/**
 * Maps VS Code surface colours and representative TextMate scopes to an editor palette.
 * Use the original theme rules with a syntax highlighter for language-specific token styles.
 */
export function importVscodeTheme(theme: VscodeTheme): EditorTheme {
  const backgroundColor = theme.bg ?? theme.colors?.['editor.background']
  const foregroundColor = theme.fg ?? theme.colors?.['editor.foreground']
  const syntax = editorSyntaxThemeFromVscodeTheme(theme)

  return {
    ...(theme.type ? { type: theme.type } : {}),
    backgroundColor,
    foregroundColor,
    gutterBackgroundColor: theme.colors?.['editorGutter.background'] ?? backgroundColor,
    gutterForegroundColor: theme.colors?.['editorLineNumber.foreground'],
    caretColor: theme.colors?.['editorCursor.foreground'] ?? foregroundColor,
    minimapBackgroundColor: backgroundColor,
    ...(syntax ? { syntax } : {}),
  }
}

function editorSyntaxThemeFromVscodeTheme(theme: VscodeTheme): EditorSyntaxTheme | undefined {
  const syntax: EditorSyntaxTheme = {}
  for (const mapping of EDITOR_SYNTAX_TEXTMATE_SCOPES) {
    const color = themeColorForScopes(theme, mapping.scopes)
    if (color !== undefined) syntax[mapping.key] = color
  }
  const bracketColor = theme.fg ?? theme.colors?.['editor.foreground']
  if (syntax.bracket === undefined && bracketColor !== undefined) syntax.bracket = bracketColor
  if (Object.keys(syntax).length === 0) return undefined
  return syntax
}

type ScopeColorMatch = {
  readonly color: string
  readonly order: number
  readonly score: number
}

function themeColorForScopes(
  theme: VscodeTheme,
  targetScopes: readonly string[],
): string | undefined {
  const settings = theme.tokenColors ?? theme.settings ?? []
  let bestMatch: ScopeColorMatch | null = null
  for (let index = 0; index < settings.length; index += 1) {
    const match = settingColorMatch(settings[index], targetScopes, index)
    if (!match) continue
    if (!isBetterScopeColorMatch(match, bestMatch)) continue
    bestMatch = match
  }
  return bestMatch?.color
}

function settingColorMatch(
  setting: VscodeThemeTokenSetting | undefined,
  targetScopes: readonly string[],
  order: number,
): ScopeColorMatch | null {
  const color = setting?.settings?.foreground
  if (!color) return null
  const score = settingScopeMatchScore(setting, targetScopes)
  if (score === 0) return null
  return { color, order, score }
}

function settingScopeMatchScore(
  setting: VscodeThemeTokenSetting,
  targetScopes: readonly string[],
): number {
  let bestScore = 0
  for (const scope of normalizedSettingScopes(setting.scope)) {
    bestScore = Math.max(bestScore, scopeMatchScore(scope, targetScopes))
  }
  return bestScore
}

function normalizedSettingScopes(scope: string | readonly string[] | undefined): readonly string[] {
  if (scope === undefined) return []
  if (typeof scope === 'string') return splitScopeList(scope)
  return scope.flatMap(splitScopeList)
}

function splitScopeList(scope: string): string[] {
  return scope
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

function scopeMatchScore(scope: string, targetScopes: readonly string[]): number {
  let bestScore = 0
  for (let index = 0; index < targetScopes.length; index += 1) {
    bestScore = Math.max(bestScore, scopeTargetMatchScore(scope, targetScopes[index]!, index))
  }
  return bestScore
}

function scopeTargetMatchScore(scope: string, target: string, targetIndex: number): number {
  const targetPriority = Math.max(0, 20 - targetIndex)
  if (scope === target) return 300 + targetPriority + scopeDepth(scope)
  if (target.startsWith(`${scope}.`)) return 100 + targetPriority + scopeDepth(scope)
  return 0
}

function scopeDepth(scope: string): number {
  return scope.split('.').length
}

function isBetterScopeColorMatch(
  candidate: ScopeColorMatch,
  current: ScopeColorMatch | null,
): boolean {
  if (!current) return true
  if (candidate.score !== current.score) return candidate.score > current.score
  return candidate.order > current.order
}
