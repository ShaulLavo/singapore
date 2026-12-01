import type { VscodeTheme } from '@singapore-editor/core'
import { paletteTheme } from '../manual/theme'

export type WorkbenchThemeId =
  | 'paper'
  | 'github-dark'
  | 'github-light'
  | 'gruvbox-dark'
  | 'everforest-dark'
  | 'vitesse-light'

export type WorkbenchThemePreset = {
  readonly id: WorkbenchThemeId
  readonly label: string
  readonly mode: 'auto' | 'dark' | 'light'
  readonly swatch: string
  readonly vscode?: VscodeTheme
}

/**
 * Curated real VS Code theme definitions rendered natively by Singapore's Tree-sitter worker
 * through `@shaulavo/tree-sitter-scope-compat`, with no Shiki or Oniguruma runtime.
 */
export const WORKBENCH_THEMES: readonly WorkbenchThemePreset[] = [
  {
    id: 'paper',
    label: 'Paper',
    mode: 'auto',
    swatch: '#9c3b2c',
  },
  {
    id: 'github-dark',
    label: 'GitHub Dark',
    mode: 'dark',
    swatch: '#24292e',
    vscode: {
      name: 'github-dark',
      type: 'dark',
      colors: {
        'editor.background': '#24292e',
        'editor.foreground': '#e1e4e8',
        'editorGutter.background': '#1f2428',
        'editorLineNumber.foreground': '#444d56',
        'editorLineNumber.activeForeground': '#e1e4e8',
        'editorCursor.foreground': '#c8e1ff',
        'editor.selectionBackground': '#3392FF44',
        'editor.lineHighlightBackground': '#2b3036',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#6a737d' },
        },
        { scope: ['keyword', 'storage', 'storage.type'], settings: { foreground: '#f97583' } },
        {
          scope: ['string', 'punctuation.definition.string'],
          settings: { foreground: '#9ecbff' },
        },
        {
          scope: ['constant', 'constant.numeric', 'support'],
          settings: { foreground: '#79b8ff' },
        },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#79b8ff' },
        },
        {
          scope: [
            'entity.name.type',
            'support.type',
            'entity.name.class',
            'entity.name.tag',
            'support.class.component',
          ],
          settings: { foreground: '#85e89d' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#79b8ff' },
        },
        { scope: ['variable'], settings: { foreground: '#ffab70' } },
        { scope: ['variable.other', 'variable.parameter'], settings: { foreground: '#e1e4e8' } },
        { scope: ['punctuation'], settings: { foreground: '#959da5' } },
      ],
    },
  },
  {
    id: 'github-light',
    label: 'GitHub Light',
    mode: 'light',
    swatch: '#ffffff',
    vscode: {
      name: 'github-light',
      type: 'light',
      colors: {
        'editor.background': '#ffffff',
        'editor.foreground': '#24292e',
        'editorGutter.background': '#f6f8fa',
        'editorLineNumber.foreground': '#959da5',
        'editorLineNumber.activeForeground': '#24292e',
        'editorCursor.foreground': '#044289',
        'editor.selectionBackground': '#0366d625',
        'editor.lineHighlightBackground': '#f6f8fa',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#6a737d' },
        },
        { scope: ['keyword', 'storage', 'storage.type'], settings: { foreground: '#d73a49' } },
        {
          scope: ['string', 'punctuation.definition.string'],
          settings: { foreground: '#032f62' },
        },
        {
          scope: ['constant', 'constant.numeric', 'support'],
          settings: { foreground: '#005cc5' },
        },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#005cc5' },
        },
        {
          scope: [
            'entity.name.type',
            'support.type',
            'entity.name.class',
            'entity.name.tag',
            'support.class.component',
          ],
          settings: { foreground: '#22863a' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#005cc5' },
        },
        { scope: ['variable'], settings: { foreground: '#e36209' } },
        { scope: ['variable.other', 'variable.parameter'], settings: { foreground: '#24292e' } },
        { scope: ['punctuation'], settings: { foreground: '#6a737d' } },
      ],
    },
  },
  {
    id: 'gruvbox-dark',
    label: 'Gruvbox Dark',
    mode: 'dark',
    swatch: '#282828',
    vscode: {
      name: 'gruvbox-dark',
      type: 'dark',
      colors: {
        'editor.background': '#282828',
        'editor.foreground': '#ebdbb2',
        'editorGutter.background': '#232323',
        'editorLineNumber.foreground': '#665c54',
        'editorLineNumber.activeForeground': '#fabd2f',
        'editorCursor.foreground': '#ebdbb2',
        'editor.selectionBackground': '#689d6a40',
        'editor.lineHighlightBackground': '#3c383660',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#928374' },
        },
        { scope: ['keyword', 'storage'], settings: { foreground: '#fb4934' } },
        { scope: ['storage.type', 'storage.modifier'], settings: { foreground: '#fe8019' } },
        { scope: ['string'], settings: { foreground: '#b8bb26' } },
        {
          scope: ['constant', 'constant.numeric', 'constant.language'],
          settings: { foreground: '#d3869b' },
        },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#fabd2f' },
        },
        {
          scope: [
            'entity.name.type',
            'support.type',
            'entity.name.class',
            'entity.name.tag',
            'support.class.component',
          ],
          settings: { foreground: '#8ec07c' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#83a598' },
        },
        { scope: ['variable', 'variable.other'], settings: { foreground: '#ebdbb2' } },
        { scope: ['punctuation'], settings: { foreground: '#a89984' } },
      ],
    },
  },
  {
    id: 'everforest-dark',
    label: 'Everforest Dark',
    mode: 'dark',
    swatch: '#2d353b',
    vscode: {
      name: 'everforest-dark',
      type: 'dark',
      colors: {
        'editor.background': '#2d353b',
        'editor.foreground': '#d3c6aa',
        'editorGutter.background': '#272e33',
        'editorLineNumber.foreground': '#56635f',
        'editorLineNumber.activeForeground': '#d3c6aa',
        'editorCursor.foreground': '#d3c6aa',
        'editor.selectionBackground': '#543a4888',
        'editor.lineHighlightBackground': '#343f44',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#859289' },
        },
        {
          scope: ['keyword', 'keyword.control', 'storage.type.function'],
          settings: { foreground: '#e67e80' },
        },
        { scope: ['storage', 'keyword.operator'], settings: { foreground: '#e69875' } },
        { scope: ['string'], settings: { foreground: '#dbbc7f' } },
        {
          scope: ['constant', 'constant.numeric', 'constant.language'],
          settings: { foreground: '#d699b6' },
        },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#a7c080' },
        },
        {
          scope: [
            'entity.name.type',
            'support.type',
            'entity.name.class',
            'entity.name.tag',
            'support.class.component',
          ],
          settings: { foreground: '#7fbbb3' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#83c092' },
        },
        { scope: ['variable', 'variable.other'], settings: { foreground: '#d3c6aa' } },
        { scope: ['punctuation'], settings: { foreground: '#9da9a0' } },
      ],
    },
  },
  {
    id: 'vitesse-light',
    label: 'Vitesse Light',
    mode: 'light',
    swatch: '#f7f7f7',
    vscode: {
      name: 'vitesse-light',
      type: 'light',
      colors: {
        'editor.background': '#ffffff',
        'editor.foreground': '#393a34',
        'editorGutter.background': '#f7f7f7',
        'editorLineNumber.foreground': '#a0ada0',
        'editorLineNumber.activeForeground': '#393a34',
        'editorCursor.foreground': '#393a34',
        'editor.selectionBackground': '#22222218',
        'editor.lineHighlightBackground': '#f7f7f7',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#a0ada0' },
        },
        { scope: ['keyword'], settings: { foreground: '#1e754f' } },
        { scope: ['storage', 'storage.type'], settings: { foreground: '#ab5959' } },
        { scope: ['string'], settings: { foreground: '#b56959' } },
        { scope: ['constant.numeric'], settings: { foreground: '#2f798a' } },
        { scope: ['constant', 'constant.language'], settings: { foreground: '#a65e2b' } },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#59873a' },
        },
        {
          scope: [
            'entity.name.type',
            'support.type',
            'entity.name.class',
            'entity.name.tag',
            'support.class.component',
          ],
          settings: { foreground: '#2e8f82' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#998418' },
        },
        { scope: ['variable'], settings: { foreground: '#b07d48' } },
        { scope: ['punctuation'], settings: { foreground: '#999999' } },
      ],
    },
  },
] as const

