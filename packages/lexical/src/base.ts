import { unpackEditorTokens, type EditorTokenStyle } from '@singapore-editor/core'
import type { HighlightSource } from '@singapore-editor/dom/base'
import type { LexicalLanguage, LexicalTheme } from './language'
import * as Kind from './kinds'
import { LexicalViewport } from './viewport'

// The base editor omits the full editor's stylesheet. Keep every role overridable
// by the same CSS variables, with readable colors on a bare surface.
function basePalette(styles: readonly EditorTokenStyle[]) {
  const defaults: Record<number, string> = {
    [Kind.comment]: '#008000',
    [Kind.string]: '#a31515',
    [Kind.callable]: '#795e26',
    [Kind.keyword]: '#0000ff',
    [Kind.declaration]: '#0000ff',
    [Kind.imported]: '#af00db',
    [Kind.number]: '#098658',
    [Kind.type]: '#267f99',
    [Kind.definition]: '#267f99',
    [Kind.typeParameter]: '#267f99',
    [Kind.builtin]: '#0000ff',
    [Kind.constant]: '#0070c1',
    [Kind.attribute]: '#e50000',
    [Kind.property]: '#001080',
    [Kind.namespace]: '#267f99',
  }
  return styles.map((style, id) => ({
    ...style,
    color: style.color?.replace(')', ', ' + (defaults[id] ?? 'currentColor') + ')'),
  }))
}

/** Pass the factory to syntaxHighlighting from @singapore-editor/dom/base. */
export function lexicalSource(
  language: LexicalLanguage,
  theme?: LexicalTheme,
): () => HighlightSource {
  return () => {
    let styles: readonly EditorTokenStyle[] | undefined
    const view = new LexicalViewport(
      { theme },
      () => language,
      (packed) => {
        if (packed.styles !== Kind.styles) return unpackEditorTokens(packed)
        styles ??= basePalette(packed.styles)
        return unpackEditorTokens({ ...packed, styles })
      },
    )
    return {
      async highlight({ snapshot, ranges, signal }) {
        if (signal.aborted) return []
        return (
          view.highlight({
            languageId: language.id,
            textSnapshot: snapshot,
            ranges: ranges.map(({ start, end }) => ({ startIndex: start, endIndex: end })),
          }) ?? []
        )
      },
    }
  }
}
