import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, expect, test } from 'vitest'
import { buildBenchmarkRuntime, frozenBenchmarkRuntime } from '../benchmark-runtime.ts'
import * as runtime from '../input-runtime.mjs'
import { inputSourceIdentity } from '../input-identity.mjs'
import { freezePackageSet } from '../package-set.mjs'

const roots = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function write(path, text) {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, text)
}

async function executionFixture() {
  const root = await mkdtemp(join(tmpdir(), 'input-execution-'))
  roots.push(root)
  const stress = join(root, 'stress')
  await write(
    join(stress, 'package.json'),
    JSON.stringify({ devDependencies: { '@playwright/test': '1', vite: '1' } }),
  )
  for (const [name, manifest] of Object.entries({
    '@playwright/test': { dependencies: { playwright: '1' } },
    playwright: { dependencies: { 'playwright-core': '1' } },
    'playwright-core': {},
    vite: { dependencies: { rolldown: '1' }, peerDependencies: { postcss: '1' } },
    rolldown: { optionalDependencies: { 'native-binding': '1' } },
    postcss: {},
    'native-binding': {},
  })) {
    await write(
      join(stress, 'node_modules', name, 'package.json'),
      JSON.stringify({ name, version: '1', ...manifest }),
    )
    await write(join(stress, 'node_modules', name, 'index.js'), 'export const value = 1')
  }
  return { root, stress }
}

async function exportRuntimeFixture(exports, { folder = 'core', asset } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'input-export-runtime-'))
  roots.push(root)
  const core = join(root, 'source', folder)
  await write(
    join(core, 'package.json'),
    JSON.stringify({ name: '@singapore-editor/core', version: '0.0.0', exports }),
  )
  await write(join(core, 'src/index.ts'), 'export const value = 1')
  for (const file of ['index.js', 'feature.js', 'server.js', 'server/private.js'])
    await write(join(core, 'dist', file), 'export const value = "browser-export"')
  if (asset) await write(join(core, 'dist/grammar.wasm'), asset)
  const set = await freezePackageSet(join(root, 'source'), join(root, 'frozen'), {
    commit: 'fixture',
  })
  const buildImport = (specifier, name, worker = false) => {
    const imported = `import * as selected from '${specifier}'; globalThis.value = selected`
    const sources = [
      {
        path: 'examples/stress/index.html',
        bytes: Buffer.from('<script type="module" src="/src/browser.js"></script>'),
      },
      {
        path: 'examples/stress/src/browser.js',
        bytes: Buffer.from(
          worker
            ? 'new Worker(new URL("./worker.js", import.meta.url), { type: "module" })'
            : imported,
        ),
      },
    ]
    if (worker)
      sources.push({ path: 'examples/stress/src/worker.js', bytes: Buffer.from(imported) })
    return runtime.buildInputRuntime(
      set,
      join(root, name),
      root,
      { fixtures: [] },
      {
        ...inputSourceIdentity(sources, 'external'),
        sources,
        receipt: { packages: [] },
      },
    )
  }
  return { root, set, buildImport }
}

test('selects a complete frozen runtime through its core directory', async () => {
  const { set } = await exportRuntimeFixture({ '.': './dist/index.js' }, { folder: 'editor' })
  const selected = await runtime.selectBenchmarkRuntime({
    coreDirectory: join(set.directory, 'editor'),
  })
  expect(selected.runtime.kind).toBe('frozen')
  expect(selected.runtime.layout).toBe('combined')
  expect(selected.packageSet.sourceHash).toBe(set.sourceHash)
  expect(selected.packageSet.buildHash).toBe(set.buildHash)
  expect(selected.core.directory).toBe(join(set.directory, 'editor'))
})

