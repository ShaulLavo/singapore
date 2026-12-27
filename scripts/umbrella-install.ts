import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const UMBRELLA = '@singapore-editor/singapore'
const DOM = '@singapore-editor/dom'
const FRAMEWORKS = ['react', 'react-dom', 'solid-js'] as const
const OPTIONAL_PACKAGES = [
  '@singapore-editor/tree-sitter-languages',
  '@singapore-editor/minimap',
  '@singapore-editor/typescript-lsp',
]

type Framework = (typeof FRAMEWORKS)[number]
type Variant = 'bare' | 'react' | 'solid'
type ArchivePaths = Readonly<Record<string, string>>

export type UmbrellaInstall = {
  readonly variant: Variant
  readonly root: string
}

export async function umbrellaFrameworkVersions(root: string): Promise<Record<Framework, string>> {
  const entries = await Promise.all(
    FRAMEWORKS.map(async (name) => {
      const manifest = JSON.parse(
        await readFile(join(root, 'node_modules', name, 'package.json'), 'utf8'),
      ) as { readonly version?: string }
      assert(manifest.version, `Missing fixture peer version for ${name}`)
      return [name, manifest.version] as const
    }),
  )
  return Object.fromEntries(entries) as Record<Framework, string>
}

export async function installUmbrellaFixtures(
  root: string,
  archives: ArchivePaths,
  versions: Readonly<Record<Framework, string>>,
  signal: AbortSignal,
): Promise<UmbrellaInstall[]> {
  const archive = archives[UMBRELLA]
  assert(archive, 'The staged release needs an umbrella tarball')
  const overrides = Object.fromEntries(
    Object.entries(archives)
      .filter(([name]) => name !== UMBRELLA)
      .map(([name, path]) => [name, `file:${path}`]),
  )
  const cases = [
    { variant: 'bare', active: [] },
    { variant: 'react', active: ['react', 'react-dom'] },
    { variant: 'solid', active: ['solid-js'] },
  ] as const
  const installs: UmbrellaInstall[] = []
  for (const { variant, active } of cases) {
    const directory = join(root, variant)
    const peers: readonly Framework[] = active
    const dependencies = Object.fromEntries(peers.map((name) => [name, versions[name]]))
    dependencies[UMBRELLA] = `file:${archive}`
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({
        name: `singapore-consumer-${variant}`,
        private: true,
        dependencies,
        overrides,
      }),
    )
    const log = await npmInstall(directory, signal)
    await checkInstall(directory, peers, log)
    installs.push({ variant, root: directory })
  }
  return installs
}

export async function installFixturePlugins(
  root: string,
  archives: ArchivePaths,
  signal: AbortSignal,
): Promise<void> {
  const path = join(root, 'package.json')
  const manifest = JSON.parse(await readFile(path, 'utf8')) as {
    readonly dependencies: Record<string, string>
  }
  for (const name of OPTIONAL_PACKAGES) {
    const archive = archives[name]
    assert(archive, `Missing packed plugin ${name}`)
    manifest.dependencies[name] = `file:${archive}`
  }
  await writeFile(path, JSON.stringify(manifest))
  await npmInstall(root, signal)
  const paths = await installedPackagePaths(root)
  await checkBundledParsers(root, paths)
  assert.deepEqual(
    installedPaths(paths, 'tree-sitter-svelte'),
    [],
    'Svelte must use bundled assets',
  )
}

async function npmInstall(directory: string, signal: AbortSignal): Promise<string> {
  const child = Bun.spawn(
    [
      'npm',
      'install',
      '--no-audit',
      '--no-fund',
      '--loglevel=silly',
      '--logs-max=0',
      `--logs-dir=${join(directory, 'npm-logs')}`,
    ],
    {
      cwd: directory,
      stdout: 'ignore',
      stderr: 'pipe',
      signal,
    },
  )
  const [exitCode, log] = await Promise.all([child.exited, new Response(child.stderr).text()])
  assert.equal(exitCode, 0, log)
  return log
}

async function installedPackagePaths(directory: string): Promise<string[]> {
  const lock = JSON.parse(await readFile(join(directory, 'package-lock.json'), 'utf8')) as {
    readonly packages: Readonly<Record<string, unknown>>
  }
  return Object.keys(lock.packages)
}

async function checkInstall(
  directory: string,
  peers: readonly Framework[],
  log: string,
): Promise<void> {
  const paths = await installedPackagePaths(directory)
  const resolve = createRequire(join(directory, 'package.json')).resolve
  for (const suffix of ['', '/react', '/solid']) {
    assert(resolve(UMBRELLA + suffix), `Missing umbrella entry ${suffix}`)
  }
  for (const name of [DOM, UMBRELLA]) {
    assert(resolve(name), `Missing package root for ${name}`)
    assert.throws(() => resolve(name + '/base'), `Unexpected ${name}/base entry`)
    const root = join(directory, 'node_modules', name)
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    assert(!Object.hasOwn(manifest.exports, './base'), `Obsolete export in ${name}`)
    const files = await readdir(join(root, 'dist'))
    assert(
      !files.some((file) => file === 'base' || file.startsWith('base.')),
      `Obsolete base files in ${name}`,
    )
  }
  assert.equal(installedPaths(paths, DOM).length, 1, 'Expected one physical DOM editor')
  await checkBundledParsers(directory, paths)
  for (const name of OPTIONAL_PACKAGES) {
    assert.deepEqual(installedPaths(paths, name), [], `Unexpected optional dependency ${name}`)
  }
  for (const name of FRAMEWORKS) {
    const expected = peers.includes(name)
    assert.equal(installedPaths(paths, name).length, Number(expected), name)
    if (!expected) {
      assert(!log.includes(`fetch manifest ${name}@`), `npm fetched absent peer ${name}`)
    }
  }
}

async function checkBundledParsers(directory: string, paths: readonly string[]): Promise<void> {
  const vendors = ['web-tree-sitter', 'tree-sitter-md', '@shaulavo/tree-sitter-scope-compat']
  for (const name of vendors)
    assert.deepEqual(installedPaths(paths, name), [], `Unexpected parser dependency ${name}`)
  const scope = join(directory, 'node_modules', '@singapore-editor')
  for (const pkg of ['markdown', 'tree-sitter']) {
    const dist = join(scope, pkg, 'dist')
    const files = await readdir(dist, { recursive: true })
    const runtimes = files.filter((file) => /web-tree-sitter[^/\\]*\.wasm$/.test(file))
    assert.equal(runtimes.length, Number(pkg === 'tree-sitter'), `Unexpected runtimes in ${pkg}`)
    const bundled = pkg === 'tree-sitter' ? vendors : ['tree-sitter-md']
    for (const name of bundled)
      assert(files.includes(join('vendor', name, 'LICENSE')), `Missing ${name} license in ${pkg}`)
    assert(files.includes(join('vendor', 'tree-sitter-md', 'NOTICE.md')))
  }
}

function installedPaths(paths: readonly string[], name: string): string[] {
  const suffix = `node_modules/${name}`
  return paths.filter((path) => path === suffix || path.endsWith(`/${suffix}`))
}