export function findWorkbenchTheme(id: string): WorkbenchThemePreset {
  for (const theme of WORKBENCH_THEMES) {
    if (theme.id === id) return theme
  }
  return WORKBENCH_THEMES[0]!
}

const PAPER_LIGHT_VSCODE: VscodeTheme = {
  name: 'paper-light',
  type: 'light',
  colors: {
    'editor.background': '#f3f1ec',
    'editor.foreground': '#2b2925',
    'editorGutter.background': '#fbfaf7',
    'editorLineNumber.foreground': '#d3cfc6',
    'editorLineNumber.activeForeground': '#2b2925',
    'editorCursor.foreground': '#9c3b2c',
    'editor.selectionBackground': '#2c5e9124',
  },
  tokenColors: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#7a756b' } },
    {
      scope: ['keyword', 'storage', 'storage.type', 'storage.modifier'],
      settings: { foreground: '#9c3b2c' },
    },
    { scope: ['string', 'punctuation.definition.string'], settings: { foreground: '#4b7238' } },
    {
      scope: ['constant', 'constant.numeric', 'constant.language'],
      settings: { foreground: '#8a5a12' },
    },
    {
      scope: ['entity.name.function', 'support.function', 'meta.function-call'],
      settings: { foreground: '#2c5e91' },
    },
    {
      scope: [
        'entity.name.type',
        'support.type',
        'entity.name.class',
        'entity.name.tag',
        'support.class.component',
      ],
      settings: { foreground: '#2b2925' },
    },
    {
      scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
      settings: { foreground: '#2c5e91' },
    },
    {
      scope: ['variable', 'variable.other', 'variable.parameter'],
      settings: { foreground: '#2b2925' },
    },
    { scope: ['punctuation'], settings: { foreground: '#7d786e' } },
  ],
}

