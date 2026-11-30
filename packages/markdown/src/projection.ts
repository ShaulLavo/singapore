import type {
  EditorInlineReplacementContext,
  EditorPlugin,
  EditorPluginContext,
  InlineReplacementReveal,
} from '@singapore-editor/dom'
import { MutableEditorDisposable } from '@singapore-editor/core/internals'
import { headingContribution, markdownHeadings, type MarkdownHeadings } from './headings'
import type { MarkdownLinkOptions } from './linkRender'
import { markdownInlineReplacements } from './replacements'

export type MarkdownPreviewPluginOptions = MarkdownLinkOptions & {
  /** Language ids this applies to. Defaults to markdown only. */
  readonly languageIds?: readonly string[]
}

const MARKDOWN_LANGUAGES = new Set(['markdown'])

/** Projects Markdown records supplied by an existing syntax provider. */
export function createMarkdownPreviewPlugin(
  options: MarkdownPreviewPluginOptions = {},
): EditorPlugin {
  const languageIds = options.languageIds ? new Set(options.languageIds) : MARKDOWN_LANGUAGES
  return {
    name: 'markdown-preview',
    activate: (context) => {
      const projection = new MarkdownProjection(context, languageIds)
      projection.configure('touch', options)
      return projection
    },
  }
}

export class MarkdownProjection {
  private readonly headingsRegistration
  private readonly replacementsRegistration = new MutableEditorDisposable()
  private headings: MarkdownHeadings | null = null
  private records: Uint32Array | undefined

  constructor(
    private readonly context: EditorPluginContext,
    private readonly languageIds: ReadonlySet<string> = MARKDOWN_LANGUAGES,
  ) {
    this.headingsRegistration = context.registerViewContribution({
      createContribution: (view) => headingContribution(view, () => this.headings),
    })
  }

  configure(reveal: InlineReplacementReveal, options: MarkdownLinkOptions): void {
    this.replacementsRegistration.value = this.context.registerInlineReplacementProvider(
      (context) => this.provide(context, reveal, options),
      { trigger: 'edit', requiresSyntax: true },
    )
  }

  private provide(
    context: EditorInlineReplacementContext,
    reveal: InlineReplacementReveal,
    options: MarkdownLinkOptions,
  ) {
    const { languageId, records, textSnapshot } = context
    if (!languageId || !this.languageIds.has(languageId) || records?.languageId !== languageId) {
      this.headings = null
      this.records = undefined
      return []
    }
    const replacements = markdownInlineReplacements(textSnapshot, records.data, {
      ...options,
      registerKeymapNode: context.registerKeymapNode,
    })
    if (this.headings?.source !== textSnapshot || this.records !== records.data) {
      this.headings = markdownHeadings(context, replacements)
      this.records = records.data
    }
    if (reveal === 'touch') return replacements
    for (let index = 0; index < replacements.length; index++)
      replacements[index] = { ...replacements[index]!, reveal }
    return replacements
  }

  dispose(): void {
    try {
      this.replacementsRegistration.dispose()
    } finally {
      this.headingsRegistration.dispose()
    }
  }
}
