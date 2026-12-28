import { inlineReplacements } from '../src/inlineReplacements'
import { createSyntaxPlugin } from './factories/syntaxRuntime'
import type { EditorStructuralOperationContext } from '@singapore-editor/core/internals'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Editor } from '../src/editor/Editor'
import type { EditorInlinePresentation } from '../src/editor/view/inlinePresentation'
import { resetEditorInstanceCount } from '../src/public/testing'
import type {
  EditorInlineReplacementContext,
  EditorInlineReplacementRegistration,
  EditorPlugin,
  EditorViewContributionContext,
} from '../src/plugins'
import type { VirtualizedTextView } from '../src/virtualization/virtualizedTextView'
import {
  createEmptySyntaxResult,
  type EditorSyntaxCapture,
  type EditorSyntaxResult,
  type EditorSyntaxRuntime,
} from '@singapore-editor/core'

/**
 * Captures are the only input an inline replacement provider has, and a session that was never
 * asked for them hands over an empty array no matter how well the rest of the path works — which is
 * how markdown preview rendered plain source. So the contract under test is the request itself.
 */

const TEXT = '# Title\n'
const CAPTURES: readonly EditorSyntaxCapture[] = [
  { startIndex: 0, endIndex: 1, captureName: 'punctuation.special' },
]

