import type { EditorTheme, VscodeTheme, VscodeThemeTokenSetting } from '@singapore-editor/core'
import { EDITOR_SYNTAX_TEXTMATE_SCOPES } from '@singapore-editor/core/internals'

export type EditorShikiTheme = VscodeTheme & {
  readonly bg: string
  readonly fg: string
  readonly colors: NonNullable<VscodeTheme['colors']>
  readonly name: string
  readonly settings: NonNullable<VscodeTheme['tokenColors']>
  readonly tokenColors: NonNullable<VscodeTheme['tokenColors']>
}

export type EditorThemeToShikiThemeOptions = {
  readonly fallbackBackground?: string
  readonly fallbackForeground?: string
  readonly name?: string
  readonly type?: VscodeTheme['type']
}

const DEFAULT_BACKGROUND = '#1e1e1e'
const DEFAULT_FOREGROUND = '#d4d4d4'

export function editorThemeToShikiTheme(
  theme: EditorTheme,
  options: EditorThemeToShikiThemeOptions = {},
): EditorShikiTheme {
  const bg = theme.backgroundColor ?? options.fallbackBackground ?? DEFAULT_BACKGROUND
  const fg = theme.foregroundColor ?? options.fallbackForeground ?? DEFAULT_FOREGROUND
  const tokenColors = editorThemeToShikiTokenColors(theme, fg)
  const type = options.type

  return {
    bg,
    colors: {
      'editor.background': bg,
      'editor.foreground': fg,
    },
    fg,
    name: options.name ?? editorThemeToShikiThemeName(theme, type),
    settings: tokenColors,
    tokenColors,
    ...(type ? { type } : {}),
  }
}

export function editorThemeToShikiTokenColors(
  theme: EditorTheme,
  foreground: string,
): readonly VscodeThemeTokenSetting[] {
  const tokenColors: VscodeThemeTokenSetting[] = [{ scope: ['source'], settings: { foreground } }]

  for (const mapping of EDITOR_SYNTAX_TEXTMATE_SCOPES) {
    const color = theme.syntax?.[mapping.key]
    if (!color) continue

    tokenColors.push({
      scope: mapping.scopes.slice(),
      settings: { foreground: color },
    })
  }

  return tokenColors
}

function editorThemeToShikiThemeName(theme: EditorTheme, type: VscodeTheme['type']): string {
  return `editor-${type ?? 'theme'}-${compactThemeHash(theme)}`
}

function compactThemeHash(theme: EditorTheme): string {
  const input = [theme.backgroundColor ?? '', theme.foregroundColor ?? '']
    .concat(EDITOR_SYNTAX_TEXTMATE_SCOPES.map(({ key }) => theme.syntax?.[key] ?? ''))
    .join('|')

  return compactHash(input)
}

function compactHash(input: string): string {
  let hash = 0
  for (let index = 0; index < input.length; index += 1) {
    hash = Math.imul(31, hash) + input.charCodeAt(index)
  }

  return (hash >>> 0).toString(36)
}
