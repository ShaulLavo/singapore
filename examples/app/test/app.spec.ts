import { expect, test } from '@playwright/test'
import { mockGitHubSourceFiles } from './github-source.ts'

test('shows the tree before source text and reserves downloads for the selected file', async ({
  page,
}, testInfo) => {
  const files = [{ path: 'README.md', text: '# Ready' }].concat(
    Array.from({ length: 20 }, (_, index) => ({
      path: `src/file-${index}.ts`,
      text: `export const value${index} = ${index};`,
    })),
  )
  await mockGitHubSourceFiles(page, files)
  const requests: string[] = []
  let release: () => void = () => undefined
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('https://raw.githubusercontent.com/**', async (route) => {
    requests.push(route.request().url())
    await blocked
    await route.fallback()
  })
  await page.addInitScript(() => localStorage.clear())

  try {
    await page.goto('/test/fixtures/source-browser.html')
    await expect(page.locator('#tree .entry')).toHaveCount(2)
    await expect(page.locator('[data-source-path="README.md"]')).toHaveAttribute(
      'aria-busy',
      'true',
    )
    // Playwright records the request in its route callback, which can run after the page has
    // already marked the entry busy, so wait for the record instead of reading it once.
    await expect.poll(() => requests.length).toBe(1)
    expect(requests[0]).toContain('/README.md')
    await testInfo.attach('tree-before-content', {
      body: await page.screenshot(),
      contentType: 'image/png',
    })
    await testInfo.attach('downloads-before-first-file.json', {
      body: JSON.stringify({ fileCount: files.length, requests }),
      contentType: 'application/json',
    })
    // Nothing else is downloaded while the selected file is still loading.
    expect(requests).toHaveLength(1)
    release()
    await expect(page.locator('.editor-virtualized')).toContainText('# Ready')
    await expect.poll(() => requests.length).toBe(files.length)
    await page.locator('[data-source-path="src/"]').click()
    await expect(page.locator('#tree .entry.file')).toHaveCount(files.length)
  } finally {
    release()
  }
})

test('deduplicates hover and click, holds the open file, and ignores late selections', async ({
  page,
}) => {
  const files = [
    { path: 'README.md', text: '# Original' },
    { path: 'a.md', text: '# Background A' },
    { path: 'b.md', text: '# Background B' },
    { path: 'y.md', text: '# Latest selection' },
    { path: 'z.md', text: '# Slow selection' },
  ]
  await mockGitHubSourceFiles(page, files)
  const requests = new Map<string, number>()
  let release: () => void = () => undefined
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('https://raw.githubusercontent.com/**', async (route) => {
    const path = route.request().url().split('/').at(-1) ?? ''
    requests.set(path, (requests.get(path) ?? 0) + 1)
    if (['a.md', 'b.md', 'z.md'].includes(path)) await blocked
    await route.fallback()
  })
  await page.addInitScript(() => localStorage.clear())

  try {
    await page.goto('/test/fixtures/source-browser.html')
    await expect(page.locator('.editor-virtualized')).toContainText('# Original')
    await expect.poll(() => requests.get('b.md')).toBe(1)
    expect(requests.has('y.md')).toBe(false)
    const slow = page.locator('[data-source-path="z.md"]')
    await slow.hover()
    await expect.poll(() => requests.get('z.md')).toBe(1)
    await slow.click()
    await expect(slow).toHaveAttribute('aria-busy', 'true')
    await expect(page.locator('#status-file')).toHaveText('README.md')
    await expect(page.locator('.editor-virtualized')).toContainText('# Original')
    expect(requests.get('z.md')).toBe(1)
    await page.locator('[data-source-path="y.md"]').click()
    await expect(page.locator('.editor-virtualized')).toContainText('# Latest selection')
    release()
    await expect(slow).toHaveAttribute('aria-busy', 'false')
    await expect(page.locator('.editor-virtualized')).toContainText('# Latest selection')
    await expect(page.locator('#status-file')).toHaveText('y.md')
    await expect(page.locator('[data-source-path="y.md"]')).toHaveClass(/active/)
    expect(requests.get('z.md')).toBe(1)
  } finally {
    release()
  }
})

