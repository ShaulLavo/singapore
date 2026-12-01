import { expect, test, type Page } from '@playwright/test'

type SharedHighlightSummary = {
  readonly classCount: number
  readonly totalRanges: number
}

function collectConsoleAndPageDiagnostics(page: Page): {
  readonly issues: string[]
} {
  const issues: string[] = []
  page.on('pageerror', (error) => {
    issues.push(`pageerror: ${error.message}`)
  })
  page.on('console', (message) => {
    const type = message.type()
    if (type === 'warning' || type === 'error') {
      issues.push(`console.${type}: ${message.text()}`)
    }
  })
  page.on('response', (response) => {
    if (response.status() >= 400) {
      issues.push(`http ${response.status()}: ${response.url()}`)
    }
  })
  return { issues }
}

async function readSharedTokenHighlights(
  page: Page,
  containerTestId: string,
): Promise<SharedHighlightSummary> {
  return page.evaluate((testId) => {
    const container = document.querySelector(`[data-testid="${testId}"]`)
    const registry = (
      globalThis.CSS as
        | {
            highlights?: Iterable<[string, Iterable<AbstractRange> & { readonly size: number }]>
          }
        | undefined
    )?.highlights
    if (!container || !registry) return { classCount: 0, totalRanges: 0 }

    let classCount = 0
    let totalRanges = 0
    for (const [name, highlight] of registry) {
      if (!name.startsWith('editor-shared-token-') || highlight.size === 0) continue
      const scopedRanges = Array.from(highlight).filter((range) =>
        container.contains(range.startContainer),
      ).length
      if (scopedRanges === 0) continue
      classCount += 1
      totalRanges += scopedRanges
    }
    return { classCount, totalRanges }
  }, containerTestId)
}

async function expectSyntaxHighlights(
  page: Page,
  containerTestId: string,
  minClasses = 3,
): Promise<void> {
  await expect
    .poll(async () => (await readSharedTokenHighlights(page, containerTestId)).classCount, {
      timeout: 20_000,
    })
    .toBeGreaterThanOrEqual(minClasses)
  const summary = await readSharedTokenHighlights(page, containerTestId)
  expect(summary.totalRanges).toBeGreaterThan(minClasses)
}

async function openDemoFile(page: Page, filePath: string): Promise<void> {
  const tab = page.getByTestId(`demo-tab-${filePath}`)
  if (await tab.isVisible()) {
    await tab.click()
    return
  }
  await page.getByTestId('mobile-pane-explorer').click()
  await page.getByTestId(`wb-tree-row-${filePath}`).click()
}

test('renders Tree-sitter syntax highlights across App.tsx, Markdown, and Diff in built production bundle with zero warnings/errors', async ({
  page,
}) => {
  const { issues } = collectConsoleAndPageDiagnostics(page)

  await page.goto('/')
  await expect(page.getByTestId('singapore-workbench-demo')).toBeVisible()
  await expect(page.getByTestId('demo-code-editor')).toContainText('buildSnapshotSummary')
  await expectSyntaxHighlights(page, 'demo-code-editor', 4)

  await openDemoFile(page, 'docs/release-notes.md')
  await expect(page.getByTestId('demo-markdown-editor')).toContainText('Singapore Editor')
  await expectSyntaxHighlights(page, 'demo-markdown-editor', 3)

  await openDemoFile(page, 'diff/avl-refactor.diff.ts')
  await expect(page.getByTestId('demo-diff-editor')).toContainText('insertAvlInOneDescent')
  await expectSyntaxHighlights(page, 'demo-diff-editor', 4)

  expect(issues).toEqual([])
})

test('recovers Tree-sitter highlighting after a transient 503 on the worker implementation chunk', async ({
  page,
}) => {
  let failedOnce = false
  let mainChunkRequests = 0
  await page.route('**/assets/treeSitterWorkerMain-*.js', async (route) => {
    mainChunkRequests += 1
    if (!failedOnce) {
      failedOnce = true
      await route.fulfill({ status: 503, contentType: 'text/plain', body: 'Temporary failure' })
      return
    }
    await route.continue()
  })

  await page.goto('/')
  await expect(page.getByTestId('singapore-workbench-demo')).toBeVisible()
  await expect(page.getByTestId('demo-code-editor')).toContainText('buildSnapshotSummary')
  await expectSyntaxHighlights(page, 'demo-code-editor', 4)
  expect(mainChunkRequests).toBeGreaterThanOrEqual(2)
})

