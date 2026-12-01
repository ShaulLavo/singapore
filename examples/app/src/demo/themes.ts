import { importVscodeTheme, type EditorTheme, type VscodeTheme } from '@singapore-editor/core'
import type {
  HighlightingThemeSelection,
  HighlightingThemeSource,
} from '@singapore-editor/highlighting'

export type DemoThemeId =
  | 'github-dark'
  | 'github-light'
  | 'gruvbox-dark'
  | 'everforest-dark'
  | 'vitesse-dark'
  | 'vitesse-light'
  | 'solarized-dark'
  | 'solarized-light'

export type DemoColorScheme = 'dark' | 'light'

export type DemoThemePreset = {
  readonly id: DemoThemeId
  readonly label: string
  readonly scheme: DemoColorScheme
  readonly swatch: string
  readonly accent: string
  readonly vscode: VscodeTheme
  readonly chrome: Readonly<Record<string, string>>
}

export const DEFAULT_DARK_THEME_ID: DemoThemeId = 'github-dark'
export const DEFAULT_LIGHT_THEME_ID: DemoThemeId = 'github-light'

export const DEMO_THEMES: readonly DemoThemePreset[] = [
  {
    id: 'github-dark',
    label: 'GitHub Dark',
    scheme: 'dark',
    swatch: '#0d1117',
    accent: '#58a6ff',
    chrome: {
      '--wb-bg': '#0d1117',
      '--wb-bg-chrome': '#161b22',
      '--wb-bg-panel': '#12171e',
      '--wb-bg-well': '#0d1117',
      '--wb-bg-elevated': '#1c2128',
      '--wb-bg-input': '#0d1117',
      '--wb-bg-line': '#161b22',
      '--wb-border': '#30363d',
      '--wb-border-subtle': '#21262d',
      '--wb-fg': '#e6edf3',
      '--wb-fg-muted': '#8b949e',
      '--wb-fg-subtle': '#6e7681',
      '--wb-accent': '#58a6ff',
      '--wb-accent-fg': '#0d1117',
      '--wb-accent-soft': '#162840',
      '--wb-row-hover': 'rgb(177 186 196 / 0.08)',
      '--wb-row-active': 'rgb(177 186 196 / 0.14)',
      '--wb-row-selected': 'rgb(88 166 255 / 0.16)',
      '--wb-tab-accent': '#58a6ff',
      '--wb-ok': '#3fb950',
      '--wb-warn': '#d29922',
      '--wb-danger': '#f85149',
      '--wb-info': '#58a6ff',
      '--demo-link-color': '#58a6ff',
      '--demo-inline-code-color': '#7ee787',
    },
    vscode: {
      name: 'github-dark',
      type: 'dark',
      colors: {
        'editor.background': '#0d1117',
        'editor.foreground': '#e6edf3',
        'editorGutter.background': '#0d1117',
        'editorLineNumber.foreground': '#484f58',
        'editorLineNumber.activeForeground': '#e6edf3',
        'editorCursor.foreground': '#58a6ff',
        'editor.selectionBackground': '#388bfd3d',
        'editor.lineHighlightBackground': '#161b22',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#8b949e' },
        },
        { scope: ['keyword', 'storage', 'storage.type'], settings: { foreground: '#ff7b72' } },
        { scope: ['string', 'punctuation.definition.string'], settings: { foreground: '#a5d6ff' } },
        { scope: ['constant', 'constant.numeric', 'support'], settings: { foreground: '#79c0ff' } },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#79c0ff' },
        },
        {
          scope: [
            'entity.name.type',
            'support.type',
            'entity.name.class',
            'entity.name.tag',
            'support.class.component',
          ],
          settings: { foreground: '#7ee787' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#79c0ff' },
        },
        { scope: ['variable'], settings: { foreground: '#ffa657' } },
        { scope: ['variable.other', 'variable.parameter'], settings: { foreground: '#e6edf3' } },
        { scope: ['punctuation'], settings: { foreground: '#8b949e' } },
        {
          scope: ['markup.heading', 'entity.name.section'],
          settings: { foreground: '#79c0ff' },
        },
        { scope: ['markup.bold'], settings: { foreground: '#ffa657' } },
        { scope: ['markup.italic'], settings: { foreground: '#d2a8ff' } },
        { scope: ['markup.inline.raw.string'], settings: { foreground: '#7ee787' } },
        { scope: ['markup.underline.link'], settings: { foreground: '#58a6ff' } },
        { scope: ['string.other.link.title'], settings: { foreground: '#a5d6ff' } },
      ],
    },
  },
  {
    id: 'github-light',
    label: 'GitHub Light',
    scheme: 'light',
    swatch: '#ffffff',
    accent: '#0969da',
    chrome: {
      '--wb-bg': '#ffffff',
      '--wb-bg-chrome': '#f6f8fa',
      '--wb-bg-panel': '#f6f8fa',
      '--wb-bg-well': '#ffffff',
      '--wb-bg-elevated': '#ffffff',
      '--wb-bg-input': '#ffffff',
      '--wb-bg-line': '#f3f6fa',
      '--wb-border': '#d0d7de',
      '--wb-border-subtle': '#e5ebf1',
      '--wb-fg': '#1f2328',
      '--wb-fg-muted': '#59636e',
      '--wb-fg-subtle': '#6e7781',
      '--wb-accent': '#0969da',
      '--wb-accent-fg': '#ffffff',
      '--wb-accent-soft': '#ddf4ff',
      '--wb-row-hover': 'rgb(31 35 40 / 0.05)',
      '--wb-row-active': 'rgb(31 35 40 / 0.08)',
      '--wb-row-selected': 'rgb(9 105 218 / 0.12)',
      '--wb-tab-accent': '#0969da',
      '--wb-ok': '#1a7f37',
      '--wb-warn': '#9a6700',
      '--wb-danger': '#cf222e',
      '--wb-info': '#0969da',
      '--demo-link-color': '#0969da',
      '--demo-inline-code-color': '#116329',
    },
    vscode: {
      name: 'github-light',
      type: 'light',
      colors: {
        'editor.background': '#ffffff',
        'editor.foreground': '#1f2328',
        'editorGutter.background': '#ffffff',
        'editorLineNumber.foreground': '#8c959f',
        'editorLineNumber.activeForeground': '#1f2328',
        'editorCursor.foreground': '#0969da',
        'editor.selectionBackground': '#0969da24',
        'editor.lineHighlightBackground': '#f6f8fa',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#59636e' },
        },
        { scope: ['keyword', 'storage', 'storage.type'], settings: { foreground: '#cf222e' } },
        { scope: ['string', 'punctuation.definition.string'], settings: { foreground: '#0a3069' } },
        { scope: ['constant', 'constant.numeric', 'support'], settings: { foreground: '#0550ae' } },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#0550ae' },
        },
        {
          scope: [
            'entity.name.type',
            'support.type',
            'entity.name.class',
            'entity.name.tag',
            'support.class.component',
          ],
          settings: { foreground: '#116329' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#0550ae' },
        },
        { scope: ['variable'], settings: { foreground: '#953800' } },
        { scope: ['variable.other', 'variable.parameter'], settings: { foreground: '#1f2328' } },
        { scope: ['punctuation'], settings: { foreground: '#57606a' } },
        {
          scope: ['markup.heading', 'entity.name.section'],
          settings: { foreground: '#0550ae' },
        },
        { scope: ['markup.bold'], settings: { foreground: '#953800' } },
        { scope: ['markup.italic'], settings: { foreground: '#8250df' } },
        { scope: ['markup.inline.raw.string'], settings: { foreground: '#116329' } },
        { scope: ['markup.underline.link'], settings: { foreground: '#0969da' } },
        { scope: ['string.other.link.title'], settings: { foreground: '#0a3069' } },
      ],
    },
  },
  {
    id: 'gruvbox-dark',
    label: 'Gruvbox Dark',
    scheme: 'dark',
    swatch: '#282828',
    accent: '#fabd2f',
    chrome: {
      '--wb-bg': '#282828',
      '--wb-bg-chrome': '#1d2021',
      '--wb-bg-panel': '#222222',
      '--wb-bg-well': '#282828',
      '--wb-bg-elevated': '#32302f',
      '--wb-bg-input': '#1d2021',
      '--wb-bg-line': '#32302f',
      '--wb-border': '#3c3836',
      '--wb-border-subtle': '#32302f',
      '--wb-fg': '#ebdbb2',
      '--wb-fg-muted': '#bdae93',
      '--wb-fg-subtle': '#928374',
      '--wb-accent': '#fabd2f',
      '--wb-accent-fg': '#1d2021',
      '--wb-accent-soft': '#3c3420',
      '--wb-row-hover': 'rgb(235 219 178 / 0.06)',
      '--wb-row-active': 'rgb(235 219 178 / 0.1)',
      '--wb-row-selected': 'rgb(250 189 47 / 0.16)',
      '--wb-tab-accent': '#fabd2f',
      '--wb-ok': '#b8bb26',
      '--wb-warn': '#fe8019',
      '--wb-danger': '#fb4934',
      '--wb-info': '#83a598',
      '--demo-link-color': '#83a598',
      '--demo-inline-code-color': '#8ec07c',
    },
    vscode: {
      name: 'gruvbox-dark',
      type: 'dark',
      colors: {
        'editor.background': '#282828',
        'editor.foreground': '#ebdbb2',
        'editorGutter.background': '#282828',
        'editorLineNumber.foreground': '#665c54',
        'editorLineNumber.activeForeground': '#fabd2f',
        'editorCursor.foreground': '#fabd2f',
        'editor.selectionBackground': '#689d6a45',
        'editor.lineHighlightBackground': '#3c383666',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#a89984' },
        },
        { scope: ['keyword', 'storage'], settings: { foreground: '#ff614e' } },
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
        {
          scope: ['markup.heading', 'entity.name.section'],
          settings: { foreground: '#b8bb26' },
        },
        { scope: ['markup.bold'], settings: { foreground: '#fe8019' } },
        { scope: ['markup.italic'], settings: { foreground: '#d3869b' } },
        { scope: ['markup.inline.raw.string'], settings: { foreground: '#8ec07c' } },
        { scope: ['markup.underline.link'], settings: { foreground: '#83a598' } },
        { scope: ['string.other.link.title'], settings: { foreground: '#fabd2f' } },
      ],
    },
  },
  {
    id: 'everforest-dark',
    label: 'Everforest Dark',
    scheme: 'dark',
    swatch: '#2d353b',
    accent: '#a7c080',
    chrome: {
      '--wb-bg': '#2d353b',
      '--wb-bg-chrome': '#232a2e',
      '--wb-bg-panel': '#272e33',
      '--wb-bg-well': '#2d353b',
      '--wb-bg-elevated': '#343f44',
      '--wb-bg-input': '#232a2e',
      '--wb-bg-line': '#343f44',
      '--wb-border': '#425047',
      '--wb-border-subtle': '#374145',
      '--wb-fg': '#d3c6aa',
      '--wb-fg-muted': '#9da9a0',
      '--wb-fg-subtle': '#7a8478',
      '--wb-accent': '#a7c080',
      '--wb-accent-fg': '#232a2e',
      '--wb-accent-soft': '#374539',
      '--wb-row-hover': 'rgb(211 198 170 / 0.06)',
      '--wb-row-active': 'rgb(211 198 170 / 0.11)',
      '--wb-row-selected': 'rgb(167 192 128 / 0.18)',
      '--wb-tab-accent': '#a7c080',
      '--wb-ok': '#a7c080',
      '--wb-warn': '#dbbc7f',
      '--wb-danger': '#e67e80',
      '--wb-info': '#7fbbb3',
      '--demo-link-color': '#7fbbb3',
      '--demo-inline-code-color': '#83c092',
    },
    vscode: {
      name: 'everforest-dark',
      type: 'dark',
      colors: {
        'editor.background': '#2d353b',
        'editor.foreground': '#d3c6aa',
        'editorGutter.background': '#2d353b',
        'editorLineNumber.foreground': '#56635f',
        'editorLineNumber.activeForeground': '#d3c6aa',
        'editorCursor.foreground': '#a7c080',
        'editor.selectionBackground': '#543a4888',
        'editor.lineHighlightBackground': '#343f44',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#9da9a0' },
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
        {
          scope: ['markup.heading', 'entity.name.section'],
          settings: { foreground: '#a7c080' },
        },
        { scope: ['markup.bold'], settings: { foreground: '#e69875' } },
        { scope: ['markup.italic'], settings: { foreground: '#d699b6' } },
        { scope: ['markup.inline.raw.string'], settings: { foreground: '#83c092' } },
        { scope: ['markup.underline.link'], settings: { foreground: '#7fbbb3' } },
        { scope: ['string.other.link.title'], settings: { foreground: '#dbbc7f' } },
      ],
    },
  },
  {
    id: 'vitesse-dark',
    label: 'Vitesse Dark',
    scheme: 'dark',
    swatch: '#121212',
    accent: '#4d9375',
    chrome: {
      '--wb-bg': '#121212',
      '--wb-bg-chrome': '#181818',
      '--wb-bg-panel': '#151515',
      '--wb-bg-well': '#121212',
      '--wb-bg-elevated': '#1e1e1e',
      '--wb-bg-input': '#161616',
      '--wb-bg-line': '#1a1a1a',
      '--wb-border': '#292929',
      '--wb-border-subtle': '#212121',
      '--wb-fg': '#dbd7ca',
      '--wb-fg-muted': '#9f9c92',
      '--wb-fg-subtle': '#75726a',
      '--wb-accent': '#4d9375',
      '--wb-accent-fg': '#0d1512',
      '--wb-accent-soft': '#162b22',
      '--wb-row-hover': 'rgb(219 215 202 / 0.06)',
      '--wb-row-active': 'rgb(219 215 202 / 0.1)',
      '--wb-row-selected': 'rgb(77 147 117 / 0.2)',
      '--wb-tab-accent': '#4d9375',
      '--wb-ok': '#4d9375',
      '--wb-warn': '#e6cc77',
      '--wb-danger': '#cb7676',
      '--wb-info': '#6394bf',
      '--demo-link-color': '#6394bf',
      '--demo-inline-code-color': '#80a665',
    },
    vscode: {
      name: 'vitesse-dark',
      type: 'dark',
      colors: {
        'editor.background': '#121212',
        'editor.foreground': '#dbd7ca',
        'editorGutter.background': '#121212',
        'editorLineNumber.foreground': '#555555',
        'editorLineNumber.activeForeground': '#dbd7ca',
        'editorCursor.foreground': '#4d9375',
        'editor.selectionBackground': '#4d937538',
        'editor.lineHighlightBackground': '#181818',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#758575' },
        },
        { scope: ['keyword'], settings: { foreground: '#4d9375' } },
        { scope: ['storage', 'storage.type'], settings: { foreground: '#cb7676' } },
        { scope: ['string'], settings: { foreground: '#c98a7d' } },
        { scope: ['constant.numeric'], settings: { foreground: '#4c9a91' } },
        { scope: ['constant', 'constant.language'], settings: { foreground: '#c99076' } },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#80a665' },
        },
        {
          scope: [
            'entity.name.type',
            'support.type',
            'entity.name.class',
            'entity.name.tag',
            'support.class.component',
          ],
          settings: { foreground: '#5da994' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#b8a965' },
        },
        { scope: ['variable'], settings: { foreground: '#bd976a' } },
        { scope: ['punctuation'], settings: { foreground: '#858585' } },
        {
          scope: ['markup.heading', 'entity.name.section'],
          settings: { foreground: '#4d9375' },
        },
        { scope: ['markup.bold'], settings: { foreground: '#cb7676' } },
        { scope: ['markup.italic'], settings: { foreground: '#c99076' } },
        { scope: ['markup.inline.raw.string'], settings: { foreground: '#80a665' } },
        { scope: ['markup.underline.link'], settings: { foreground: '#6394bf' } },
        { scope: ['string.other.link.title'], settings: { foreground: '#e6cc77' } },
      ],
    },
  },
  {
    id: 'vitesse-light',
    label: 'Vitesse Light',
    scheme: 'light',
    swatch: '#f7f7f7',
    accent: '#1e754f',
    chrome: {
      '--wb-bg': '#ffffff',
      '--wb-bg-chrome': '#f7f7f7',
      '--wb-bg-panel': '#f7f7f7',
      '--wb-bg-well': '#ffffff',
      '--wb-bg-elevated': '#ffffff',
      '--wb-bg-input': '#ffffff',
      '--wb-bg-line': '#f4f4f2',
      '--wb-border': '#e2e2df',
      '--wb-border-subtle': '#ecece9',
      '--wb-fg': '#393a34',
      '--wb-fg-muted': '#676860',
      '--wb-fg-subtle': '#8c8d84',
      '--wb-accent': '#1e754f',
      '--wb-accent-fg': '#ffffff',
      '--wb-accent-soft': '#e5f3ec',
      '--wb-row-hover': 'rgb(57 58 52 / 0.05)',
      '--wb-row-active': 'rgb(57 58 52 / 0.09)',
      '--wb-row-selected': 'rgb(30 117 79 / 0.13)',
      '--wb-tab-accent': '#1e754f',
      '--wb-ok': '#1e754f',
      '--wb-warn': '#a65e2b',
      '--wb-danger': '#ab5959',
      '--wb-info': '#296aa3',
      '--demo-link-color': '#296aa3',
      '--demo-inline-code-color': '#3f6727',
    },
    vscode: {
      name: 'vitesse-light',
      type: 'light',
      colors: {
        'editor.background': '#ffffff',
        'editor.foreground': '#393a34',
        'editorGutter.background': '#ffffff',
        'editorLineNumber.foreground': '#a0ada0',
        'editorLineNumber.activeForeground': '#393a34',
        'editorCursor.foreground': '#1e754f',
        'editor.selectionBackground': '#1e754f22',
        'editor.lineHighlightBackground': '#f7f7f7',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#5d6d5d' },
        },
        { scope: ['keyword'], settings: { foreground: '#1e754f' } },
        { scope: ['storage', 'storage.type'], settings: { foreground: '#ab5959' } },
        { scope: ['string'], settings: { foreground: '#9a4e3f' } },
        { scope: ['constant.numeric'], settings: { foreground: '#2f798a' } },
        { scope: ['constant', 'constant.language'], settings: { foreground: '#a65e2b' } },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#3f6727' },
        },
        {
          scope: [
            'entity.name.type',
            'support.type',
            'entity.name.class',
            'entity.name.tag',
            'support.class.component',
          ],
          settings: { foreground: '#1d6f64' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#7c6a0e' },
        },
        { scope: ['variable'], settings: { foreground: '#8a5b28' } },
        { scope: ['punctuation'], settings: { foreground: '#686868' } },
        {
          scope: ['markup.heading', 'entity.name.section'],
          settings: { foreground: '#1e754f' },
        },
        { scope: ['markup.bold'], settings: { foreground: '#ab5959' } },
        { scope: ['markup.italic'], settings: { foreground: '#a65e2b' } },
        { scope: ['markup.inline.raw.string'], settings: { foreground: '#3f6727' } },
        { scope: ['markup.underline.link'], settings: { foreground: '#296aa3' } },
        { scope: ['string.other.link.title'], settings: { foreground: '#7c6a0e' } },
      ],
    },
  },
  {
    id: 'solarized-dark',
    label: 'Solarized Dark',
    scheme: 'dark',
    swatch: '#002b36',
    accent: '#2aa198',
    chrome: {
      '--wb-bg': '#002b36',
      '--wb-bg-chrome': '#00212b',
      '--wb-bg-panel': '#002630',
      '--wb-bg-well': '#002b36',
      '--wb-bg-elevated': '#073642',
      '--wb-bg-input': '#00212b',
      '--wb-bg-line': '#073642',
      '--wb-border': '#134452',
      '--wb-border-subtle': '#0a3946',
      '--wb-fg': '#93a1a1',
      '--wb-fg-muted': '#839496',
      '--wb-fg-subtle': '#586e75',
      '--wb-accent': '#2aa198',
      '--wb-accent-fg': '#00212b',
      '--wb-accent-soft': '#073d42',
      '--wb-row-hover': 'rgb(147 161 161 / 0.08)',
      '--wb-row-active': 'rgb(147 161 161 / 0.14)',
      '--wb-row-selected': 'rgb(42 161 152 / 0.2)',
      '--wb-tab-accent': '#2aa198',
      '--wb-ok': '#859900',
      '--wb-warn': '#b58900',
      '--wb-danger': '#dc322f',
      '--wb-info': '#268bd2',
      '--demo-link-color': '#4ca6e8',
      '--demo-inline-code-color': '#38b8ae',
    },
    vscode: {
      name: 'solarized-dark',
      type: 'dark',
      colors: {
        'editor.background': '#002b36',
        'editor.foreground': '#93a1a1',
        'editorGutter.background': '#002b36',
        'editorLineNumber.foreground': '#586e75',
        'editorLineNumber.activeForeground': '#eee8d5',
        'editorCursor.foreground': '#2aa198',
        'editor.selectionBackground': '#27464299',
        'editor.lineHighlightBackground': '#073642',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#7f969c' },
        },
        { scope: ['keyword', 'storage'], settings: { foreground: '#859900' } },
        { scope: ['storage.type'], settings: { foreground: '#b58900' } },
        { scope: ['string'], settings: { foreground: '#2aa198' } },
        { scope: ['constant', 'constant.numeric'], settings: { foreground: '#ec63a4' } },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#4ca6e8' },
        },
        {
          scope: ['entity.name.type', 'support.type', 'entity.name.class', 'entity.name.tag'],
          settings: { foreground: '#b58900' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#4ca6e8' },
        },
        { scope: ['variable', 'variable.other'], settings: { foreground: '#93a1a1' } },
        { scope: ['punctuation'], settings: { foreground: '#839496' } },
        {
          scope: ['markup.heading', 'entity.name.section'],
          settings: { foreground: '#b58900' },
        },
        { scope: ['markup.bold'], settings: { foreground: '#f0713c' } },
        { scope: ['markup.italic'], settings: { foreground: '#ec63a4' } },
        { scope: ['markup.inline.raw.string'], settings: { foreground: '#38b8ae' } },
        { scope: ['markup.underline.link'], settings: { foreground: '#4ca6e8' } },
        { scope: ['string.other.link.title'], settings: { foreground: '#9297e3' } },
      ],
    },
  },
  {
    id: 'solarized-light',
    label: 'Solarized Light',
    scheme: 'light',
    swatch: '#fdf6e3',
    accent: '#268bd2',
    chrome: {
      '--wb-bg': '#fdf6e3',
      '--wb-bg-chrome': '#eee8d5',
      '--wb-bg-panel': '#f5efdc',
      '--wb-bg-well': '#fdf6e3',
      '--wb-bg-elevated': '#fdf6e3',
      '--wb-bg-input': '#fdf6e3',
      '--wb-bg-line': '#eee8d5',
      '--wb-border': '#ddd6c1',
      '--wb-border-subtle': '#e8e1cc',
      '--wb-fg': '#586e75',
      '--wb-fg-muted': '#657b83',
      '--wb-fg-subtle': '#839496',
      '--wb-accent': '#268bd2',
      '--wb-accent-fg': '#fdf6e3',
      '--wb-accent-soft': '#dceaf5',
      '--wb-row-hover': 'rgb(88 110 117 / 0.06)',
      '--wb-row-active': 'rgb(88 110 117 / 0.1)',
      '--wb-row-selected': 'rgb(38 139 210 / 0.14)',
      '--wb-tab-accent': '#268bd2',
      '--wb-ok': '#859900',
      '--wb-warn': '#b58900',
      '--wb-danger': '#dc322f',
      '--wb-info': '#268bd2',
      '--demo-link-color': '#1a69a8',
      '--demo-inline-code-color': '#186e68',
    },
    vscode: {
      name: 'solarized-light',
      type: 'light',
      colors: {
        'editor.background': '#fdf6e3',
        'editor.foreground': '#586e75',
        'editorGutter.background': '#fdf6e3',
        'editorLineNumber.foreground': '#93a1a1',
        'editorLineNumber.activeForeground': '#073642',
        'editorCursor.foreground': '#268bd2',
        'editor.selectionBackground': '#eee8d5',
        'editor.lineHighlightBackground': '#f5efdc',
      },
      tokenColors: [
        {
          scope: ['comment', 'punctuation.definition.comment'],
          settings: { foreground: '#586e75' },
        },
        { scope: ['keyword', 'storage'], settings: { foreground: '#5b6a00' } },
        { scope: ['storage.type'], settings: { foreground: '#806000' } },
        { scope: ['string'], settings: { foreground: '#186e68' } },
        { scope: ['constant', 'constant.numeric'], settings: { foreground: '#b02268' } },
        {
          scope: ['entity.name.function', 'support.function', 'meta.function-call'],
          settings: { foreground: '#1a69a8' },
        },
        {
          scope: ['entity.name.type', 'support.type', 'entity.name.class', 'entity.name.tag'],
          settings: { foreground: '#806000' },
        },
        {
          scope: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
          settings: { foreground: '#1a69a8' },
        },
        { scope: ['variable', 'variable.other'], settings: { foreground: '#586e75' } },
        { scope: ['punctuation'], settings: { foreground: '#586e75' } },
        {
          scope: ['markup.heading', 'entity.name.section'],
          settings: { foreground: '#806000' },
        },
        { scope: ['markup.bold'], settings: { foreground: '#b33f10' } },
        { scope: ['markup.italic'], settings: { foreground: '#b02268' } },
        { scope: ['markup.inline.raw.string'], settings: { foreground: '#186e68' } },
        { scope: ['markup.underline.link'], settings: { foreground: '#1a69a8' } },
        { scope: ['string.other.link.title'], settings: { foreground: '#5458aa' } },
      ],
    },
  },
] as const

