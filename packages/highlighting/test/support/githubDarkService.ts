import type { VscodeTheme } from '@singapore-editor/core'
import githubDarkTheme from '@shikijs/themes/github-dark'
import { afterEach } from 'vitest'

import { createHighlightingService, type HighlightingService } from '../../src/index'

// Each test's cleanups run in reverse after it, before the page is cleared for the next test.
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
  document.body.replaceChildren()
})

/** Registers `cleanup` to run after the current test. */
export function disposeAfterTest(cleanup: () => Promise<void> | void): void {
  cleanups.push(cleanup)
}

export async function githubDark(): Promise<VscodeTheme> {
  return githubDarkTheme as unknown as VscodeTheme
}

/** A highlighting service that resolves VS Code themes to GitHub Dark, disposed after the test. */
export function githubDarkService(): HighlightingService {
  const created = createHighlightingService({ resolveTheme: () => githubDark() })
  disposeAfterTest(() => created.dispose())
  return created
}
