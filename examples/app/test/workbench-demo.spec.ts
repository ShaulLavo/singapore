import { expect, test, type Page } from '@playwright/test'

import {
  readOrderedEditorText,
  recordComposerStream,
  takeComposerStreamSnapshots,
} from './composerStream'

function collectRuntimeErrors(page: Page): {
  readonly errors: string[]
  readonly externalGitHubCalls: string[]
} {
  const errors: string[] = []
  const externalGitHubCalls: string[] = []

  page.on('pageerror', (error) => {
    errors.push(`pageerror: ${error.message}`)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(`console.error: ${message.text()}`)
    }
  })
  page.on('response', (response) => {
    if (response.status() >= 400) {
      errors.push(`http ${response.status()}: ${response.url()}`)
    }
  })
  page.on('request', (request) => {
    const url = request.url()
    if (url.includes('api.github.com') || url.includes('raw.githubusercontent.com')) {
      externalGitHubCalls.push(url)
    }
  })

  return { errors, externalGitHubCalls }
}

async function tokenHighlightCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const registry = (
      globalThis.CSS as { highlights?: Iterable<[string, { readonly size: number }]> } | undefined
    )?.highlights
    if (!registry) return 0
    let count = 0
    for (const [name, highlight] of registry) {
      if (!name.includes('-token-') && !name.includes('highlight')) continue
      count += highlight.size
    }
    return count
  })
}

// Sample the follower until both panes reach the same end of their scroll tracks.
function scrollToEdge(page: Page, side: 'source' | 'preview') {
  return page.evaluate(async (side) => {
    const source = document.querySelector<HTMLElement>(
      '[data-testid="demo-markdown-editor"] .editor-virtualized',
    )!
    const preview = document.querySelector<HTMLElement>(
      '[data-testid="demo-markdown-preview"] .editor-markdown-preview',
    )!
    const down = side === 'source'
    const leader = down ? source : preview
    const follower = down ? preview : source
    const edge = (port: HTMLElement) => (down ? port.scrollHeight - port.clientHeight : 0)
    const steps = new Set<number>([follower.scrollTop])
    leader.scrollTop = edge(leader)
    const deadline = performance.now() + 2000
    while (follower.scrollTop !== edge(follower) && performance.now() < deadline) {
      await new Promise(requestAnimationFrame)
      steps.add(follower.scrollTop)
    }
    return {
      steps: steps.size - 1,
      aligned: leader.scrollTop === edge(leader) && follower.scrollTop === edge(follower),
    }
  }, side)
}

