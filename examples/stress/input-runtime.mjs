import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { cpus, platform, release, totalmem, arch } from 'node:os'
import { dirname, resolve, relative, sep, extname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  externalReceipt,
  loadPackageSet,
  loadPackageSetContainingCore,
  packageExportAlias,
} from './package-set.mjs'
import {
  benchmarkPackageFolders,
  buildBenchmarkRuntime,
  frozenBenchmarkRuntime,
  workspaceBenchmarkRuntime,
} from './benchmark-runtime.ts'
import { hashBenchmarkSource, loadCorePackage } from './core-package.mjs'
import { installInputWorkerProof } from './input-worker-proof.mjs'
import { fail } from './errors.mjs'
import { inputSourceIdentity } from './input-identity.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const repository = resolve(root, '../..')
const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim()

export async function selectBenchmarkRuntime({ packagesDirectory, coreDirectory, coreDist } = {}) {
  if (packagesDirectory && (coreDirectory || coreDist))
    fail('Select a frozen package set or a headless core override')
  const instrumentReceipt = await externalReceipt(
    dirname(root),
    [basename(root)],
    [
      { from: root, name: '@shikijs/langs' },
      { from: root, name: '@shikijs/themes' },
    ],
  )
  let packageSet = null
  if (packagesDirectory) packageSet = await loadPackageSet(packagesDirectory)
  else if (coreDirectory && !coreDist)
    packageSet = await loadPackageSetContainingCore(coreDirectory)
  const runtime = packageSet
    ? frozenBenchmarkRuntime(packageSet)
    : await workspaceRuntime(coreDirectory, coreDist)
  const core = runtime.packages.find(({ name }) => name === '@singapore-editor/core')
  if (!core) fail('The benchmark requires @singapore-editor/core')
  return { runtime, packageSet, instrumentReceipt, core }
}

async function workspaceRuntime(coreDirectory, coreDist) {
  const directory = resolve(repository, 'packages')
  const folders = await benchmarkPackageFolders(directory)
  const target = resolve(coreDirectory ?? resolve(directory, 'core'))
  const dist = resolve(coreDist ?? resolve(target, 'dist'))
  const receipt = await externalReceipt(directory, folders)
  const receiptRoots = receipt.packages.map(({ root }) => root)
  const aliases = []
  if (coreDirectory || coreDist) {
    const core = await loadCorePackage(target)
    if (!core.aliases.some(({ find }) => find === '@singapore-editor/core/internals'))
      fail('A combined editor requires --packages-directory with its frozen package set')
    const selectedReceipt = await externalReceipt(dirname(target), [basename(target)])
    receiptRoots.push(...selectedReceipt.packages.map(({ root }) => root))
    for (const { find, replacement } of core.aliases)
      aliases.push(
        packageExportAlias(find, resolve(dist, relative(resolve(target, 'dist'), replacement))),
      )
  }
  return workspaceBenchmarkRuntime({
    directory,
    folders,
    aliases,
    receiptRoots,
    coreDirectory: target,
    coreDist: dist,
  })
}

export async function inputExecutionReceipt(directory = root) {
  const manifest = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'))
  const seeds = Array.from(
    new Set(
      Object.keys(manifest.devDependencies ?? {}).concat(['@shikijs/langs', '@shikijs/themes']),
    ),
    (name) => ({ from: directory, name }),
  )
  return externalReceipt(dirname(directory), [basename(directory)], seeds, { includePeers: true })
}

export async function inputInstrument(launch = { runner: process.version }) {
  const receipt = await inputExecutionReceipt()
  const files = git(
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    'examples/stress',
    'examples/app/tsconfig.json',
    'tsconfig.json',
  )
    .split('\n')
    .filter(
      (file) =>
        existsSync(resolve(repository, file)) &&
        !file.includes('/test/') &&
        !file.includes('/results/') &&
        /\.(?:[cm]?[jt]sx?|css|html|json)$/.test(file),
    )
    .sort()
  const sources = await Promise.all(
    files.map(async (path) => ({ path, bytes: await readFile(resolve(repository, path)) })),
  )
  return {
    ...inputSourceIdentity(sources, receipt.sha256, launch),
    receipt,
    files,
    sources,
    launch,
  }
}