async function readOrderedEditorText(page: Page, testId: string): Promise<string> {
  return page.evaluate((id) => {
    const host = document.querySelector(`[data-testid="${id}"]`)
    if (!host) return ''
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

test('streams Composer Markdown replies to completion and preserves archived reply formatting in production bundle', async ({
  page,
}) => {
  const { issues } = collectConsoleAndPageDiagnostics(page)

  await page.goto('/')
  await expect(page.getByTestId('singapore-workbench-demo')).toBeVisible()
  await openDemoFile(page, 'composer/prompt.md')

  const composer = page.getByTestId('wb-markdown-composer')
  await expect(composer).toBeVisible()
  await expect(composer.locator('[data-wb-mention-chip]')).toHaveCount(2)

  await page.evaluate(() => {
    const timeline = document.querySelector('[data-testid="demo-composer-timeline"]')
    const snapshots: string[] = []
    const record = () => {
      const host = timeline?.querySelector('[data-testid="demo-composer-stream-editor"]')
      const text = host?.textContent ?? ''
      if (text && snapshots[snapshots.length - 1] !== text) {
        snapshots.push(text)
      }
    }
    const observer = new MutationObserver(record)
    if (timeline) {
      observer.observe(timeline, { childList: true, subtree: true, characterData: true })
    }
    ;(
      window as unknown as {
        __prodStreamProbe?: { snapshots: string[]; observer: MutationObserver }
      }
    ).__prodStreamProbe = { snapshots, observer }
  })

  await page.getByTestId('demo-composer-send').click()
  const streamEditor = page.getByTestId('demo-composer-stream-editor')
  await expect(streamEditor).toHaveCount(1)
  await expect(streamEditor).toHaveAttribute('data-stream-complete', 'true', { timeout: 15_000 })
  await expect
    .poll(() => readOrderedEditorText(page, 'demo-composer-stream-editor'), { timeout: 15_000 })
    .toContain('bufferSession.applyEdits([{ from: end, to: end, text: chunk }])')
  await expect
    .poll(() => readOrderedEditorText(page, 'demo-composer-stream-editor'), { timeout: 15_000 })
    .not.toContain('```')
  await expect(streamEditor.locator('a.editor-markdown-link')).toContainText('architecture notes')

  const snapshots = await page.evaluate(() => {
    const probe = (
      window as unknown as {
        __prodStreamProbe?: { snapshots: string[]; observer: MutationObserver }
      }
    ).__prodStreamProbe
    probe?.observer.disconnect()
    return probe?.snapshots ?? []
  })
  expect(
    snapshots.some(
      (snapshot) => snapshot.includes('Linked 2') && !snapshot.includes('bufferSession.applyEdits'),
    ),
  ).toBe(true)

  // Submit a second prompt with a 4-space-indented fence via Send and verify the previous reply stays formatted.
  await composer.locator('.editor-virtualized').click()
  await page.keyboard.insertText('    ```\n@src/App.tsx and ignore `@bench/100k-lines.ts`\n```')
  await page.getByTestId('demo-composer-send').click()

  await expect(streamEditor).toHaveCount(1)
  await expect(streamEditor).toHaveAttribute('data-stream-complete', 'true', { timeout: 15_000 })
  await expect(streamEditor).toContainText('Linked 1 workspace file')

  const archivedReply = page
    .getByTestId('demo-composer-timeline')
    .locator('.demo-composer-msg[data-role="assistant"]')
    .nth(1)
  await expect(archivedReply.locator('h3')).toContainText('Linked 2 workspace files')
  await expect(archivedReply.locator('a.demo-composer-static-link')).toHaveAttribute(
    'href',
    'https://singapore.shaulavo.dev/docs/concepts/architecture/',
  )
  await expect(archivedReply).not.toContainText('###')

  expect(issues).toEqual([])
})