test('opens cached source while other cached objects are still missing', async ({ page }) => {
  await mockGitHubSourceFiles(page, [
    { path: 'README.md', text: '# Cached source' },
    { path: 'src/missing.ts', text: 'export const missing = true;' },
  ])
  let rawReads = 0
  let selectedReads = 0
  await page.route('https://raw.githubusercontent.com/**', async (route) => {
    rawReads += 1
    if (route.request().url().endsWith('/README.md')) selectedReads += 1
    if (route.request().url().endsWith('/missing.ts')) {
      await route.fulfill({ status: 404 })
      return
    }
    await route.fallback()
  })
  await page.addInitScript(() => localStorage.clear())
  await page.goto('/test/fixtures/source-browser.html')
  await expect(page.locator('.editor-virtualized')).toContainText('# Cached source')
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const root = await navigator.storage.getDirectory()
        const cache = await root.getDirectoryHandle('editor-github-source-cache')
        const objects = await cache.getDirectoryHandle('objects')
        try {
          return (await (await objects.getFileHandle('file-sha-0')).getFile()).text()
        } catch {
          return null
        }
      }),
    )
    .toBe('# Cached source')
  rawReads = 0
  selectedReads = 0
  await page.route('https://api.github.com/**', (route) => route.fulfill({ status: 503 }))
  await page.reload()
  await expect(page.locator('.editor-virtualized')).toContainText('# Cached source')
  await expect(page.locator('#tree .entry')).toHaveCount(2)
  // Only the missing background object needs a network read after reloading.
  await expect.poll(() => rawReads).toBeGreaterThan(0)
  expect(selectedReads).toBe(0)
  await page.locator('[data-source-path="README.md"]').click()
  await expect(page.locator('#status-file')).toHaveText('README.md')
})

test('mounts the editor pane in the real app shell', async ({ page }) => {
  await page.goto('/test/fixtures/source-browser.html')

  const editorPane = page.locator('#editor-container')
  await expect(editorPane).toBeVisible()
  await expect(editorPane).toHaveCSS('display', 'flex')
})

for (const extension of ['ts', 'tsx']) {
  test(`loads Tree-sitter token highlights for a .${extension} source file`, async ({ page }) => {
    const file = {
      path: `src/index.${extension}`,
      text:
        extension === 'tsx'
          ? 'const answer = <div title="Answer">{42}</div>;\n'
          : 'const answer: number = 42;\n',
    }
    await mockGitHubSource(page, file.path, file.text)
    await page.addInitScript((path) => {
      localStorage.clear()
      localStorage.setItem('editor-selected-file', path)
    }, file.path)

    await page.goto('/test/fixtures/source-browser.html')

    await expect(page.locator('.editor-virtualized')).toContainText('const answer')
    const language = extension === 'tsx' ? 'tsx' : 'typescript'
    await expect(page.locator('#status-syntax')).toHaveText(`${language} ready`)
    await expect.poll(() => tokenHighlightRangeCount(page)).toBeGreaterThan(0)

    await page.getByRole('button', { name: 'Diff', exact: true }).click()
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(page.locator('#status-syntax')).toHaveText(`${language} ready`)
    await expect.poll(() => tokenHighlightRangeCount(page)).toBeGreaterThan(0)
  })
}