export async function benchmarkRuntimeFingerprint({ core, packageSet }, files) {
  if (!packageSet) {
    return { sourceHash: await hashBenchmarkSource(repository, files, core.sourceDirectory) }
  }

  const instrument = await inputInstrument()
  const current = await loadPackageSet(packageSet.directory)
  const { sourceHash, buildHash, externalHash } = current
  return {
    sourceHash: createHash('sha256')
      .update(instrument.hash)
      .update(sourceHash)
      .update(buildHash)
      .update(externalHash)
      .digest('hex'),
    packageSet: { sourceHash, buildHash, externalHash },
  }
}

async function captureInputBuildRoot(directory, sources) {
  const snapshot = resolve(dirname(directory), `${basename(directory)}-instrument`)
  await mkdir(snapshot)
  for (const source of sources) {
    const path = resolve(snapshot, source.path)
    if (!path.startsWith(snapshot + sep)) fail('Instrument source escapes its snapshot')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, source.bytes)
  }
  const buildRoot = resolve(snapshot, 'examples/stress')
  await symlink(resolve(root, 'node_modules'), resolve(buildRoot, 'node_modules'), 'dir')
  return buildRoot
}

export async function buildInputRuntime(packageSet, directory, fixtures, manifest, instrument) {
  const buildRoot = await captureInputBuildRoot(directory, instrument.sources)
  const runtimeGraph = await buildBenchmarkRuntime({
    root: buildRoot,
    outDir: directory,
    runtime: frozenBenchmarkRuntime(packageSet),
    receiptRoots: instrument.receipt.packages.map(({ root }) => root),
  })
  await mkdir(resolve(directory, 'frozen-fixtures'))
  for (const fixture of manifest.fixtures)
    await cp(
      resolve(fixtures, `${fixture.id}.txt`),
      resolve(directory, 'frozen-fixtures', `${fixture.id}.txt`),
    )
  return { packageSet, directory, runtimeGraph }
}

export function inputEnvironment(browser, runtime, instrument) {
  const set = runtime.packageSet
  return {
    commit: git('rev-parse', 'HEAD'),
    dirty: Boolean(git('status', '--porcelain')),
    instrumentHash: instrument.hash,
    measurementHash: instrument.measurementHash,
    validationHash: instrument.validationHash,
    instrumentExternal: instrument.receipt.sha256,
    sourceHash: createHash('sha256').update(instrument.hash).update(set.sourceHash).digest('hex'),
    packageSet: {
      manifest: set.manifest,
      sourceHash: set.sourceHash,
      buildHash: set.buildHash,
      externalHash: set.externalHash,
    },
    runtimeGraph: runtime.runtimeGraph,
    browser: { engine: 'chromium', version: browser.version(), headless: true },
    hardware: {
      cpu: cpus()[0]?.model ?? 'unknown',
      logicalCpus: cpus().length,
      memoryBytes: totalmem(),
      architecture: arch(),
      platform: platform(),
      release: release(),
    },
    runtime: process.version,
  }
}

export async function inputPage(browser, runtime, consumers) {
  const context = await browser.newContext({
    viewport: { width: 1000, height: 1000 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  try {
    await context.route('**/*', (route) => inputAsset(route, runtime.directory))
    const page = await context.newPage()
    if (consumers !== 'native') await page.addInitScript(installInputWorkerProof, null)
    page.setDefaultTimeout(30_000)
    await page.goto('http://localhost:4173/', { waitUntil: 'load' })
    await page.waitForFunction(() => Boolean(globalThis.__stress))
    await page.evaluate(() => document.fonts.ready)
    const cdp = await context.newCDPSession(page)
    return { page, context, cdp }
  } catch (error) {
    await context.close()
    throw error
  }
}

async function inputAsset(route, directory) {
  const url = new URL(route.request().url())
  const path = resolve(
    directory,
    '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)),
  )
  if (!path.startsWith(directory + sep)) return route.abort()
  const types = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.wasm': 'application/wasm',
    '.woff2': 'font/woff2',
  }
  try {
    await route.fulfill({
      body: await readFile(path),
      contentType: types[extname(path)] ?? 'application/octet-stream',
    })
  } catch {
    await route.fulfill({ status: 404, body: `Missing benchmark asset: ${url.pathname}` })
  }
}

export async function inputMemory(cdp) {
  await cdp.send('HeapProfiler.collectGarbage')
  const heap = await cdp.send('Runtime.getHeapUsage')
  return {
    usedBytes: heap.usedSize,
    totalBytes: heap.totalSize,
    ...(await cdp.send('Memory.getDOMCounters')),
  }
}