test.describe('Singapore Workbench live showcase (desktop)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('loads all 6 Singapore showcases, themes, split panes, and command palette cleanly', async ({
    page,
  }) => {
    const { errors, externalGitHubCalls } = collectRuntimeErrors(page)

    await page.goto('/')
    await expect(page.getByTestId('singapore-workbench-demo')).toBeVisible()
    await expect(page.getByTestId('demo-code-editor')).toContainText('buildSnapshotSummary')
    await expect(page.getByTestId('demo-status-file')).toHaveText('src/App.tsx')

    // Tree-sitter highlighting + TypeScript LSP diagnostics arrive locally with zero GitHub calls.
    await expect.poll(() => tokenHighlightCount(page)).toBeGreaterThan(0)
    await expect(page.getByTestId('demo-status-ts')).toContainText('1 error')
    expect(externalGitHubCalls).toEqual([])

    // Real typing inside code editor works.
    await page.locator('[data-testid="demo-code-editor"] .editor-virtualized').click({
      position: { x: 180, y: 12 },
    })
    await expect(
      page.locator('[data-testid="demo-code-editor"] .editor-virtualized-input'),
    ).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type(' // typed')
    await expect(page.getByTestId('demo-code-editor')).toContainText('// typed')

    // Live VS Code theme switcher updates both Workbench chrome and Singapore editor surfaces.
    const darkBg = await page.evaluate(() =>
      getComputedStyle(document.querySelector('.demo-shell')!).getPropertyValue('--wb-bg').trim(),
    )
    await page.getByTestId('demo-theme-select').selectOption('github-light')
    await expect(page.getByTestId('singapore-workbench-demo')).toHaveAttribute(
      'data-demo-theme',
      'github-light',
    )
    const lightBg = await page.evaluate(() =>
      getComputedStyle(document.querySelector('.demo-shell')!).getPropertyValue('--wb-bg').trim(),
    )
    expect(lightBg).not.toBe(darkBg)
    await page.getByTestId('demo-theme-select').selectOption('gruvbox-dark')
    await expect(page.getByTestId('demo-status-theme')).toHaveText('Gruvbox Dark')
    await page.getByTestId('demo-toggle-scheme').click()
    await expect(page.getByTestId('singapore-workbench-demo')).toHaveAttribute(
      'data-wb-color-scheme',
      'light',
    )
    await page.getByTestId('demo-theme-select').selectOption('github-dark')

    // Split panes open and close cleanly.
    await page.getByTestId('demo-split-pane').click()
    await expect(page.getByTestId('demo-editor-group-secondary')).toBeVisible()
    await page.getByTestId('demo-close-split').click()
    await expect(page.getByTestId('demo-editor-group-secondary')).toHaveCount(0)
    await expect(page.getByTestId('demo-code-editor')).toContainText('// typed')

    // Command palette opens and navigates to Markdown showcase.
    await page.getByTestId('demo-open-palette').click()
    await expect(page.getByTestId('wb-command-palette')).toBeVisible()
    await page.getByTestId('wb-command-palette-input').fill('release-notes')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('demo-markdown-editor')).toContainText('Singapore Editor')
    await page.getByTestId('demo-md-visual').click()
    const heading = page
      .getByTestId('demo-markdown-editor')
      .locator('[data-editor-virtual-row="0"]')
    await expect(heading).toHaveText('Singapore Editor — Live Markdown')
    await page.getByTestId('demo-md-preview').click()
    await expect(page.locator('[data-demo-pane="markdown"]')).toHaveAttribute(
      'data-markdown-mode',
      'preview',
    )
    await expect(page.getByTestId('demo-markdown-editor').locator('article h1')).toContainText(
      'Singapore Editor',
    )
    await page.getByTestId('demo-md-source').click()
    await expect(page.locator('[data-demo-pane="markdown"]')).toHaveAttribute(
      'data-markdown-mode',
      'source',
    )
    await expect(heading).toHaveText('# Singapore Editor — Live Markdown')
    await page.getByTestId('demo-md-reveal').click()

    // Editable Diff showcase: switch split/unified and edit live.
    await page.getByTestId('demo-tab-diff/avl-refactor.diff.ts').click()
    await expect(page.getByTestId('demo-diff-editor')).toContainText('insertAvlInOneDescent')
    await page.getByTestId('demo-diff-unified').click()
    await expect(page.locator('[data-demo-pane="diff"]')).toHaveAttribute(
      'data-diff-mode',
      'unified',
    )
    await page.getByTestId('demo-diff-split').click()
    await expect(page.locator('[data-demo-pane="diff"]')).toHaveAttribute('data-diff-mode', 'split')

    // Rich Composer showcase: submit a prompt with @file mentions.
    await page.getByTestId('demo-tab-composer/prompt.md').click()
    await expect(page.getByTestId('wb-markdown-composer')).toBeVisible()
    await page.getByTestId('demo-composer-send').click()
    await expect(page.getByTestId('demo-composer-timeline')).toContainText(
      'Linked 2 workspace files',
    )

    // Large-file 100k-line benchmark opens and jumps cleanly.
    await page.getByTestId('demo-tab-bench/100k-lines.ts').click()
    await expect(page.getByTestId('demo-large-metric')).toContainText('100,000 lines')
    await page.getByTestId('demo-jump-50000').click()
    await expect(page.getByTestId('demo-status-cursor')).toContainText('Ln 50000')
    await page.getByTestId('demo-jump-100000').click()
    await expect(page.getByTestId('demo-status-cursor')).toContainText('Ln 100000')

    // Live 2-pane local collaboration syncs Peer A and Peer B.
    await page.getByTestId('demo-tab-collab/live-peers.ts').click()
    await expect(page.getByTestId('demo-collab-peer-a')).toContainText('PeerEditSession')
    await expect(page.getByTestId('demo-collab-peer-b')).toContainText('PeerEditSession')
    await page.getByTestId('demo-collab-concurrent').click()
    await expect(page.getByTestId('demo-collab-peer-a')).toContainText('Bob synced concurrently')
    await expect(page.getByTestId('demo-collab-peer-b')).toContainText('Alice synced concurrently')

    expect(errors).toEqual([])
    expect(externalGitHubCalls).toEqual([])
  })

  test('resizes the editor split independently and restores its width after closing', async ({
    page,
  }) => {
    await page.goto('/')
    const primary = page.getByTestId('demo-editor-group-primary')
    const secondary = page.getByTestId('demo-editor-group-secondary')
    const split = page.getByTestId('demo-split-pane')
    const divider = page.getByRole('separator', { name: 'Resize split editor' })
    const width = () => secondary.evaluate((element) => element.clientWidth)

    await split.click()
    await expect(secondary).toBeVisible()
    const before = await width()
    const left = await primary.evaluate((element) => element.clientWidth)
    const handle = await divider.boundingBox()
    if (!handle) throw new Error('Missing editor splitter')
    const x = handle.x + handle.width / 2
    const y = handle.y + handle.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 120, y, { steps: 5 })
    await expect.poll(width).toBe(before + 120)
    await page.mouse.up()
    await expect.poll(() => primary.evaluate((element) => element.clientWidth)).toBe(left - 120)

    await divider.press('ArrowRight')
    await expect.poll(width).toBeLessThan(before + 120)
    const resized = await width()
    await divider.press('Enter')
    await expect(secondary).toHaveCount(0)
    await expect(divider).toHaveCount(0)
    await split.click()
    await expect.poll(width).toBe(resized)
  })

  test('keeps split buffers in sync, scopes jumps, retains 100k edits, supports tab keyboard nav, and routes mobile resize cleanly', async ({
    page,
  }) => {
    const { errors, externalGitHubCalls } = collectRuntimeErrors(page)

    await page.goto('/')
    await expect(page.getByTestId('demo-code-editor')).toContainText('buildSnapshotSummary')

    // 1. Keyboard tab navigation and tabpanel association.
    const primaryGroup = page.getByTestId('demo-editor-group-primary')
    const appTabBtn = primaryGroup.getByTestId('demo-tab-src/App.tsx').locator('button[role="tab"]')
    const releaseTabBtn = primaryGroup
      .getByTestId('demo-tab-docs/release-notes.md')
      .locator('button[role="tab"]')
    const panel = primaryGroup.locator('[role="tabpanel"]')
    const panelId = await panel.getAttribute('id')
    expect(panelId).toBeTruthy()
    await expect(appTabBtn).toHaveAttribute('aria-controls', panelId!)
    const appTabId = await appTabBtn.getAttribute('id')
    await expect(panel).toHaveAttribute('aria-labelledby', appTabId!)

    await appTabBtn.focus()
    await page.keyboard.press('ArrowRight')
    await expect(releaseTabBtn).toBeFocused()
    await expect(releaseTabBtn).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowLeft')
    await expect(appTabBtn).toBeFocused()
    await expect(appTabBtn).toHaveAttribute('aria-selected', 'true')

    // 2. Split pane sharing the same file stays live-synced across both panes.
    await page.getByTestId('demo-split-pane').click()
    const secondaryGroup = page.getByTestId('demo-editor-group-secondary')
    await expect(secondaryGroup).toBeVisible()
    // Secondary group is active; open src/App.tsx in secondary pane too.
    await page.getByTestId('wb-tree-row-src/App.tsx').click()
    await expect(secondaryGroup.getByTestId('demo-code-editor')).toContainText(
      'buildSnapshotSummary',
    )

    // Type in primary pane -> secondary pane receives it live.
    await primaryGroup.locator('.editor-virtualized').click({ position: { x: 180, y: 12 } })
    await page.keyboard.press('Home')
    await page.keyboard.type('// primary-sync ')
    await expect(secondaryGroup.getByTestId('demo-code-editor')).toContainText('// primary-sync ')

    // Type in secondary pane -> primary pane receives it live, keeping both edits.
    await secondaryGroup.locator('.editor-virtualized').click({ position: { x: 180, y: 12 } })
    await page.keyboard.press('End')
    await page.keyboard.type(' /* secondary-sync */')
    await expect(primaryGroup.getByTestId('demo-code-editor')).toContainText('// primary-sync ')
    await expect(primaryGroup.getByTestId('demo-code-editor')).toContainText('/* secondary-sync */')

    // 3. Resizing to mobile while secondary pane is active routes file opens to the visible pane.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByTestId('singapore-workbench-demo')).toHaveAttribute(
      'data-wb-shell',
      'phone',
    )
    await page.getByTestId('mobile-pane-explorer').click()
    await page.getByTestId('wb-tree-row-diff/avl-refactor.diff.ts').click()
    await expect(page.getByTestId('demo-status-file')).toHaveText('diff/avl-refactor.diff.ts')
    await expect(page.getByTestId('demo-diff-editor')).toBeVisible()

    // Restore desktop viewport and close split pane.
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByTestId('demo-close-split').click()

    // 4. 100k-line benchmark retains edits across tab switches and never replays jumps into App.tsx.
    await page.getByTestId('wb-tree-row-bench/100k-lines.ts').click()
    await expect(page.getByTestId('demo-large-metric')).toContainText('100,000 lines')
    await page.locator('.editor-virtualized').click({ position: { x: 180, y: 12 } })
    await page.keyboard.press('Home')
    await page.keyboard.type('// bench-retained ')
    await page.getByTestId('demo-jump-50000').click()
    await expect(page.getByTestId('demo-status-cursor')).toContainText('Ln 50000,')

    // Switch back to src/App.tsx: cursor stays at line 1 (jump does not replay).
    await primaryGroup.getByTestId('demo-tab-src/App.tsx').click()
    await expect(page.getByTestId('demo-status-cursor')).toContainText('Ln 1,')

    // Switch back to bench/100k-lines.ts and jump to line 1: edit is still there.
    await primaryGroup.getByTestId('demo-tab-bench/100k-lines.ts').click()
    await page.getByTestId('demo-jump-1').click()
    await expect(page.getByTestId('demo-code-editor')).toContainText('// bench-retained ')

    // 5. TS diagnostics stay scoped per group when closing a split pane.
    await primaryGroup.getByTestId('demo-tab-src/App.tsx').click()
    await expect(page.getByTestId('demo-status-ts')).toHaveAttribute('data-has-errors', 'true')
    const primaryTsLabel = await page.getByTestId('demo-status-ts').textContent()
    expect(primaryTsLabel).toContain('error')
    await page.getByTestId('demo-split-pane').click()
    await page.getByTestId('wb-tree-row-src/pieceTable.ts').click()
    await expect(page.getByTestId('demo-status-ts')).toContainText('0 issues')
    await page.getByTestId('demo-close-split').click()
    await expect(page.getByTestId('demo-status-file')).toHaveText('src/App.tsx')
    await expect(page.getByTestId('demo-status-ts')).toHaveText(primaryTsLabel!)

    // 6. Singleton showcases (composer and collab) cannot be duplicated across split panes,
    // and closing a singleton tab lets the command palette reopen it cleanly.
    await primaryGroup.getByTestId('demo-tab-composer/prompt.md').click()
    await expect(page.locator('[data-demo-pane="composer"]')).toHaveCount(1)
    await page.getByTestId('demo-split-pane').click()
    await page.getByTestId('wb-tree-row-composer/prompt.md').click()
    await expect(page.locator('[data-demo-pane="composer"]')).toHaveCount(1)
    await expect(primaryGroup).toHaveAttribute('data-active-group', 'true')
    // Focus secondary, close primary's Composer tab, then reopen via command palette.
    await secondaryGroup.click({ position: { x: 20, y: 12 } })
    await primaryGroup.getByTestId('demo-tab-composer/prompt.md').locator('.wb-tab-close').click()
    await expect(page.locator('[data-demo-pane="composer"]')).toHaveCount(0)
    await page.getByTestId('demo-open-palette').click()
    await page.getByRole('combobox').fill('prompt.md')
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-demo-pane="composer"]')).toHaveCount(1)
    await page.getByTestId('demo-close-split').click()

    // 7. Resetting diff clears undo history so Undo cannot restore discarded edits.
    await primaryGroup.getByTestId('demo-tab-diff/avl-refactor.diff.ts').click()
    await page.getByTestId('demo-diff-unified').click()
    const diffTextbox = page.getByRole('textbox', {
      name: 'Editable diff: diff/avl-refactor.diff.ts',
    })
    await page.locator('.editor-diff-row-addition').first().click()
    await page.keyboard.type('DISCARD_ONE')
    await page.keyboard.press('Enter')
    await page.keyboard.type('DISCARD_TWO')
    await expect(diffTextbox).toHaveValue(/DISCARD_ONE/)
    await expect(diffTextbox).toHaveValue(/DISCARD_TWO/)
    await page.getByTestId('demo-diff-reset').click()
    await expect(diffTextbox).not.toHaveValue(/DISCARD_ONE/)
    await expect(diffTextbox).not.toHaveValue(/DISCARD_TWO/)
    await page.locator('.editor-diff-row-addition').first().click()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(diffTextbox).not.toHaveValue(/DISCARD_ONE/)
    await expect(diffTextbox).not.toHaveValue(/DISCARD_TWO/)

    expect(errors).toEqual([])
    expect(externalGitHubCalls).toEqual([])
  })

  test('edits one shared buffer and prints only its Markdown preview', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('demo-tab-docs/release-notes.md').click()
    await page.getByTestId('demo-md-split').click()
    const source = page.getByTestId('demo-markdown-editor')
    const right = page.getByTestId('demo-markdown-preview')
    await expect(right.locator('article h1')).toContainText('Singapore Editor')
    await source.locator('.editor-virtualized').click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home')
    await page.keyboard.press('Home')
    await page.keyboard.insertText('New preview paragraph\n\n')
    await expect(right.locator('article')).toContainText('New preview paragraph')
    await expect(source.locator('.editor-virtualized-input')).toBeFocused()
    await page.emulateMedia({ media: 'print' })
    await expect(source).toBeHidden()
    await expect(right.locator('article')).toBeVisible()
    await page.emulateMedia({ media: 'screen' })
    await page.getByTestId('demo-md-source').click()
    await expect(right).toHaveCount(0)
    await expect(source).toContainText('New preview paragraph')
  })

  test('syncs scrolling in either direction without moving focus or bouncing back', async ({
    page,
  }) => {
    await page.goto('/')
    await page.getByTestId('demo-tab-docs/release-notes.md').click()
    await page.getByTestId('demo-md-split').click()
    const source = page.getByTestId('demo-markdown-editor').locator('.editor-virtualized')
    const preview = page.getByTestId('demo-markdown-preview').locator('.editor-markdown-preview')
    const sync = page.getByRole('checkbox', { name: 'Sync scrolling' })
    await expect(preview.locator('article h1')).toBeVisible()
    await source.click()
    await page.keyboard.press('ControlOrMeta+a')
    const sections = Array.from({ length: 60 }, (_, i) => '## Section ' + i + '\n\nLine ' + i)
    await page.keyboard.insertText(sections.join('\n\n'))
    await expect(preview.locator('h2')).toHaveCount(60)
    const scroll = (port: typeof source, top: number) =>
      port.evaluate((el, y) => {
        el.scrollTop = y
      }, top)
    const position = (port: typeof source) => port.evaluate((el) => el.scrollTop)
    await scroll(source, 0)
    await expect.poll(() => position(preview)).toBe(0)
    for (const side of ['source', 'preview'] as const) {
      const result = await scrollToEdge(page, side)
      expect(result.aligned).toBe(true)
      expect(result.steps).toBeGreaterThan(2)
    }
    const duringGesture = await preview.evaluate(async (port) => {
      const writer = document.querySelector<HTMLElement>(
        '[data-testid="demo-markdown-editor"] .editor-virtualized',
      )!
      for (let i = 1; i <= 8; i++) {
        port.scrollTop = i * 200
        await new Promise(requestAnimationFrame)
      }
      return writer.scrollTop
    })
    expect(duringGesture).toBeGreaterThan(0)
    await expect.poll(() => position(source), { timeout: 4000 }).toBeGreaterThan(600)
    await expect(source.locator('.editor-virtualized-input')).toBeFocused()
    await scroll(source, 400)
    await expect.poll(() => position(preview)).toBeLessThan(1000)
    await expect.poll(() => position(source)).toBe(400)
    await sync.uncheck()
    await scroll(preview, 2200)
    await scroll(source, 1200)
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    )
    expect(await position(preview)).toBe(2200)
    expect(await position(source)).toBe(1200)
    await sync.check()
    await expect.poll(() => position(preview)).not.toBe(2200)
    await scroll(preview, 0)
    await expect.poll(() => position(source)).toBe(0)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const sectionTop = await preview.evaluate((port) => {
      const heading = port.querySelectorAll('h2')[15]!
      return heading.getBoundingClientRect().top - port.getBoundingClientRect().top
    })
    await scroll(preview, sectionTop)
    // Each section takes four source lines at the desktop line height.
    await expect.poll(() => position(source)).toBeCloseTo(15 * 4 * 26, -1)
    const previewEnd = await preview.evaluate((el) => el.scrollHeight - el.clientHeight)
    await scroll(preview, previewEnd)
    const lastLine = source.locator('.editor-virtualized-row').filter({ hasText: 'Line 59' })
    await expect(lastLine).toBeInViewport()
    const sourceEnd = await position(source)
    const gap = await lastLine.evaluate((row) => {
      const viewport = row.closest('.editor-virtualized-viewport')!
      return viewport.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom
    })
    expect(Math.abs(gap)).toBeLessThan(1)
    await scroll(preview, 0)
    await expect.poll(() => position(source)).toBe(0)
    await scroll(source, sourceEnd)
    await expect.poll(() => position(preview)).toBe(previewEnd)
    await scroll(source, 0)
    await expect.poll(() => position(preview)).toBe(0)
    for (const side of ['source', 'preview'] as const) {
      expect(await scrollToEdge(page, side)).toEqual({ aligned: true, steps: 1 })
    }
  })

  test('prints a multi-page Markdown article through its final footnote', async ({
    page,
  }, testInfo) => {
    await page.goto('/')
    await page.getByTestId('demo-tab-docs/release-notes.md').click()
    await page.getByTestId('demo-md-split').click()
    const source = page.getByTestId('demo-markdown-editor')
    const right = page.getByTestId('demo-markdown-preview')
    await expect(right.locator('article h1')).toBeVisible({ timeout: 5000 })
    expect((await right.boundingBox())!.width).toBeGreaterThan(320)
    await page.screenshot({ path: testInfo.outputPath('split.png') })
    await source.locator('.editor-virtualized').click()
    await page.keyboard.press('ControlOrMeta+a')
    const paragraphs = Array.from(
      { length: 80 },
      (_, i) => 'Paragraph ' + (i + 1) + ' for the complete printed article.',
    )
    const text = ['# First printed heading']
      .concat(paragraphs, [
        '|Left column|Right column|\n|---|---|\n|Text|' + 'long'.repeat(28) + '|',
        'Last printed paragraph[^note]',
        '[^note]: Final printed footnote',
      ])
      .join('\n\n')
    await page.keyboard.insertText(text)
    const article = right.locator('[data-ready] article')
    await expect(article.locator('h1')).toHaveText('First printed heading')
    await expect(article.locator('ol')).toContainText('Final printed footnote')
    await source.locator('.editor-virtualized').evaluate((el) => {
      el.scrollTop = 0
    })
    await expect
      .poll(() => right.locator('.editor-markdown-preview').evaluate((el) => el.scrollTop))
      .toBeLessThan(60)
    await source.locator('.editor-virtualized').evaluate((el) => {
      el.scrollTop = 950
    })
    await expect
      .poll(() => right.locator('.editor-markdown-preview').evaluate((el) => el.scrollTop))
      .toBeGreaterThan(100)
    const pdf = await page.pdf({ path: testInfo.outputPath('preview.pdf'), format: 'A4' })
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length).toBeGreaterThan(1)
  })

  test('renders rich inline Markdown and streams Composer replies in Preview', async ({ page }) => {
    const { errors, externalGitHubCalls } = collectRuntimeErrors(page)

    await page.goto('/')
    await expect(page.getByTestId('singapore-workbench-demo')).toBeVisible()

    // 1. Markdown showcase renders strikethrough, bold+italic, formatted links, and GFM table cells.
    await page.getByTestId('demo-tab-docs/release-notes.md').click()
    const mdEditor = page.getByTestId('demo-markdown-editor').locator('.editor-virtualized-content')
    await expect(
      mdEditor.locator('[data-editor-inline-run].editor-markdown-strikethrough'),
    ).toContainText('mutable line arrays')
    const boldItalic = mdEditor.locator(
      '[data-editor-inline-run].editor-markdown-strong.editor-markdown-emphasis',
    )
    await expect
      .poll(async () => (await boldItalic.allTextContents()).join(''))
      .toContain('zero-copy structural sharing')
    await expect(mdEditor.locator('a.editor-markdown-link .editor-markdown-strong')).toContainText(
      'architecture notes',
    )
    await expect(mdEditor.locator('a.editor-markdown-link .editor-markdown-code')).toContainText(
      'inlineMap.ts',
    )
    await expect(
      mdEditor.locator('a.editor-markdown-link', { hasText: 'inlineMap.ts' }),
    ).toHaveAttribute(
      'href',
      'https://github.com/ShaulLavo/singapore/blob/main/packages/editor/src/text/inlineMap.ts',
    )
    await expect(
      mdEditor.locator('[data-editor-inline-run].editor-markdown-code-table').first(),
    ).toContainText('@singapore-editor/core')

    // 2. Formatted editing modes keep @file chips. Source shows their raw text.
    await page.getByTestId('demo-tab-composer/prompt.md').click()
    const composer = page.getByTestId('wb-markdown-composer')
    const composerContent = composer.locator('.editor-virtualized-content')
    await expect(composer).toBeVisible()
    await expect(composerContent.locator('[data-wb-mention-chip]')).toHaveCount(2)
    await expect(
      composerContent.locator('[data-editor-inline-run].editor-markdown-strikethrough'),
    ).toContainText('draft')
    await expect(
      composerContent.locator('[data-editor-inline-run].editor-markdown-code'),
    ).toContainText('inlineMap.ts')

    const modes = page.getByRole('group', { name: 'Composer markdown presentation' })
    await expect(modes.getByRole('button')).toHaveText(['Reveal', 'Visual', 'Source'])
    await page.getByTestId('demo-composer-visual').click()
    await expect(composer).toHaveAttribute('data-presentation', 'visual')
    await expect(composerContent.locator('[data-wb-mention-chip]')).toHaveCount(2)

    await page.getByTestId('demo-composer-source').click()
    await expect(page.locator('[data-demo-pane="composer"]')).toHaveAttribute(
      'data-composer-mode',
      'source',
    )
    await expect(composerContent.locator('[data-wb-mention-chip]')).toHaveCount(0)

    await page.getByTestId('demo-composer-reveal').click()
    await expect(composerContent.locator('[data-wb-mention-chip]')).toHaveCount(2)

    // 3. Send button extracts mentions via findMentionRanges and streams a preview-mode Markdown reply
    // incrementally (verifying a partial intermediate state before the final chunks arrive).
    await recordComposerStream(page)

    await page.getByTestId('demo-composer-send').click()
    const streamEditor = page.getByTestId('demo-composer-stream-editor')
    await expect(streamEditor).toHaveCount(1)
    const article = streamEditor.locator('article')
    await expect(article.locator('h3')).toContainText('Linked 2 workspace files')
    await expect(article.locator('strong').last()).toContainText('inline Markdown')
    await expect(article.locator('em')).toContainText('shared')
    await expect(article.locator('del')).toContainText('static HTML')
    await expect(article.locator('a')).toContainText('architecture notes')
    await expect(streamEditor).toHaveAttribute('data-stream-complete', 'true')
    await expect
      .poll(() => readOrderedEditorText(page, 'demo-composer-stream-editor'))
      .toContain('bufferSession.applyEdits([{ from: end, to: end, text: chunk }])')
    await expect
      .poll(() => readOrderedEditorText(page, 'demo-composer-stream-editor'))
      .not.toContain('```')

    const observedStreamSnapshots = await takeComposerStreamSnapshots(page)
    const sawPartialBeforeComplete = observedStreamSnapshots.some(
      (snapshot) => snapshot.includes('Linked 2') && !snapshot.includes('bufferSession.applyEdits'),
    )
    expect(sawPartialBeforeComplete).toBe(true)

    const firstReplyChips = page
      .getByTestId('demo-composer-timeline')
      .locator('.demo-composer-msg[data-role="assistant"]')
      .last()
      .locator('.demo-chip-link')
    await expect(firstReplyChips).toHaveText(['@src/App.tsx', '@diff/avl-refactor.diff.ts'])

    // 4. Enter submit matches Send button mention extraction (ignores mentions inside inline code,
    // preserves 4-space leading indentation on fence-like lines) and keeps at most one live
    // streaming editor while older replies stay formatted with working links.
    const indentedFencePrompt = '    ```\n@src/App.tsx and ignore `@bench/100k-lines.ts`\n```'
    await composer.locator('.editor-virtualized').click()
    await page.keyboard.insertText(indentedFencePrompt)
    await page.keyboard.press('Enter')

    await expect(streamEditor).toHaveCount(1)
    await expect(streamEditor).toContainText('Linked 1 workspace file')
    const secondReplyChips = page
      .getByTestId('demo-composer-timeline')
      .locator('.demo-composer-msg[data-role="assistant"]')
      .last()
      .locator('.demo-chip-link')
    await expect(secondReplyChips).toHaveText(['@src/App.tsx'])

    // Verify the collapsed first reply kept its formatted heading, spans, link, and code block.
    const collapsedFirstReply = page
      .getByTestId('demo-composer-timeline')
      .locator('.demo-composer-msg[data-role="assistant"]')
      .nth(1)
    await expect(collapsedFirstReply.locator('h3')).toContainText('Linked 2 workspace files')
    await expect(collapsedFirstReply.locator('strong').nth(1)).toHaveText('inline Markdown')
    await expect(collapsedFirstReply.locator('em')).toHaveText('shared')
    await expect(collapsedFirstReply.locator('del')).toHaveText('static HTML')
    await expect(collapsedFirstReply.locator('a.demo-composer-static-link')).toHaveAttribute(
      'href',
      'https://singapore.shaulavo.dev/docs/concepts/architecture/',
    )
    await expect(collapsedFirstReply.locator('pre code')).toContainText('bufferSession.applyEdits')
    await expect(collapsedFirstReply).not.toContainText('###')
    await expect(collapsedFirstReply).not.toContainText('**inline Markdown**')

    // Verify Send button extracts the exact same mention on the exact same 4-space-indented fence input.
    await composer.locator('.editor-virtualized').click()
    await page.keyboard.insertText(indentedFencePrompt)
    await page.getByTestId('demo-composer-send').click()
    await expect(streamEditor).toHaveCount(1)
    await expect(streamEditor).toContainText('Linked 1 workspace file')
    const thirdReplyChips = page
      .getByTestId('demo-composer-timeline')
      .locator('.demo-composer-msg[data-role="assistant"]')
      .last()
      .locator('.demo-chip-link')
    await expect(thirdReplyChips).toHaveText(['@src/App.tsx'])

    // 5. Switching tabs disposes the streaming editor cleanly with zero runtime errors.
    await page.getByTestId('demo-tab-src/App.tsx').click()
    await expect(page.getByTestId('demo-composer-stream-editor')).toHaveCount(0)

    expect(errors).toEqual([])
    expect(externalGitHubCalls).toEqual([])
  })
})