test('loads Tree-sitter Markdown highlights for a Markdown file', async ({ page }) => {
  const file = {
    path: 'README.md',
    text: ['# Editor', '', 'A **fast** editor.', '', '```ts', 'const answer = 42;', '```', ''].join(
      '\n',
    ),
  }
  await mockGitHubSource(page, file.path, file.text)
  await page.addInitScript((path) => {
    localStorage.clear()
    localStorage.setItem('editor-selected-file', path)
  }, file.path)

  await page.goto('/test/fixtures/source-browser.html')

  await expect(page.locator('.editor-virtualized')).toContainText('const answer')
  await expect(page.locator('#status-syntax')).toContainText('markdown ready')
  await expect.poll(() => tokenHighlightRangeCount(page)).toBeGreaterThan(0)
})

test('shows TypeScript LSP diagnostics for a source file', async ({ page }) => {
  const file = {
    path: 'src/index.ts',
    text: 'const value: string = 1;\n',
  }
  await mockGitHubSource(page, file.path, file.text)
  await page.addInitScript((path) => {
    localStorage.clear()
    localStorage.setItem('editor-selected-file', path)
  }, file.path)

  await page.goto('/test/fixtures/source-browser.html')

  await expect(page.locator('.editor-virtualized')).toContainText('const value')
  await expect.poll(() => diagnosticHighlightRangeCount(page)).toBeGreaterThan(0)
  await expect(page.locator('#status-typescript')).toContainText(/TS .*error/)

  const hoverRect = await textRectFor(page, 'value', 0)
  await page.mouse.move(hoverRect.x + 2, hoverRect.y + hoverRect.height / 2)
  await expect(page.getByRole('dialog', { name: 'Editor hover' })).toContainText('value')
  const tooltipRect = await page.getByRole('dialog', { name: 'Editor hover' }).boundingBox()
  expect(tooltipRect?.y ?? 0).toBeGreaterThan(hoverRect.y)
})

