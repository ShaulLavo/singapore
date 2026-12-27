import type { Page } from '@playwright/test'

type StreamProbeWindow = Window & {
  __composerStreamProbe?: { snapshots: string[]; observer: MutationObserver }
}

/** The visible rows of an editor host, top to bottom, joined into one string. */
export async function readOrderedEditorText(page: Page, testId: string): Promise<string> {
  return page.evaluate((id) => {
    const host = document.querySelector(`[data-testid="${id}"]`)
    if (!host) return ''
    const article = host.querySelector('article')
    if (article) return article.textContent ?? ''
    const rows = Array.from(
      host.querySelectorAll<HTMLElement>('.editor-virtualized-content .editor-virtualized-row'),
    )
      .filter(
        (row) =>
          !row.hidden && !row.hasAttribute('aria-hidden') && row.getBoundingClientRect().height > 0,
      )
      .toSorted((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
    return rows.map((row) => row.textContent ?? '').join('')
  }, testId)
}

/**
 * Starts recording every distinct text the Composer's streaming reply editor shows, so a test can
 * check the reply arrived in pieces rather than all at once.
 */
export async function recordComposerStream(page: Page): Promise<void> {
  await page.evaluate(() => {
    const timeline = document.querySelector('[data-testid="demo-composer-timeline"]')
    const snapshots: string[] = []
    const record = () => {
      const host = timeline?.querySelector('[data-testid="demo-composer-stream-editor"]')
      const text = host?.querySelector('article')?.textContent ?? ''
      if (text && snapshots[snapshots.length - 1] !== text) {
        snapshots.push(text)
      }
    }
    const observer = new MutationObserver(record)
    if (timeline) {
      observer.observe(timeline, { childList: true, subtree: true, characterData: true })
    }
    ;(window as StreamProbeWindow).__composerStreamProbe = { snapshots, observer }
  })
}

/** Stops the recording `recordComposerStream` started and returns what it saw. */
export async function takeComposerStreamSnapshots(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const probe = (window as StreamProbeWindow).__composerStreamProbe
    probe?.observer.disconnect()
    return probe?.snapshots ?? []
  })
}
