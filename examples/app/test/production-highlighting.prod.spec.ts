import { expect, test, type Page } from '@playwright/test'

import {
  readOrderedEditorText,
  recordComposerStream,
  takeComposerStreamSnapshots,
} from './composerStream'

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
    .poll(async () => (await readSharedTokenHighlights(page, containerTestId)).classCount)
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

// The lexical preview can meet the color threshold before the worker even starts.
async function expectHighlightSettled(page: Page, documentId: string): Promise<void> {
  await page.waitForFunction(
    (id) =>
      performance.getEntriesByName('editor.authoritative_highlight_paint', 'mark').some((entry) => {
        const detail = (entry as PerformanceMark).detail as {
          documentId?: string
          status?: string
        } | null
        return detail?.documentId === id && detail.status === 'painted'
      }),
    documentId,
  )
}

test('renders Tree-sitter syntax highlights across App.tsx, Markdown, and Diff in built production bundle with zero warnings/errors', async ({
  page,
}) => {
  const { issues } = collectConsoleAndPageDiagnostics(page)

  await page.goto('/')
  await expect(page.getByTestId('singapore-workbench-demo')).toBeVisible()
  await expect(page.getByTestId('demo-code-editor')).toContainText('buildSnapshotSummary')
  await expectHighlightSettled(page, 'src/App.tsx')
  await expectSyntaxHighlights(page, 'demo-code-editor', 4)

  await openDemoFile(page, 'docs/release-notes.md')
  await expect(page.getByTestId('demo-markdown-editor')).toContainText('Singapore Editor')
  await expectSyntaxHighlights(page, 'demo-markdown-editor', 3)

  await openDemoFile(page, 'diff/avl-refactor.diff.ts')
  await expect(page.getByTestId('demo-diff-editor')).toContainText('insertAvlInOneDescent')
  await expectHighlightSettled(page, 'diff/avl-refactor.diff.ts')
  await expectSyntaxHighlights(page, 'demo-diff-editor', 4)

  expect(issues).toEqual([])
})

test('renders a colored Markdown fence before its grammar arrives', async ({ page, isMobile }) => {
  const grammar = Promise.withResolvers<void>()
  let requested = false
  await page.route('**/tree-sitter-typescript*.wasm*', async (route) => {
    requested = true
    await grammar.promise
    await route.continue()
  })
  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('singapore-workbench-demo')).toBeVisible()
    await openDemoFile(page, 'docs/release-notes.md')
    await page.getByTestId(isMobile ? 'demo-md-preview' : 'demo-md-split').click()
    const code = page.locator('article pre > code[data-language]').first()
    const keyword = code.locator('span').first()
    await expect(keyword).toHaveText('import')
    await expect.poll(() => requested).toBe(true)
    await expect(keyword).toHaveAttribute('style', /var\(--editor-syntax-/)
    const color = await keyword.evaluate((span) => getComputedStyle(span).color)
    expect(color).not.toBe(await code.evaluate((el) => getComputedStyle(el).color))
    grammar.resolve()
    await expect(keyword).not.toHaveAttribute('style', /var\(--editor-syntax-/)
    await expect(keyword).toHaveCSS('color', color)
  } finally {
    grammar.resolve()
  }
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
  await expectHighlightSettled(page, 'src/App.tsx')
  await expectSyntaxHighlights(page, 'demo-code-editor', 4)
  expect(mainChunkRequests).toBeGreaterThanOrEqual(2)
})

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

  // Model a busy worker that takes longer than the entire simulated reply to start.
  // Delay only the first presentation request and let the real worker render it.
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = new Proxy(send, {
      apply(target, worker, args) {
        const payload = args[0]?.payload
        if (payload?.type !== 'markdownPresentation' || payload.input !== 'open')
          return Reflect.apply(target, worker, args)
        Worker.prototype.postMessage = send
        window.setTimeout(() => Reflect.apply(target, worker, args), 800)
      },
    })
  })
  await recordComposerStream(page)

  await page.getByTestId('demo-composer-send').click()
  const streamEditor = page.getByTestId('demo-composer-stream-editor')
  await expect(streamEditor).toHaveCount(1)
  await expect(streamEditor).toHaveAttribute('data-stream-complete', 'true')
  await expect
    .poll(() => readOrderedEditorText(page, 'demo-composer-stream-editor'))
    .toContain('bufferSession.applyEdits([{ from: end, to: end, text: chunk }])')
  await expect
    .poll(() => readOrderedEditorText(page, 'demo-composer-stream-editor'))
    .not.toContain('```')
  const link = streamEditor.getByRole('article').getByRole('link', { name: 'architecture notes' })
  await expect(link).toHaveAttribute(
    'href',
    'https://singapore.shaulavo.dev/docs/concepts/architecture/',
  )

  const snapshots = await takeComposerStreamSnapshots(page)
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
  await expect(streamEditor).toHaveAttribute('data-stream-complete', 'true')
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