test('shows TypeScript hover hints and jumps to definitions', async ({ page }) => {
  const files = [
    {
      path: 'src/index.ts',
      text: [
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        'import { answer } from "./other";',
        'const value: string = answer;',
        '',
      ].join('\n'),
    },
    {
      path: 'src/other.ts',
      text: 'export const answer = 42;\n',
    },
  ]
  await mockGitHubSourceFiles(page, files)
  await page.addInitScript((path) => {
    localStorage.clear()
    localStorage.setItem('editor-selected-file', path)
  }, 'src/index.ts')

  await page.goto('/test/fixtures/source-browser.html')
  await expect(page.locator('.editor-virtualized')).toContainText('const value')
  await expect.poll(() => diagnosticHighlightRangeCount(page)).toBeGreaterThan(0)

  const hoverRect = await textRectFor(page, 'value', 0)
  await page.mouse.move(hoverRect.x + 2, hoverRect.y + hoverRect.height / 2)
  await expect(page.getByRole('dialog', { name: 'Editor hover' })).toContainText('value')
  await expect(page.getByRole('dialog', { name: 'Editor hover' })).toContainText(
    /Type 'number' is not assignable to type 'string'|number/,
  )

  // The hover opens above its word and stays while the pointer is inside it, and above `value` is
  // the import line: leave first, or the move to `answer` lands inside the old hover.
  await page.mouse.move(0, 0)
  await expect(page.getByRole('dialog', { name: 'Editor hover' })).toBeHidden()
  const definitionRect = await textRectFor(page, 'answer', 0)
  await page.mouse.move(definitionRect.x + 2, definitionRect.y + definitionRect.height / 2)
  await expect(page.getByRole('dialog', { name: 'Editor hover' })).toContainText('answer')
  const tooltipRect = await page.getByRole('dialog', { name: 'Editor hover' }).boundingBox()
  expect(tooltipRect?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(definitionRect.y)

  await page.keyboard.down('Control')
  await page.mouse.move(definitionRect.x + 2, definitionRect.y + definitionRect.height / 2)
  await expect.poll(() => definitionLinkHighlightRangeCount(page)).toBeGreaterThan(0)
  await page.mouse.click(definitionRect.x + 2, definitionRect.y + definitionRect.height / 2)
  await page.keyboard.up('Control')

  await expect(page.locator('.editor-virtualized')).toContainText('export const answer')
  await expect(page.locator('.entry.active')).toContainText('other.ts')
})

const sixWorker = /\/typescriptLsp\.worker/i
const sevenWorker = /\/typescriptRust\.worker/i
const compilerWorker = /\/typescript(?:Lsp|7|Rust)\.worker/i
const compilerModule = /\/(?:ts_rust|tsrs-lsp)[^/]*\.wasm/i
const rustModule = /\/ts_rust[^/]*\.wasm/i

function typeScriptWorkers(page: import('@playwright/test').Page): string[] {
  return page
    .workers()
    .map((worker) => worker.url())
    .filter((url) => compilerWorker.test(url))
}

function compilerRequests(page: import('@playwright/test').Page) {
  const requests: string[] = []
  page.context().on('request', (request) => {
    const url = request.url()
    if (compilerWorker.test(url) || compilerModule.test(url)) requests.push(url)
  })
  return requests
}

async function workerWithoutJspi(route: import('@playwright/test').Route) {
  const response = await route.fetch()
  const body = [
    'Object.defineProperty(WebAssembly, "Suspending", { value: undefined })',
    'Object.defineProperty(WebAssembly, "promising", { value: undefined })',
    await response.text(),
  ].join(';\n')
  return { response, body }
}

async function expectWorkerWithoutJspi(page: import('@playwright/test').Page) {
  const worker = page.workers().find((candidate) => sevenWorker.test(candidate.url()))
  expect(
    await worker?.evaluate(() => [
      typeof Reflect.get(WebAssembly, 'Suspending'),
      typeof Reflect.get(WebAssembly, 'promising'),
    ]),
  ).toEqual(['undefined', 'undefined'])
}

test('the workbench hovers, navigates and checks edits with TypeScript 7 without JSPI', async ({
  page,
}) => {
  const requests = compilerRequests(page)
  // F12 remounts the pane. Serve both workers the same transformed bundle
  // without a second fetch on the dev server's idle keep-alive connection.
  let script: ReturnType<typeof workerWithoutJspi> | undefined
  await page.route(sevenWorker, async (route) => {
    script ??= workerWithoutJspi(route)
    const bundle = await script
    expect(route.request().url()).toBe(bundle.response.url())
    await route.fulfill(bundle)
  })
  await page.goto('/')
  const status = page.getByTestId('demo-status-ts')
  await expect(status).toContainText('1 error')
  await expectWorkerWithoutJspi(page)
  expect(requests).toEqual([expect.stringMatching(sevenWorker), expect.stringMatching(rustModule)])

  // Tree-sitter publishes folds independently of diagnostics. Its first viewport update closes hovers.
  const editor = page.getByTestId('demo-code-editor')
  await expect(
    editor.getByRole('button', { name: 'Collapse foldable region' }).first(),
  ).toBeVisible()
  const symbol = await textRectFor(page, 'createSnapshot', 0)
  const x = symbol.x + 4
  const y = symbol.y + symbol.height / 2
  await page.mouse.move(x, y)
  await expect(page.getByRole('dialog', { name: 'Editor hover' })).toContainText(
    'PieceTableSnapshot',
  )
  await page.mouse.click(x, y)
  await page.keyboard.press('F12')
  await expect(page.getByTestId('demo-status-file')).toHaveText('src/pieceTable.ts')
  await expect(editor).toContainText('export function createSnapshot')
  await expect(status).toContainText('0 issues')
  await editor.locator('.editor-virtualized-input').focus()
  await page.keyboard.press('Control+Home')
  await page.keyboard.insertText('const wrong: string = 42\n')
  await expect(status).toContainText('1 error')
  await page.keyboard.press('Control+z')
  await expect(status).toContainText('0 issues')
  await expectWorkerWithoutJspi(page)
  expect(typeScriptWorkers(page)).toEqual([expect.stringMatching(sevenWorker)])
  // The demo mounts a new pane keyed by path. It must use the same two assets.
  expect(new Set(requests).size).toBe(2)
})

test('the workbench keeps the draft and offers TypeScript 6 after a compiler download fails', async ({
  page,
}) => {
  const requests = compilerRequests(page)
  await page.context().route(rustModule, (route) => route.fulfill({ status: 503 }))
  await page.goto('/')
  const alert = page.getByRole('alert').filter({ hasText: 'TypeScript' })
  await expect(alert).toBeVisible()
  await expect(alert).toContainText(/TypeScript 7.*503/i)
  const editor = page.getByTestId('demo-code-editor')
  await editor.locator('.editor-virtualized').click({ position: { x: 180, y: 12 } })
  await page.keyboard.press('Home')
  await page.keyboard.insertText('// unsaved\n')
  await expect(editor).toContainText('// unsaved')
  expect(requests).toEqual([expect.stringMatching(sevenWorker), expect.stringMatching(rustModule)])

  await alert.getByRole('button', { name: 'Use TypeScript 6' }).click()
  await expect(page.getByTestId('demo-status-ts')).toContainText('1 error')
  await expect(alert).toHaveCount(0)
  await expect(editor).toContainText('// unsaved')
  expect(typeScriptWorkers(page)).toEqual([expect.stringMatching(sixWorker)])
  await page.getByTestId('demo-split-pane').click()
  await page.getByTestId('wb-tree-row-src/pieceTable.ts').click()
  await expect(page.getByTestId('demo-status-ts')).toContainText('0 issues')
  expect(typeScriptWorkers(page)).toEqual([
    expect.stringMatching(sixWorker),
    expect.stringMatching(sixWorker),
  ])
})

test('the source browser fixes spelling, formats, renames and outlines with TypeScript 6', async ({
  page,
}) => {
  const files = [
    {
      path: 'src/index.ts',
      text: [
        "import { Circle, area } from './shapes'",
        '',
        'const circle = new Circle(2)',
        'const   total   =   area(circl)',
        'console.log(total)',
        '',
      ].join('\n'),
    },
    {
      path: 'src/shapes.ts',
      text: [
        'export class Circle {',
        '  constructor(readonly radius: number) {}',
        '}',
        '',
        'export function area(circle: Circle): number {',
        '  return Math.PI * circle.radius ** 2',
        '}',
        '',
      ].join('\n'),
    },
  ]
  await page.route('https://playgroundcdn.typescriptlang.org/**', (route) => route.abort())
  await mockGitHubSourceFiles(page, files)
  await page.addInitScript((path) => {
    localStorage.clear()
    localStorage.setItem('editor-selected-file', path)
  }, 'src/index.ts')
  const editor = page.locator('.editor-virtualized')

  await page.goto('/test/fixtures/source-browser.html')
  await expect(editor).toContainText('area(circl)')
  await expect.poll(() => diagnosticHighlightRangeCount(page)).toBeGreaterThan(0)

  expect(typeScriptWorkers(page)).toEqual([expect.stringMatching(sixWorker)])
  // Quick fix: the preferred fix for the misspelling, applied from the caret.
  const misspelled = await textRectFor(page, 'circl)', 0)
  await page.mouse.click(misspelled.x + 4, misspelled.y + misspelled.height / 2)
  await expect
    .poll(
      async () => {
        await page.keyboard.press(
          process.platform === 'darwin' ? 'Meta+Alt+Period' : 'Alt+Shift+Period',
        )
        return editor.textContent()
      },
      { intervals: [300] },
    )
    .toContain('area(circle)')

  // Format Document with the editor's indentation.
  await page.keyboard.press('Alt+Shift+F')
  await expect(editor).toContainText('const total = area(circle)')

  // Rename from the declaration, which reaches the file that imports it.
  await page.locator('.entry.file', { hasText: 'shapes.ts' }).click()
  await expect(editor).toContainText('export class Circle')
  const declaration = await textRectFor(page, 'Circle', 0)
  await page.mouse.click(declaration.x + 4, declaration.y + declaration.height / 2)
  await page.keyboard.press('F2')
  const renameInput = page.getByRole('textbox', { name: 'New name' })
  await expect(renameInput).toHaveValue('Circle')
  await renameInput.fill('Round')
  await renameInput.press('Enter')
  await expect(editor).toContainText('export class Round')
  await expect(editor).toContainText('area(circle: Round)')

  // The outline lists the file's symbols and jumps to one.
  await page.getByRole('button', { name: 'Outline' }).click()
  const outline = page.getByRole('tree', { name: 'Outline' })
  await expect(outline).toContainText('Round')
  await expect(outline).toContainText('radius')
  await outline.getByRole('treeitem').filter({ hasText: 'area' }).click()
  await expect(page.locator('#status-cursor')).toContainText('Ln 5')

  // The importing file took the rename, and kept the fix and the formatting.
  await page.locator('.entry.file', { hasText: 'index.ts' }).click()
  await expect(editor).toContainText("import { Round, area } from './shapes'")
  await expect(editor).toContainText('const circle = new Round(2)')
  await expect(editor).toContainText('const total = area(circle)')
  await expect.poll(() => diagnosticHighlightRangeCount(page)).toBe(0)
})

async function tokenHighlightRangeCount(page: import('@playwright/test').Page): Promise<number> {
  return page.evaluate(() => {
    const registry = (
      globalThis.CSS as { highlights?: Iterable<[string, { readonly size: number }]> } | undefined
    )?.highlights
    if (!registry) return 0

    let count = 0
    for (const [name, highlight] of registry) {
      if (!name.includes('-token-')) continue
      count += highlight.size
    }

    return count
  })
}

async function diagnosticHighlightRangeCount(
  page: import('@playwright/test').Page,
): Promise<number> {
  return page.evaluate(() => {
    const registry = (
      globalThis.CSS as { highlights?: Iterable<[string, { readonly size: number }]> } | undefined
    )?.highlights
    if (!registry) return 0

    let count = 0
    for (const [name, highlight] of registry) {
      if (!name.includes('typescript-lsp-error')) continue
      count += highlight.size
    }

    return count
  })
}

async function definitionLinkHighlightRangeCount(
  page: import('@playwright/test').Page,
): Promise<number> {
  return page.evaluate(() => {
    const registry = (
      globalThis.CSS as { highlights?: Iterable<[string, { readonly size: number }]> } | undefined
    )?.highlights
    if (!registry) return 0

    let count = 0
    for (const [name, highlight] of registry) {
      if (!name.includes('typescript-lsp-definition-link')) continue
      count += highlight.size
    }

    return count
  })
}

async function textRectFor(
  page: import('@playwright/test').Page,
  query: string,
  occurrence: number,
): Promise<{
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}> {
  const rect = await page.evaluate(
    ({ query, occurrence }) => {
      const walker = document.createTreeWalker(
        document.querySelector('.editor-virtualized')!,
        NodeFilter.SHOW_TEXT,
      )
      let seen = 0

      for (;;) {
        const node = walker.nextNode()
        if (!node) break

        const text = node.textContent ?? ''
        const index = text.indexOf(query)
        if (index === -1) continue
        if (seen !== occurrence) {
          seen += 1
          continue
        }

        const range = document.createRange()
        range.setStart(node, index)
        range.setEnd(node, index + query.length)
        const item = range.getBoundingClientRect()
        return {
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
        }
      }

      return null
    },
    { query, occurrence },
  )
  if (!rect) throw new Error(`Unable to find text rect for ${query}`)
  return rect
}

async function mockGitHubSource(
  page: import('@playwright/test').Page,
  path: string,
  text: string,
): Promise<void> {
  await mockGitHubSourceFiles(page, [{ path, text }])
}
