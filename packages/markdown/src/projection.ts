import type {
  EditorInlineReplacementContext,
  EditorPlugin,
  EditorPluginContext,
  EditorInlineReplacementRegistration,
  VirtualizedTextRowDecoration,
  InlineReplacementReveal,
} from '@singapore-editor/dom'
import { EditorDisposableStore } from '@singapore-editor/core/internals'
import {
  hasCompleteMarkdownRecordsRange,
  headingContribution,
  headingDecorations,
  markdownHeadings,
  type MarkdownHeadings,
} from './headings'
import { MARKDOWN_INLINE_PRIORITY } from './inlineStyles'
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
  private readonly registrations = new EditorDisposableStore()
  private readonly replacements: EditorInlineReplacementRegistration
  private headings: MarkdownHeadings | null = null
  private records: Uint32Array | undefined
  private reveal: InlineReplacementReveal = 'touch'
  private options: MarkdownLinkOptions = {}
  private decorate: ((rows: ReadonlyMap<number, VirtualizedTextRowDecoration>) => void) | null =
    null

  constructor(
    context: EditorPluginContext,
    private readonly languageIds = MARKDOWN_LANGUAGES,
  ) {
    this.registrations.add(
      context.registerDecorationContribution({
        createContribution: (decoration) => {
          this.decorate = (rows) => decoration.setRowDecorations('markdown.headings', rows)
          return {
            dispose: () => {
              this.decorate = null
              decoration.clearRowDecorations('markdown.headings')
            },
          }
        },
      }),
    )
    this.registrations.add(
      context.registerViewContribution({
        createContribution: (view) =>
          headingContribution(
            view,
            () => this.headings,
            (headings) => this.decorate?.(headingDecorations(headings)),
            this.languageIds,
          ),
      }),
    )
    this.replacements = this.registrations.add(
      context.registerInlineReplacementProvider((input) => this.provide(input), {
        trigger: 'edit',
        requiresSyntax: true,
        priority: MARKDOWN_INLINE_PRIORITY,
      }),
    )
  }

  configure(reveal: InlineReplacementReveal, options: MarkdownLinkOptions): void {
    if (this.reveal === reveal && this.options.openLink === options.openLink) return
    this.reveal = reveal
    this.options = options
    this.replacements.invalidate()
  }

  private provide(context: EditorInlineReplacementContext) {
    const { languageId, records, textSnapshot } = context
    if (!languageId || !this.languageIds.has(languageId) || records?.languageId !== languageId) {
      this.headings = null
      this.records = undefined
      return []
    }
    const replacements = markdownInlineReplacements(textSnapshot, records.data, {
      ...this.options,
      linkTargets: records.linkTargets,
      registerKeymapNode: context.registerKeymapNode,
    })
    const complete = hasCompleteMarkdownRecordsRange(textSnapshot, context.recordsRange)
    if (
      this.headings?.source !== textSnapshot ||
      this.records !== records.data ||
      this.headings.complete !== complete
    ) {
      this.headings = markdownHeadings(context)
      this.records = records.data
    }
    if (this.reveal === 'touch') return replacements
    for (let index = 0; index < replacements.length; index++) {
      const spec = replacements[index]!
      if (spec.reveal !== this.reveal) replacements[index] = { ...spec, reveal: this.reveal }
    }
    return replacements
  }

  dispose(): void {
    this.registrations.dispose()
  }
}