export function findDemoTheme(id: string): DemoThemePreset {
  for (const theme of DEMO_THEMES) {
    if (theme.id === id) return theme
  }
  return DEMO_THEMES[0]!
}

export function toggleThemeScheme(current: DemoThemePreset): DemoThemeId {
  if (current.id === 'github-dark') return 'github-light'
  if (current.id === 'github-light') return 'github-dark'
  if (current.id === 'vitesse-dark') return 'vitesse-light'
  if (current.id === 'vitesse-light') return 'vitesse-dark'
  if (current.id === 'solarized-dark') return 'solarized-light'
  if (current.id === 'solarized-light') return 'solarized-dark'
  return current.scheme === 'dark' ? DEFAULT_LIGHT_THEME_ID : DEFAULT_DARK_THEME_ID
}

export function buildSyncedEditorTheme(preset: DemoThemePreset): EditorTheme {
  const base = importVscodeTheme(preset.vscode)
  const bg = base.backgroundColor ?? preset.chrome['--wb-bg-well'] ?? '#0d1117'
  const fg = base.foregroundColor ?? preset.chrome['--wb-fg'] ?? '#e6edf3'
  const danger = preset.chrome['--wb-danger'] ?? '#f85149'
  const warn = preset.chrome['--wb-warn'] ?? '#d29922'
  const accent = preset.chrome['--wb-accent'] ?? '#58a6ff'

  return {
    ...base,
    type: preset.scheme,
    backgroundColor: bg,
    foregroundColor: fg,
    gutterBackgroundColor: base.gutterBackgroundColor ?? bg,
    gutterForegroundColor: base.gutterForegroundColor ?? preset.chrome['--wb-fg-subtle'],
    selectionColor:
      preset.vscode.colors?.['editor.selectionBackground'] ?? preset.chrome['--wb-row-selected'],
    inactiveSelectionColor: preset.chrome['--wb-row-hover'],
    popupBackgroundColor: preset.chrome['--wb-bg-elevated'],
    caretColor: preset.vscode.colors?.['editorCursor.foreground'] ?? accent,
    minimapBackgroundColor: bg,
    colors: {
      'lsp.diagnostic.error': fg,
      'lsp.diagnostic.errorBackground': 'transparent',
      'lsp.diagnostic.errorUnderline': danger,
      'lsp.diagnostic.warningBackground': `color-mix(in oklab, ${warn} 20%, transparent)`,
      'lsp.diagnostic.informationBackground': `color-mix(in oklab, ${accent} 16%, transparent)`,
    },
  }
}

export type MutableHighlightingThemeSource = HighlightingThemeSource & {
  setThemeId(id: DemoThemeId): void
}

export function createDemoHighlightingThemeSource(
  initialThemeId: DemoThemeId,
): MutableHighlightingThemeSource {
  let currentId = initialThemeId
  const listeners = new Set<() => void>()

  return {
    current(): HighlightingThemeSelection {
      return { format: 'vscode', id: currentId }
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    importedFallback(): string {
      return currentId
    },
    setThemeId(nextId: DemoThemeId): void {
      if (nextId === currentId) return
      currentId = nextId
      for (const listener of listeners) listener()
    },
  }
}