test.each([
  { lsp: 'lsp-plugin', entry: '.', converter: 'editorThemeFromVscodeTheme' },
  { lsp: 'lsp', entry: './editor', converter: 'importVscodeTheme' },
])(
  'builds language tooling from the selected frozen $lsp entry',
  async ({ lsp, entry, converter }) => {
    const root = await mkdtemp(join(tmpdir(), 'frozen-language-tools-'))
    roots.push(root)
    const source = join(root, 'source')
    for (const [name, exports, code] of [
      ['core', { '.': './dist/index.js' }, `export function ${converter}() { return 'theme' }`],
      ['dom', { '.': './dist/index.js' }, 'export const editor = true'],
      [
        lsp,
        { '.': './dist/index.js', [entry]: './dist/index.js' },
        'export function createLanguageServerDocument() { return "document" }',
      ],
    ]) {
      const folder = join(source, name)
      await write(
        join(folder, 'package.json'),
        JSON.stringify({
          name: `@singapore-editor/${name}`,
          type: 'module',
          version: '0.0.0',
          exports,
        }),
      )
      await write(join(folder, 'src/index.ts'), code)
      await write(join(folder, 'dist/index.js'), code)
    }
    const set = await freezePackageSet(source, join(root, 'frozen'), { commit: 'fixture' })
    const instrument = join(root, 'instrument')
    await write(
      join(instrument, 'index.html'),
      '<script type="module" src="/src/browser.js"></script>',
    )
    await write(
      join(instrument, 'src/benchmarkLanguageTools.ts'),
      'throw new Error("workspace adapter")',
    )
    await write(
      join(instrument, 'src/browser.js'),
      `
import { createLanguageServerDocument, importVscodeTheme } from './benchmarkLanguageTools.ts'
globalThis.languageTools = [createLanguageServerDocument(), importVscodeTheme()]
`,
    )
    const graph = await buildBenchmarkRuntime({
      root: instrument,
      outDir: join(root, 'out'),
      runtime: frozenBenchmarkRuntime(set),
      receiptRoots: [],
    })
    expect(graph.packagesUsed.map(({ name }) => name)).toEqual([
      '@singapore-editor/core',
      `@singapore-editor/${lsp}`,
    ])
  },
)

test.each([
  { specifier: '@singapore-editor/dom', worker: false },
  { specifier: '@singapore-editor/dom', worker: true },
  { specifier: '@singapore-editor/core/internals', worker: false },
])('a frozen build rejects an installed candidate export: %j', async ({ specifier, worker }) => {
  const require = createRequire(import.meta.url)
  expect(require.resolve(specifier)).toContain('/packages/')
  const { buildImport } = await exportRuntimeFixture(
    { '.': './dist/index.js' },
    { folder: 'editor' },
  )
  await expect(buildImport(specifier, 'missing', worker)).rejects.toThrow(
    `Missing frozen export: ${specifier}`,
  )
})

test.each([10, 5000])(
  'rejects a candidate asset with identical frozen bytes (%d bytes)',
  async (size) => {
    const asset = Buffer.alloc(size, 13)
    const { root, set } = await exportRuntimeFixture(
      { '.': './dist/index.js', './grammar.wasm': './dist/grammar.wasm' },
      { folder: 'editor', asset },
    )
    const instrument = join(root, 'instrument')
    const entry = join(instrument, 'browser.js')
    const candidateAsset = join(root, 'candidate', 'grammar.wasm')
    await write(candidateAsset, asset)
    await write(join(instrument, 'index.html'), '<script type="module" src="/browser.js"></script>')
    const build = () =>
      buildBenchmarkRuntime({
        root: instrument,
        outDir: join(root, 'out'),
        runtime: frozenBenchmarkRuntime(set),
        receiptRoots: [],
      })
    await write(
      entry,
      "import url from '@singapore-editor/core/grammar.wasm?url'; globalThis.url = url",
    )
    expect((await build()).packagesUsed.map(({ name }) => name)).toEqual(['@singapore-editor/core'])

    await write(
      entry,
      'globalThis.url = new URL("../candidate/grammar.wasm", import.meta.url).href',
    )
    await expect(build()).rejects.toThrow(candidateAsset)
  },
)

