# Themes

Apply editor and syntax colours with an `EditorTheme`. You need a mounted editor.

With no theme the editor is black text on white with the current line shaded, and its syntax colours follow VS Code's Light+. A theme sets only the colours you list. Its `type` picks the defaults for the rest: leave it out or say `'light'` for light defaults, or say `'dark'` for the dark palette.

## 1. Set the editor colours

```ts
import { Editor } from '@singapore-editor/dom'
import type { EditorTheme } from '@singapore-editor/core'

const theme: EditorTheme = {
  type: 'dark',
  backgroundColor: '#18202b',
  foregroundColor: '#dce5ef',
  caretColor: '#a4d7c2',
  selectionColor: '#315066',
}
const editor = new Editor(document.querySelector<HTMLElement>('#editor')!, { theme })
editor.setText('Hello, theme\n')
```

## 2. Convert existing VS Code colours

Call `importVscodeTheme` from `@singapore-editor/core` to turn a VS Code theme into an `EditorTheme`. The palette includes editor colours and colours for Singapore's built-in syntax categories. To apply the original scope rules to individual tokens, pass the VS Code definition to a syntax highlighter.

```ts
import { importVscodeTheme } from '@singapore-editor/core'

const theme = importVscodeTheme({
  colors: { 'editor.background': '#18202b', 'editor.foreground': '#dce5ef' },
})
console.log(theme)
```

## 3. Update a mounted editor

Call `editor.update({ theme })`. React and Solid adapters accept theme options that update the live view. Plugin colour ids use the theme's `colors` map. Import `registerEditorColor` from `@singapore-editor/core` to declare a colour id and its defaults for a plugin.

## Result

Editor background, foreground, selection and caret use the supplied colours. Add a syntax plugin for token colours. Syntax paint uses `::highlight()`, which supports colour but cannot set font weight or font style.

## If it doesn't work

### The gutter has a different background

Set gutter colour options. `gutterLeadingInset` controls the gutter's leading space.

### Syntax colours never change

Check that the syntax plugin has loaded its language and that your theme supplies syntax colours for the token categories it produces.

Continue with [languages and tree-sitter](languages.md) and the generated [rendering reference](/docs/reference/api/core/overview/).