test.describe('Singapore Workbench live showcase (390px mobile)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('renders cleanly with zero horizontal overflow and interactive pane switching', async ({
    page,
  }) => {
    const { errors, externalGitHubCalls } = collectRuntimeErrors(page)

    await page.goto('/')
    await expect(page.getByTestId('singapore-workbench-demo')).toHaveAttribute(
      'data-wb-shell',
      'phone',
    )
    await expect(page.getByTestId('demo-code-editor')).toContainText('buildSnapshotSummary')

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)

    // Switch to Files pane and open Markdown.
    await page.getByTestId('mobile-pane-explorer').click()
    await expect(page.getByTestId('wb-tree-row-docs/release-notes.md')).toBeVisible()
    await page.getByTestId('wb-tree-row-docs/release-notes.md').click()
    await expect(page.getByTestId('demo-markdown-editor')).toContainText('Singapore Editor')

    // Switch theme on mobile.
    await page.getByTestId('demo-toggle-scheme').click()
    await expect(page.getByTestId('singapore-workbench-demo')).toHaveAttribute(
      'data-wb-color-scheme',
      'light',
    )

    // Open diff and collaboration panes on mobile with zero overflow.
    await page.getByTestId('demo-tab-diff/avl-refactor.diff.ts').click()
    await expect(page.getByTestId('demo-diff-editor')).toContainText('insertAvlInOneDescent')
    await page.getByTestId('demo-tab-collab/live-peers.ts').click()
    await page.getByTestId('demo-collab-concurrent').click()
    await expect(page.getByTestId('demo-collab-peer-b')).toContainText('Alice synced concurrently')

    // Triggering Find from the Files pane reveals the Editor pane and focuses the Find input on mobile.
    await page.getByTestId('demo-tab-src/App.tsx').click()
    await page.getByTestId('mobile-pane-explorer').click()
    await expect(page.getByTestId('wb-tree-row-src/App.tsx')).toBeVisible()
    await page.getByTestId('demo-open-palette').click()
    await page.getByRole('combobox').fill('Find and replace')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('demo-code-editor')).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Find' })).toBeFocused()

    const finalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    expect(finalOverflow).toBeLessThanOrEqual(0)
    expect(errors).toEqual([])
    expect(externalGitHubCalls).toEqual([])
  })
})
