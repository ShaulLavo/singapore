import {
  createEmptySyntaxResult,
  EditorTokenStore,
  type EditorDisposable,
  type EditorSyntaxProvider,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  type EditorTheme,
} from '@singapore-editor/core'
import { createEditorStructuralOperation } from '@singapore-editor/core/internals'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type Editor, type EditorThemeCommitEvent } from '../src/editor'
import { createEditorSyntaxController } from '../src/editor/language/syntaxController'
import { createEmptySyntaxRuntime } from './factories/syntaxRuntime'
import { createVisibleEditor } from './factories/visibleEditor'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

describe('simple Editor path with themed EditorSyntaxProvider', () => {
  it('commits tokens, chrome, and onDidCommitTheme atomically on setText and theme switch', async () => {
    const themeA: EditorTheme = { backgroundColor: '#101010', foregroundColor: '#f0f0f0' }
    const themeB: EditorTheme = { backgroundColor: '#202830', foregroundColor: '#d0e0f0' }
    let activeColorKey: string | null = 'theme-a'
    const themeListeners = new Set<() => void>()
    let analyzeCalls = 0

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        analyze: async () => {
          analyzeCalls += 1
          return createEmptySyntaxResult()
        },
        queryRange: async (range: EditorSyntaxRange): Promise<EditorSyntaxResult> => {
          const base = createEmptySyntaxResult({ requestedRanges: [range] })
          if (activeColorKey === null) {
            return {
              ...base,
              colorKey: null,
              theme: null,
              themeId: null,
              tokens: EditorTokenStore.fromTokens([
                { start: 0, end: 5, style: { color: 'var(--editor-syntax-keyword)' } },
              ]),
            }
          }
          const isA = activeColorKey === 'theme-a'
          return {
            ...base,
            colorKey: activeColorKey,
            theme: isA ? themeA : themeB,
            themeId: isA ? 'a' : 'b',
            tokens: EditorTokenStore.fromTokens([
              { start: 0, end: 5, style: { color: isA ? '#ff5555' : '#55ff55' } },
            ]),
          }
        },
      })),
      colorKey: () => activeColorKey,
      onDidChangeTheme: (listener): EditorDisposable => {
        themeListeners.add(listener)
        return { dispose: () => themeListeners.delete(listener) }
      },
    }

    const optionCommits: EditorThemeCommitEvent[] = []
    const methodCommits: EditorThemeCommitEvent[] = []
    const host = document.createElement('div')
    document.body.append(host)
    const editor = createVisibleEditor(host, {
      onDidCommitTheme: (event) => optionCommits.push(event),
      plugins: [
        {
          name: 'simple-themed-syntax',
          activate: (context) => {
            context.registerSyntaxProvider(provider, createEditorSyntaxController)
          },
        },
      ],
    })
    editors.push(editor)
    const sub = editor.onDidCommitTheme((event) => methodCommits.push(event))

    try {
      editor.setText('const value = 42;\n', { languageId: 'typescript' })
      await vi.waitFor(() => expect(optionCommits).toHaveLength(1))
      expect(optionCommits[0]).toEqual({ theme: themeA, colorKey: 'theme-a', themeId: 'a' })
      expect(methodCommits[0]).toEqual(optionCommits[0])
      expect(editor.getState().initialHighlightStatus).toBe('painted')
      expect(analyzeCalls).toBe(1)

      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(optionCommits).toHaveLength(2))
      expect(optionCommits[1]).toEqual({ theme: themeB, colorKey: 'theme-b', themeId: 'b' })
      expect(analyzeCalls).toBe(1)

      // Clear back to editor palette with explicit null.
      activeColorKey = null
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(optionCommits).toHaveLength(3))
      expect(optionCommits[2]).toEqual({ theme: null, colorKey: null, themeId: null })
      expect(analyzeCalls).toBe(1)
    } finally {
      sub.dispose()
      host.remove()
    }
  })
})