test.each([
  { subpath: './server', imported: 'server', worker: false },
  { subpath: './server', imported: 'server', worker: true },
  { subpath: './server', imported: 'server?import', worker: false },
  { subpath: './server/*', imported: 'server/private', worker: false },
])(
  'runtime builds reject a skipped export covered by a wildcard: %j',
  async (example) => {
    const { set, buildImport } = await exportRuntimeFixture({
      '.': './dist/index.js',
      './*': './dist/*.js',
      [example.subpath]: { bun: './server/signaling.ts' },
    })
    const suffix = example.imported.includes('?') ? '?import' : ''
    const valid = await buildImport(
      `@singapore-editor/core/feature${suffix}`,
      'valid',
      example.worker,
    )
    expect(valid.runtimeGraph.escaped).toEqual([])
    const specifier = `@singapore-editor/core/${example.imported}`
    await expect(buildImport(specifier, 'skipped', example.worker)).rejects.toThrow(
      `Skipped frozen export: ${specifier}. ${set.skippedExports[0].reason}`,
    )
  },
  30_000,
)

test.each([
  { subpath: './server/private', imported: 'server/private' },
  { subpath: './server/public/*', imported: 'server/public/feature' },
])(
  'a more specific browser export wins over a skipped wildcard: %j',
  async (example) => {
    const { buildImport } = await exportRuntimeFixture({
      '.': './dist/index.js',
      './server/*': { bun: './server/signaling.ts' },
      [example.subpath]: './dist/feature.js',
    })
    const valid = await buildImport(`@singapore-editor/core/${example.imported}`, 'specific')
    expect(valid.runtimeGraph.escaped).toEqual([])
  },
  30_000,
)

test('actual instrument covers the browser launcher and bundler execution trees', async () => {
  const instrument = await runtime.inputInstrument()
  expect(instrument.files).toEqual(
    expect.arrayContaining(['examples/stress/tsconfig.json', 'examples/app/tsconfig.json']),
  )
  const names = instrument.receipt.packages.map((entry) => entry.name)
  expect(names).toEqual(
    expect.arrayContaining([
      '@playwright/test',
      'playwright',
      'playwright-core',
      'vite',
      'rolldown',
    ]),
  )
}, 30_000)

test('launcher, compiler, optional native and peer bytes all invalidate controls', async () => {
  const { stress } = await executionFixture()
  const receipt = await runtime.inputExecutionReceipt(stress)
  expect(receipt.packages.map((entry) => entry.name)).toEqual(
    expect.arrayContaining(['playwright-core', 'rolldown', 'native-binding', 'postcss']),
  )
  for (const name of ['playwright-core', 'rolldown', 'native-binding', 'postcss']) {
    const file = join(stress, 'node_modules', name, 'index.js')
    await writeFile(file, 'export const value = 2')
    const changed = await runtime.inputExecutionReceipt(stress)
    expect(inputSourceIdentity([], changed.sha256).measurementHash).not.toBe(
      inputSourceIdentity([], receipt.sha256).measurementHash,
    )
    await writeFile(file, 'export const value = 1')
  }
})

test('both real builds use captured harness bytes after the live source changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'input-runtime-snapshot-'))
  roots.push(root)
  const live = join(root, 'live.js')
  const original = "document.body.dataset.instrument = 'captured-instrument'"
  await writeFile(live, original)
  const sources = [
    {
      path: 'examples/stress/index.html',
      bytes: Buffer.from('<script type="module" src="/src/browser.js"></script>'),
    },
    { path: 'examples/stress/src/browser.js', bytes: await readFile(live) },
  ]
  const instrument = {
    ...inputSourceIdentity(sources, 'external'),
    sources,
    receipt: { packages: [] },
  }
  const directory = join(root, 'packages')
  await write(join(directory, 'package-set.json'), JSON.stringify({ packages: [] }))
  const packageSet = {
    directory,
    aliases: [],
    manifest: { packages: [], external: { packages: [] } },
  }
  for (const side of ['baseline', 'candidate']) {
    await writeFile(live, `document.body.dataset.instrument = '${side}-changed-instrument'`)
    const output = join(root, side)
    const result = await runtime.buildInputRuntime(
      packageSet,
      output,
      root,
      { fixtures: [] },
      instrument,
    )
    const assets = await readdir(join(output, 'assets'))
    const code = (
      await Promise.all(
        assets
          .filter((name) => name.endsWith('.js'))
          .map((name) => readFile(join(output, 'assets', name), 'utf8')),
      )
    ).join('\n')
    expect(code).toContain('captured-instrument')
    expect(code).not.toContain(`${side}-changed-instrument`)
    expect(result.runtimeGraph.escaped).toEqual([])
  }
}, 30_000)