describe('syntax captures for inline replacement providers', () => {
  let container: HTMLElement
  let editor: Editor | null = null
  let syntaxPlugin: EditorPlugin
  let sessionOptions: EditorStructuralOperationContext[]

  beforeEach(() => {
    sessionOptions = []
    resetEditorInstanceCount()
    syntaxPlugin = createSyntaxPlugin((options) => {
      sessionOptions.push(options)
      return captureSyntaxSession(options.includeCaptures ?? false)
    })
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    editor?.dispose()
    editor = null
    container.remove()
  })

  it('leaves captures off while nothing consumes them', async () => {
    editor = new Editor(container, { plugins: [syntaxPlugin] })

    await openDocument()

    expect(sessionOptions.map((options) => options.includeCaptures ?? false)).toEqual([false])
  })

  it('requests captures for a provider registered before the document opens', async () => {
    const seen: (readonly EditorSyntaxCapture[])[] = []
    editor = new Editor(container, { plugins: [syntaxPlugin, inlineReplacementPlugin(seen)] })

    await openDocument()

    expect(sessionOptions.at(-1)?.includeCaptures).toBe(true)
    expect(seen.at(-1)).toEqual(CAPTURES)
  })

  it('reparses when a provider registers after the document opened', async () => {
    const seen: (readonly EditorSyntaxCapture[])[] = []
    editor = new Editor(container, { plugins: [syntaxPlugin] })
    await openDocument()
    expect(sessionOptions.at(-1)?.includeCaptures).toBe(false)

    editor.add(
      inlineReplacements((context) => {
        seen.push(context.captures)
        return []
      }),
    )
    await flushSyntaxDebounce()

    expect(sessionOptions.at(-1)?.includeCaptures).toBe(true)
    expect(seen.at(-1)).toEqual(CAPTURES)
  })

  it('withholds old capture offsets after an edit until a current parse lands', async () => {
    let readCaptures: () => readonly EditorSyntaxCapture[] | null = () => null
    editor = new Editor(container, {
      plugins: [
        syntaxPlugin,
        {
          name: 'test.capture-reader',
          activate: (context) =>
            context.registerViewContribution({
              createContribution: (view) => {
                readCaptures = () => view.getSyntaxCaptures()
                const captures = view.requestSyntaxCaptures()
                return { update: () => undefined, dispose: () => captures.dispose() }
              },
            }),
        },
      ],
    })
    editor.setText(TEXT, { languageId: 'markdown' })
    await flushSyntaxDebounce()
    expect(readCaptures()).toEqual(CAPTURES)

    editor.edit({ from: 0, to: 0, text: 'intro ' })
    expect(readCaptures()).toBeNull()
    await flushSyntaxDebounce()
    expect(readCaptures()).toEqual(CAPTURES)
  })

  it('carries structural candidates across another provider invalidation and clears them on rebind', () => {
    let contribute: EditorViewContributionContext | undefined
    let mention: EditorInlineReplacementRegistration | undefined
    let chip = false
    editor = new Editor(container, {
      plugins: [
        {
          activate: (context) => {
            const view = context.registerViewContribution({
              createContribution: (scope) => {
                contribute = scope
                return { update: () => undefined, dispose: () => undefined }
              },
            })
            const structure = context.registerInlineReplacementProvider(
              ({ records }) =>
                records
                  ? [
                      { id: 'open', groupId: 'bold', startIndex: 0, endIndex: 2, text: '' },
                      { id: 'close', groupId: 'bold', startIndex: 6, endIndex: 8, text: '' },
                      {
                        id: 'style',
                        startIndex: 2,
                        endIndex: 6,
                        text: '',
                        passthrough: true,
                        reveal: 'never',
                        className: 'bold',
                      },
                    ]
                  : [],
              { trigger: 'edit', requiresSyntax: true, priority: -10 },
            )
            mention = context.registerInlineReplacementProvider(
              () =>
                chip
                  ? [{ id: 'open', startIndex: 2, endIndex: 5, text: '@a', reveal: 'never' }]
                  : [],
              { trigger: 'edit', priority: 10 },
            )
            return [view, structure, mention]
          },
        },
      ],
    })
    editor.setText('**bold**\nlast', { languageId: 'markdown' })
    const view = Reflect.get(editor, 'view') as VirtualizedTextView
    view.setScrollMetrics(0, 180, 400)
    editor.setSelection(editor.getTextSnapshot().length)
    const inline = Reflect.get(editor, 'inline') as EditorInlinePresentation
    const records = { languageId: 'markdown', data: new Uint32Array([0, 8]) }
    inline.setSyntaxCaptures([], records)
    const scope = contribute!
    expect(scope.getBaseInlineRowText(0)).toBe('bold')
    expect(scope.getInlineReplacementRanges()).toEqual([
      { start: 0, end: 2 },
      { start: 6, end: 8 },
    ])
    const version = scope.getSnapshot().baseInlineMapVersion
    editor.setSelection(3)
    expect(scope.getSnapshot().baseInlineMapVersion).toBe(version)
    expect(scope.getBaseInlineRowText(0)).toBe('bold')

    inline.setSyntaxCaptures([], undefined, {
      reason: 'theme-recolor',
      colorReceiptStatus: 'failed',
    })
    expect(editor.getSyntaxRecords()).toBe(records)
    editor.edit({ from: 5, to: 5, text: 'e' })
    expect(editor.getSyntaxRecords()).toBeNull()
    chip = true
    mention?.invalidate()
    expect(scope.getBaseInlineRowText(0)).toBe('@aed')

    inline.setSyntaxCaptures([], undefined, { reason: 'structural-rebind' })
    expect(scope.getBaseInlineRowText(0)).toBe('**@aed**')
  })

  it('forwards retained recordsRange and clears it on degraded or rebind publications', () => {
    const seenRanges: EditorInlineReplacementContext['recordsRange'][] = []
    editor = new Editor(container, {
      plugins: [
        {
          name: 'test.records-range',
          activate: (context) =>
            context.registerInlineReplacementProvider(
              (input) => {
                seenRanges.push(input.recordsRange)
                return []
              },
              { trigger: 'edit', requiresSyntax: true },
            ),
        },
      ],
    })
    editor.setText('# Top\n\nbody\n# Tail', { languageId: 'markdown' })
    const inline = Reflect.get(editor, 'inline') as EditorInlinePresentation
    const records = { languageId: 'markdown', data: new Uint32Array([0, 5]) }

    inline.setSyntaxCaptures([], records, {
      reason: 'structural',
      retainedRange: { start: 0, end: 11 },
    })
    expect(seenRanges.at(-1)).toEqual({ start: 0, end: 11 })

    inline.setSyntaxCaptures([], undefined, {
      reason: 'theme-recolor',
      colorReceiptStatus: 'failed',
    })
    expect(editor.getSyntaxRecords()).toBe(records)

    inline.setSyntaxCaptures([], records, {
      reason: 'structural',
      retainedRange: { start: 0, end: 11 },
      degraded: true,
    })
    expect(seenRanges.at(-1)).toBeUndefined()

    inline.setSyntaxCaptures([], records, {
      reason: 'structural',
      retainedRange: { start: 0, end: editor.getTextSnapshot().length },
    })
    expect(seenRanges.at(-1)).toEqual({ start: 0, end: editor.getTextSnapshot().length })

    inline.setSyntaxCaptures([], undefined, { reason: 'structural-rebind' })
    expect(editor.getSyntaxRecords()).toBeNull()
  })

  async function openDocument(): Promise<void> {
    editor?.openDocument({ documentId: 'readme.md', languageId: 'markdown', text: TEXT })
    await flushSyntaxDebounce()
  }
})

function inlineReplacementPlugin(seen: (readonly EditorSyntaxCapture[])[]): EditorPlugin {
  return {
    name: 'test.inline-replacements',
    activate: (context) =>
      context.registerInlineReplacementProvider((replacementContext) => {
        seen.push(replacementContext.captures)
        return []
      }),
  }
}

function captureSyntaxSession(includeCaptures: boolean): EditorSyntaxRuntime {
  const result: EditorSyntaxResult = {
    ...createEmptySyntaxResult(),
    captures: includeCaptures ? CAPTURES : [],
  }
  return {
    dispose: () => undefined,
    getResult: () => result,
    foldingSupport: 'supported',
    getSnapshotVersion: () => 0,
    getTokens: () => [],
    analyze: async () => result,
  }
}

async function flushSyntaxDebounce(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 160))
  await Promise.resolve()
  await Promise.resolve()
}
