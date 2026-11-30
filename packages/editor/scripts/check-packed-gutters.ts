import assert from 'node:assert/strict'
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, expect, type Browser } from '@playwright/test'
import { build, preview } from 'vite'

const archives = Bun.argv[2]
assert(archives, 'Pass the output directory from bun run release:tarballs')
const dependencies = await packedDependencies(resolve(archives))
const consumer = await mkdtemp(join(await realpath(tmpdir()), 'singapore-packed-gutters-'))
const abort = new AbortController()
const interrupt = () => abort.abort()
const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(120_000)])
process.once('SIGINT', interrupt)
process.once('SIGTERM', interrupt)

try {
  await writeFile(
    join(consumer, 'package.json'),
    JSON.stringify({ private: true, type: 'module', dependencies, overrides: dependencies }),
  )
  const install = Bun.spawn(['bun', 'install', '--no-progress'], {
    cwd: consumer,
    signal,
    stdout: 'inherit',
    stderr: 'inherit',
  })
  assert.equal(await install.exited, 0, 'install release tarballs')

  const browser = await chromium.launch({
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
  signal.addEventListener('abort', () => void browser.close(), { once: true })
  try {
    signal.throwIfAborted()
    await checkBundle(browser, 'line')
    await checkBundle(browser, 'line-and-fold')
  } finally {
    await browser.close()
  }
} finally {
  process.off('SIGINT', interrupt)
  process.off('SIGTERM', interrupt)
  await rm(consumer, { recursive: true, force: true })
}

async function packedDependencies(directory: string): Promise<Record<string, string>> {
  const files = await readdir(directory)
  return Object.fromEntries(
    ['textbuffer', 'core', 'dom', 'gutters'].map((name) => {
      const prefix = `singapore-editor-${name}-`
      const matches = files.filter((file) => file.startsWith(prefix) && file.endsWith('.tgz'))
      const [archive] = matches
      assert(matches.length === 1 && archive, `Expected one release tarball for ${name}`)
      return [`@singapore-editor/${name}`, pathToFileURL(join(directory, archive)).href]
    }),
  )
}

async function checkBundle(browser: Browser, variant: 'line' | 'line-and-fold'): Promise<void> {
  const fold = variant === 'line-and-fold'
  await writeFile(
    join(consumer, 'index.html'),
    '<!doctype html><main id="editor" style="height:240px"></main><script type="module" src="/main.ts"></script>',
  )
  await writeFile(join(consumer, 'main.ts'), fixture(fold))

  const config = { root: consumer, configFile: false, build: { outDir: variant } } as const
  const result = await build({ ...config, logLevel: 'warn' })
  const output = (Array.isArray(result) ? result : [result]).flatMap((bundle) =>
    'output' in bundle ? bundle.output : [],
  )
  const chunks = output.filter((file) => file.type === 'chunk')
  const js = chunks.map((chunk) => chunk.code).join('\n')
  const css = output
    .flatMap((file) =>
      file.type === 'asset' && file.fileName.endsWith('.css') ? [file.source] : [],
    )
    .join('\n')
  const modules = new Set(chunks.flatMap((chunk) => Object.keys(chunk.modules)))
  const gutters = await realpath(join(consumer, 'node_modules/@singapore-editor/gutters/dist'))
  assert(gutters.startsWith(consumer + sep), 'resolve gutters from the isolated install')
  assert(modules.has(join(gutters, 'lineGutter.js')), `${variant} must bundle the line gutter`)
  assert(css.includes('.editor-virtualized-gutter-label'), `${variant} must emit line styles`)
  assert.equal(modules.has(join(gutters, 'foldGutter.js')), fold, `${variant} fold module`)
  assert.equal(js.includes('editor-virtualized-fold-toggle'), fold, `${variant} fold code`)
  assert.equal(css.includes('.editor-virtualized-fold-toggle'), fold, `${variant} fold styles`)

  const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
  try {
    const page = await browser.newPage()
    const address = server.httpServer.address()
    assert(address && typeof address === 'object', 'bind the Vite preview on loopback')
    await page.goto(`http://127.0.0.1:${address.port}`)
    const label = page.locator('.editor-virtualized-line-number').first()
    await expect(label).toHaveCSS('padding-right', '8px')
    assert.match(
      await label.evaluate((node) => getComputedStyle(node, '::before').content),
      /counter\(editor-line/,
    )
    const toggle = page
      .locator('.editor-virtualized-fold-toggle[data-editor-fold-state="expanded"]')
      .first()
    if (fold) {
      await expect(toggle).toHaveCSS('height', '14px')
      await expect(toggle).toHaveCSS('cursor', 'pointer')
      await toggle.click()
      await expect(page.locator('[data-editor-fold-state="collapsed"]')).toBeVisible()
    }
    console.log(
      `${variant}: ${Buffer.byteLength(js)} B JS, ${Buffer.byteLength(css)} B CSS, computed gutter styles passed`,
    )
    await page.close()
  } finally {
    if ('closeAllConnections' in server.httpServer) server.httpServer.closeAllConnections()
    await new Promise<void>((done, reject) => {
      server.httpServer.close((error) => (error ? reject(error) : done()))
    })
  }
}

function fixture(fold: boolean): string {
  return [
    "import { Editor } from '@singapore-editor/dom'",
    `import { createLineGutterPlugin${fold ? ', createFoldGutterPlugin' : ''} } from '@singapore-editor/gutters'`,
    `const editor = new Editor(document.querySelector('#editor'), { plugins: [createLineGutterPlugin()${fold ? ', createFoldGutterPlugin()' : ''}] })`,
    `editor.setText('alpha {\\n  beta\\n  gamma\\n}\\ndelta')`,
  ].join('\n')
}
