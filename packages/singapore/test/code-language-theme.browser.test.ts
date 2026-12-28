import { browserPollTimeout } from '../../../scripts/browser-test-timeouts.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import type { VscodeTheme } from '@singapore-editor/core'
import { lineNumbers } from '@singapore-editor/singapore'
import { tsx } from '@singapore-editor/tree-sitter-languages/tsx'

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
})

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function keywordTheme(name: string, keywordColor: string, background: string): VscodeTheme {
  return {
    name,
    type: 'dark',
    colors: { 'editor.background': background, 'editor.foreground': '#e8e8e8' },
    tokenColors: [{ scope: ['keyword', 'storage'], settings: { foreground: keywordColor } }],
  }
}

describe('language plugin theme', () => {
  it('commits wrapper chrome and editor theme atomically across delayed theme switches', async () => {
    const gateB = createDeferred<VscodeTheme>()
    const gateC = createDeferred<VscodeTheme>()
    const delayed = new Map([
      ['theme-b', gateB.promise],
      ['theme-c', gateC.promise],
    ])
    let activeId = 'theme-a'
    const listeners = new Set<() => void>()
    const requests = new Set<string>()
    const switchTheme = async (id: string) => {
      activeId = id
      for (const listener of listeners) listener()
      await expect.poll(() => requests.has(id), { timeout: browserPollTimeout }).toBe(true)
    }
    const themes: Record<string, VscodeTheme> = {
      'theme-a': keywordTheme('theme-a', '#ff2222', '#111111'),
      'theme-b': keywordTheme('theme-b', '#22ff22', '#112211'),
      'theme-c': keywordTheme('theme-c', '#2266ff', '#111133'),
    }

    const pane = document.createElement('div')
    pane.style.cssText = 'width:600px;height:240px;position:relative;'
    document.body.append(pane)
    cleanups.push(() => pane.remove())

    const committed: (string | null)[] = []
    const editor = new Editor(pane, {
      onDidCommitTheme: ({ theme, themeId }) => {
        committed.push(themeId)
        pane.dataset.workbenchTheme = themeId ?? 'none'
        pane.style.setProperty('--wb-code-bg', theme?.backgroundColor ?? '')
      },
      plugins: [
        lineNumbers({ minWidth: 40 }),
        tsx({
          theme: {
            current: () => ({ format: 'vscode', theme: activeId }),
            resolveTheme: async (id) => {
              requests.add(id)
              return delayed.get(id) ?? themes[id]!
            },
            onThemeChanged: (listener) => {
              listeners.add(listener)
              return () => listeners.delete(listener)
            },
          },
        }),
      ],
    })
    cleanups.push(() => editor.dispose())
    editor.setText('export const demo = 1\n')

    await vi.waitFor(
      () => {
        expect(editor.getState().languageId).toBe('tsx')
        expect(editor.getState().initialHighlightStatus).toBe('painted')
        expect(pane.dataset.workbenchTheme).toBe('theme-a')
        expect(pane.style.getPropertyValue('--wb-code-bg')).toBe('#111111')
      },
      { timeout: browserPollTimeout },
    )

    await switchTheme('theme-b')
    await switchTheme('theme-c')
    expect(pane.dataset.workbenchTheme).toBe('theme-a')

    gateC.resolve(themes['theme-c']!)
    await vi.waitFor(
      () => {
        expect(pane.dataset.workbenchTheme).toBe('theme-c')
        expect(pane.style.getPropertyValue('--wb-code-bg')).toBe('#111133')
      },
      { timeout: browserPollTimeout },
    )

    gateB.resolve(themes['theme-b']!)
    await gateB.promise
    await new Promise(requestAnimationFrame)
    expect(pane.dataset.workbenchTheme).toBe('theme-c')
    expect(committed.includes('theme-b')).toBe(false)
  })
})