const PAPER_DARK_VSCODE: VscodeTheme = {
  name: 'paper-dark',
  type: 'dark',
  colors: {
    'editor.background': '#23211d',
    'editor.foreground': '#d6d1c6',
    'editorGutter.background': '#1a1916',
    'editorLineNumber.foreground': '#46423b',
    'editorLineNumber.activeForeground': '#d6d1c6',
    'editorCursor.foreground': '#d98a76',
    'editor.selectionBackground': '#8db4dd38',
  },
  tokenColors: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#8a8479' } },
    {
      scope: ['keyword', 'storage', 'storage.type', 'storage.modifier'],
      settings: { foreground: '#d98a76' },
    },
    { scope: ['string', 'punctuation.definition.string'], settings: { foreground: '#a3c18b' } },
    {
      scope: ['constant', 'constant.numeric', 'constant.language'],
      settings: { foreground: '#d6a85c' },
    },
    {
      scope: ['entity.name.function', 'support.function', 'meta.function-call'],
      settings: { foreground: '#8db4dd' },
    },
    {
      scope: [
        'entity.name.type',
        'support.type',
        'entity.name.class',
        'entity.name.tag',
        'support.class.component',
      ],
      settings: { foreground: '#d6d1c6' },
    },
    {
      scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
      settings: { foreground: '#8db4dd' },
    },
    {
      scope: ['variable', 'variable.other', 'variable.parameter'],
      settings: { foreground: '#d6d1c6' },
    },
    { scope: ['punctuation'], settings: { foreground: '#8f897e' } },
  ],
}

/**
 * Returns the Paper VS Code theme matching the page's current light/dark palette so the Code
 * editor switches between Paper and curated VS Code presets through the unified syntax pipeline.
 */
export function buildPaperVscodeTheme(host: HTMLElement): VscodeTheme {
  const palette = paletteTheme(host, 'code-bg')
  const base = palette.type === 'dark' ? PAPER_DARK_VSCODE : PAPER_LIGHT_VSCODE
  return {
    ...base,
    colors: {
      ...base.colors,
      ...(palette.backgroundColor ? { 'editor.background': palette.backgroundColor } : {}),
      ...(palette.foregroundColor ? { 'editor.foreground': palette.foregroundColor } : {}),
      ...(palette.gutterBackgroundColor
        ? { 'editorGutter.background': palette.gutterBackgroundColor }
        : {}),
      ...(palette.gutterForegroundColor
        ? { 'editorLineNumber.foreground': palette.gutterForegroundColor }
        : {}),
      ...(palette.foregroundColor
        ? { 'editorLineNumber.activeForeground': palette.foregroundColor }
        : {}),
      ...(palette.caretColor ? { 'editorCursor.foreground': palette.caretColor } : {}),
      ...(palette.selectionColor ? { 'editor.selectionBackground': palette.selectionColor } : {}),
      ...(palette.popupBackgroundColor
        ? { 'editorWidget.background': palette.popupBackgroundColor }
        : {}),
    },
  }
}
