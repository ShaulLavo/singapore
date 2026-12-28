import { createHash } from 'node:crypto'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import {
  duplicateInstalledTreeSitter,
  prepareBrowserConsumer,
  readGrammarCoverage,
  releaseConsumerTools,
} from './release-consumer'
import type { GrammarCoverageManifest } from './release-consumer/coverage-manifest'
import { buildPackedUmbrellaBrowser, copyUmbrellaBrowserDriver } from './umbrella-browser'
import { checkPackedRootBundle, checkPackedComposerBundle } from './umbrella-bundle'
import {
  installFixturePlugins,
  installUmbrellaFixtures,
  umbrellaFrameworkVersions,
} from './umbrella-install'

export const PUBLICATION_ORDER = [
  'packages/textbuffer',
  'packages/core',
  'packages/panes',
  'packages/collab',
  'packages/editor',
  'packages/tree-sitter',
  'packages/plugin-ui',
  'packages/lsp',
  'packages/collaboration',
  'packages/diff',
  'packages/file-animation',
  'packages/find',
  'packages/gutters',
  'packages/lexical',
  'packages/markdown',
  'packages/minimap',
  'packages/paged',
  'packages/react',
  'packages/scope-lines',
  'packages/shiki',
  'packages/solid',
  'packages/spellcheck',
  'packages/tree-sitter-languages',
  'packages/highlighting',
  'packages/typescript-lsp',
  'packages/singapore',
] as const

const RELEASE_MANIFEST = 'release-manifest.json'
const CHECKSUMS_FILE = 'SHA256SUMS'
const RELEASE_TAG_PREFIX = 'singapore-'
const repositoryRoot = path.resolve(import.meta.dirname, '..')

interface PackageJson {
  readonly name: string
  readonly version: string
  readonly private: boolean
  readonly peerDependencies?: Record<string, string>
}

interface PackageInfo {
  readonly directory: string
  readonly manifest: PackageJson
}

interface ReleasePackage {
  readonly directory: string
  readonly name: string
  readonly version: string
  readonly filename: string
  readonly sha256: string
  readonly releaseUrl: string
}

interface ReleaseManifest {
  readonly format: 'singapore-package-release'
  readonly formatVersion: 1
  readonly repository: 'ShaulLavo/singapore'
  readonly commit: string
  readonly tag: string
  readonly packageCount: number
  readonly checksums: typeof CHECKSUMS_FILE
  readonly packages: readonly ReleasePackage[]
}

async function main(): Promise<void> {
  const args = new Set(Bun.argv.slice(2))
  if (args.has('--check-packed-workers')) {
    await checkPackedWorkers()
    return
  }
  const output = path.resolve(repositoryRoot, argValue('--out') ?? 'release')
  const commit = argValue('--commit') ?? process.env.GITHUB_SHA ?? null
  const tag = argValue('--tag') ?? releaseTagFromEnvironment()
  const grammarCoveragePath = argValue('--grammar-coverage')
  const validateOnly = args.has('--validate-only')
  if (validateOnly && grammarCoveragePath)
    throw new Error('--grammar-coverage requires browser qualification')
  const grammarCoverage = grammarCoveragePath
    ? await readGrammarCoverage(grammarCoveragePath)
    : undefined
  if (args.has('--qualify-only')) {
    const manifest = await validateArtifacts(output, commit, tag)
    await testCleanConsumer(output, manifest.packages, await readPackageInfos(), grammarCoverage)
    return
  }
  if (validateOnly) {
    await validateArtifacts(output, commit, tag)
    return
  }
  await createReleaseArtifacts(output, commit, tag, grammarCoverage)
}

function releaseTagFromEnvironment(): string | null {
  if (process.env.GITHUB_REF_TYPE !== 'tag') return null
  return process.env.GITHUB_REF_NAME ?? null
}

export async function createReleaseArtifacts(
  output: string,
  expectedCommit: string | null,
  requestedReleaseTag: string | null,
  grammarCoverage?: GrammarCoverageManifest,
): Promise<ReleaseManifest> {
  const packages = await readPackageInfos()
  const commit = await git(['rev-parse', 'HEAD'])
  const tag = requestedReleaseTag ?? `${RELEASE_TAG_PREFIX}${commit}`

  assertCommit(commit, expectedCommit)
  assertReleaseTag(commit, tag)
  await prepareOutputDirectory(output)

  await run(['bun', 'run', 'build', '--', '--filter=./packages/*'], repositoryRoot)

  const releasePackages: ReleasePackage[] = []
  for (const packageInfo of packages) {
    const filename = filenameFor(packageInfo.manifest)
    const tarballPath = await packPackage(packageInfo.directory, filename, output)
    const sha256 = await sha256For(tarballPath)
    releasePackages.push({
      directory: packageInfo.directory,
      name: packageInfo.manifest.name,
      version: packageInfo.manifest.version,
      filename,
      sha256,
      releaseUrl: releaseUrl(tag, filename),
    })
  }

  await testCleanConsumer(output, releasePackages, packages, grammarCoverage)
  await writeReleaseManifest(output, { commit, tag, packages: releasePackages })
  await writeChecksums(output, releasePackages)
  return validateArtifacts(output, commit, tag)
}

export async function validateArtifacts(
  output: string,
  expectedCommit: string | null,
  requestedReleaseTag: string | null,
): Promise<ReleaseManifest> {
  const packages = await readPackageInfos()
  const manifest = await readReleaseManifest(output)
  const commit = await git(['rev-parse', 'HEAD'])
  const tag = requestedReleaseTag ?? `${RELEASE_TAG_PREFIX}${commit}`

  assertCommit(commit, expectedCommit)
  assertReleaseTag(commit, tag)
  if (manifest.commit !== commit) {
    throw new Error(`Release manifest commit ${manifest.commit} does not match ${commit}`)
  }
  if (manifest.tag !== tag) {
    throw new Error(`Release manifest tag ${manifest.tag} does not match ${tag}`)
  }
  if (manifest.packageCount !== PUBLICATION_ORDER.length) {
    throw new Error(`Release manifest contains ${manifest.packageCount} packages`)
  }
  if (manifest.checksums !== CHECKSUMS_FILE) {
    throw new Error(`Release manifest must use ${CHECKSUMS_FILE}`)
  }
  if (manifest.repository !== 'ShaulLavo/singapore') {
    throw new Error(`Release manifest repository is ${manifest.repository}`)
  }

  assertPackageSet(packages, manifest.packages, tag)
  await assertChecksums(output, manifest.packages)
  console.log(`Validated ${manifest.packageCount} packages, commit ${commit}, tag ${tag}`)
  return manifest
}

export async function readPackageInfos(root = repositoryRoot): Promise<readonly PackageInfo[]> {
  const actualDirectories = (await readdir(path.join(root, 'packages'), { withFileTypes: true }))
    // Tools write state under packages/.baselines and other dot directories.
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => `packages/${entry.name}`)
    .toSorted()
  const expectedDirectories = PUBLICATION_ORDER.toSorted()

  assertEqualArrays(actualDirectories, expectedDirectories, 'package directories')

  const packages: PackageInfo[] = []
  for (const directory of expectedDirectories) {
    const manifestPath = path.join(root, directory, 'package.json')
    const manifest = parsePackageJson(await readFile(manifestPath, 'utf8'), manifestPath)
    packages.push({ directory, manifest })
  }
  return packages
}

export async function releaseVersionsIntroduced<T extends Pick<ReleasePackage, 'name' | 'version'>>(
  packages: readonly T[],
): Promise<T[]> {
  const previous = await packageManifestsAt('HEAD^')
  const olderVersions = new Set(
    previous
      .filter((manifest) => !manifest.private)
      .map(({ name, version }) => `${name}@${version}`),
  )
  return packages.filter(({ name, version }) => !olderVersions.has(`${name}@${version}`))
}

export async function stagedReleaseWorkspaces(): Promise<string[]> {
  const current = await packageManifestsAt('HEAD')
  return current.filter((manifest) => manifest.private).map(({ name }) => name)
}

async function packageManifestsAt(revision: 'HEAD' | 'HEAD^'): Promise<PackageJson[]> {
  const paths = (await git(['ls-tree', '-r', '--name-only', revision, '--', 'packages']))
    .split('\n')
    .filter((filename) => /^packages\/[^./][^/]*\/package\.json$/.test(filename))
  return Promise.all(
    paths.map(async (filename) =>
      parsePackageJson(await git(['show', `${revision}:${filename}`]), filename),
    ),
  )
}

async function prepareOutputDirectory(output: string): Promise<void> {
  await mkdir(output, { recursive: true })
  const entries = await readdir(output, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (
      !entry.name.endsWith('.tgz') &&
      entry.name !== RELEASE_MANIFEST &&
      entry.name !== CHECKSUMS_FILE
    ) {
      continue
    }
    await rm(path.join(output, entry.name), { force: true })
  }
}

async function packPackage(
  directory: string,
  filename: string,
  output: string,
  signal?: AbortSignal,
): Promise<string> {
  const before = new Set((await readdir(output)).filter((entry) => entry.endsWith('.tgz')))
  await run(
    ['bun', 'pm', 'pack', '--cwd', directory, '--destination', output, '--quiet'],
    repositoryRoot,
    signal,
  )
  const created = (await readdir(output))
    .filter((entry) => entry.endsWith('.tgz') && !before.has(entry))
    .toSorted()

  if (created.length !== 1 || created[0] !== filename) {
    throw new Error(
      `Expected ${filename} from ${directory}, created ${created.join(', ') || 'nothing'}`,
    )
  }
  return path.join(output, filename)
}

async function withTemporaryConsumer(
  test: (consumer: string, signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const consumer = await mkdtemp(path.join(tmpdir(), 'singapore-release-consumer-'))
  const abort = new AbortController()
  const interrupt = () => abort.abort()
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(300_000)])
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  try {
    await test(consumer, signal)
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    await rm(consumer, { recursive: true, force: true })
  }
}

async function writeConsumerManifest(
  consumer: string,
  packages: readonly PackageInfo[],
  dependencies: Record<string, string>,
  tools: Record<string, string> = {},
): Promise<void> {
  const packageNames = new Set(packages.map((packageInfo) => packageInfo.manifest.name))
  const peerDependencies = externalPeerDependencies(packages, packageNames)
  await writeFile(
    path.join(consumer, 'package.json'),
    `${JSON.stringify(
      {
        name: 'singapore-release-consumer',
        private: true,
        type: 'module',
        dependencies,
        devDependencies: { ...peerDependencies, ...tools },
        overrides: dependencies,
      },
      null,
      2,
    )}\n`,
  )
}

async function checkPackedWorkers(): Promise<void> {
  const packages = await readPackageInfos()
  await withTemporaryConsumer(async (consumer, signal) => {
    const archives = path.join(consumer, 'archives')
    await mkdir(archives)
    const dependencies: Record<string, string> = {}
    for (const { directory, manifest } of packages) {
      const archive = await packPackage(directory, filenameFor(manifest), archives, signal)
      dependencies[manifest.name] = pathToFileURL(archive).href
    }
    await writeConsumerManifest(consumer, packages, dependencies, await releaseConsumerTools())
    await writeFile(path.join(consumer, 'node-grammar-smoke.mjs'), nodeGrammarSmokeScript())
    await writeFile(path.join(consumer, 'bun-worker-smoke.mjs'), bunWorkerSmokeScript())
    await run(['bun', 'install', '--no-progress'], consumer, signal)
    await copyFile(
      path.join(repositoryRoot, 'scripts/release-consumer/editor-options.ts'),
      path.join(consumer, 'editor-options.ts'),
    )
    await run(
      [
        'bun',
        'x',
        '--no-install',
        'tsc',
        '--strict',
        '--noEmit',
        '--skipLibCheck',
        '--exactOptionalPropertyTypes',
        '--target',
        'ES2023',
        '--module',
        'ESNext',
        '--moduleResolution',
        'bundler',
        'editor-options.ts',
      ],
      consumer,
      signal,
    )
    await run(['node', 'node-grammar-smoke.mjs'], consumer, signal)
    await run(['bun', 'bun-worker-smoke.mjs'], consumer, signal)
    await checkPackedEditorBundle(consumer)
    await qualifyPackedUmbrella(consumer, dependencies, signal)
  })
}

async function checkPackedEditorBundle(consumer: string): Promise<void> {
  const { build } = await import('vite')
  const domDist = (await realpath(path.join(consumer, 'node_modules/@singapore-editor/dom/dist')))
    .split(path.sep)
    .join('/')
  const editorModule = domDist + '/editor/Editor.js'
  const controllerModule = domDist + '/editor/language/syntaxController.js'
  const lexicalDist = (
    await realpath(path.join(consumer, 'node_modules/@singapore-editor/lexical/dist'))
  )
    .split(path.sep)
    .join('/')
  const lexerModule = lexicalDist + '/scan.js'
  const rustModule = lexicalDist + '/rust.js'
  const plainSource = [
    "import { Editor } from '@singapore-editor/dom'",
    'export function mount(element) {',
    '  const editor = new Editor(element)',
    "  editor.setText('const value = 1')",
    '  return editor',
    '}',
  ].join('\n')
  const parsedSource = [
    "import { Editor } from '@singapore-editor/dom'",
    "import { javaScript } from '@singapore-editor/tree-sitter-languages/javascript'",
    'export function mount(element) {',
    '  const editor = new Editor(element, { plugins: [javaScript()] })',
    "  editor.setText('const value = 1', { languageId: 'javascript' })",
    '  return editor',
    '}',
  ].join('\n')
  const lexicalSource = [
    "import { Editor } from '@singapore-editor/dom'",
    "import { createLexicalPlugin } from '@singapore-editor/lexical'",
    'export function mount(element) {',
    '  const editor = new Editor(element, { plugins: [createLexicalPlugin()] })',
    "  editor.setText('const value = 1')",
    '  return editor',
    '}',
  ].join('\n')
  const rustSource = [
    "import { Editor } from '@singapore-editor/dom'",
    "import { createLexicalHighlighter, rust } from '@singapore-editor/lexical/languages'",
    'const lexer = createLexicalHighlighter([rust])',
    'export function mount(element) {',
    '  const editor = new Editor(element, { plugins: [lexer.plugin()] })',
    "  editor.setText('fn main() {}')",
    '  return editor',
    '}',
  ].join('\n')
  const themedSource = [
    "import { Editor } from '@singapore-editor/dom'",
    "import { createLexicalPlugin } from '@singapore-editor/lexical'",
    "import { createVscodeLexicalTheme } from '@singapore-editor/lexical/vscode'",
    'export function mount(element, definition) {',
    '  const theme = createVscodeLexicalTheme(definition)',
    '  const editor = new Editor(element, { plugins: [createLexicalPlugin({ theme })] })',
    "  editor.setText('const value = 1')",
    '  return editor',
    '}',
  ].join('\n')

  async function measure(name: string, source: string) {
    const entry = path.join(consumer, name + '.js')
    await writeFile(entry, source)
    const result = await build({
      root: consumer,
      configFile: false,
      logLevel: 'silent',
      build: {
        write: false,
        minify: true,
        rollupOptions: { input: entry, preserveEntrySignatures: 'strict' },
      },
    })
    const output = (Array.isArray(result) ? result : [result]).flatMap((bundle) =>
      'output' in bundle ? bundle.output : [],
    )
    const chunks = output.filter((entry) => entry.type === 'chunk')
    const modules = new Set(chunks.flatMap((chunk) => Object.keys(chunk.modules)))
    if (!modules.has(editorModule))
      throw new Error(name + ' did not bundle the installed DOM editor')
    if (!output.some((entry) => entry.type === 'asset' && entry.fileName.endsWith('.css')))
      throw new Error(name + ' did not emit the editor stylesheet')
    return {
      modules,
      bytes: chunks.reduce((total, chunk) => total + Buffer.byteLength(chunk.code), 0),
      gzipBytes: chunks.reduce((total, chunk) => total + gzipSync(chunk.code).byteLength, 0),
    }
  }

  const plain = await measure('plain-editor', plainSource)
  const lexical = await measure('lexical-editor', lexicalSource)
  const rust = await measure('rust-editor', rustSource)
  const themed = await measure('themed-lexical-editor', themedSource)
  const parsed = await measure('parsed-editor', parsedSource)
  for (const name of Array.from(plain.modules).concat(Array.from(parsed.modules))) {
    if (name.startsWith(lexicalDist + '/'))
      throw new Error('An editor without the lexical plugin included ' + name)
  }
  if (!lexical.modules.has(lexerModule) || !lexical.modules.has(rustModule))
    throw new Error('The full lexical editor is missing a scanner')
  if (!rust.modules.has(rustModule) || rust.bytes >= lexical.bytes)
    throw new Error('Selecting Rust must produce a smaller editor that includes Rust')
  for (const name of ['scan', 'python', 'c', 'csharp', 'css', 'go', 'java', 'json', 'zig']) {
    if (rust.modules.has(lexicalDist + '/' + name + '.js'))
      throw new Error('The Rust editor bundled an unselected scanner ' + name)
  }
  const themeModule = lexicalDist + '/vscode.js'
  if (
    !themed.modules.has(themeModule) ||
    lexical.modules.has(themeModule) ||
    rust.modules.has(themeModule)
  )
    throw new Error('VS Code lexical rules must ship only when explicitly imported')
  for (const name of Array.from(lexical.modules).concat(
    Array.from(rust.modules),
    Array.from(themed.modules),
  )) {
    if (name === controllerModule)
      throw new Error('The lexical editor bundled the syntax controller')
    if (/\/(@singapore-editor\/(tree-sitter(-languages)?|shiki)|web-tree-sitter)\//.test(name))
      throw new Error(`The lexical editor included a worker dependency: ${name}`)
  }
  if (plain.modules.has(controllerModule))
    throw new Error('The plain editor bundled the syntax controller')
  if (!parsed.modules.has(controllerModule))
    throw new Error('The syntax fixture did not bundle its controller')
  if (plain.bytes >= parsed.bytes)
    throw new Error('The plain editor bundle was not smaller than the syntax fixture')
  console.log(
    'Verified packed editor bundles: plain ' +
      plain.bytes +
      ' B (' +
      plain.gzipBytes +
      ' B gzip), lexical ' +
      lexical.bytes +
      ' B (' +
      lexical.gzipBytes +
      ' B gzip), lexical with VS Code rules ' +
      themed.bytes +
      ' B (' +
      themed.gzipBytes +
      ' B gzip), Rust only ' +
      rust.bytes +
      ' B (' +
      rust.gzipBytes +
      ' B gzip), syntax ' +
      parsed.bytes +
      ' B (' +
      parsed.gzipBytes +
      ' B gzip)',
  )
}

async function testCleanConsumer(
  output: string,
  releasePackages: readonly ReleasePackage[],
  packages: readonly PackageInfo[],
  grammarCoverage?: GrammarCoverageManifest,
): Promise<void> {
  await withTemporaryConsumer(async (consumer, signal) => {
    const dependencies = Object.fromEntries(
      releasePackages.map((releasePackage) => [
        releasePackage.name,
        pathToFileURL(path.join(output, releasePackage.filename)).href,
      ]),
    )
    await writeConsumerManifest(consumer, packages, dependencies, await releaseConsumerTools())
    await writeFile(path.join(consumer, 'smoke.mjs'), smokeScript(releasePackages, packages))
    await writeFile(path.join(consumer, 'node-grammar-smoke.mjs'), nodeGrammarSmokeScript())
    await writeFile(path.join(consumer, 'bun-worker-smoke.mjs'), bunWorkerSmokeScript())
    await prepareBrowserConsumer(consumer, grammarCoverage)
    await run(['bun', 'install', '--no-progress'], consumer, signal)
    await duplicateInstalledTreeSitter(consumer)
    await run(['node', 'notices.mjs'], consumer, signal)
    await run(['bun', 'smoke.mjs'], consumer, signal)
    await run(['node', 'node-grammar-smoke.mjs'], consumer, signal)
    await run(['bun', 'bun-worker-smoke.mjs'], consumer, signal)
    await run(['bun', 'coverage-bun.ts'], consumer, signal)
    await run(['bun', 'x', '--no-install', 'tsc', '-p', 'tsconfig.json'], consumer, signal)
    await run(
      ['bun', 'x', '--no-install', 'vite', 'build', '--configLoader', 'native'],
      consumer,
      signal,
    )
    await run(['node', 'browser.mjs'], consumer, signal)
    await qualifyPackedUmbrella(consumer, dependencies, signal)
  })
}

async function qualifyPackedUmbrella(
  tools: string,
  packageUrls: Readonly<Record<string, string>>,
  outerSignal: AbortSignal,
): Promise<void> {
  const archives = Object.fromEntries(
    Object.entries(packageUrls).map(([name, url]) => [name, fileURLToPath(url)]),
  )
  const versions = await umbrellaFrameworkVersions(tools)
  const driver = await copyUmbrellaBrowserDriver(tools)
  await withTemporaryConsumer(async (root, signal) => {
    const scope = AbortSignal.any([outerSignal, signal])
    for (const fixture of await installUmbrellaFixtures(root, archives, versions, scope)) {
      if (fixture.variant === 'bare') {
        await checkPackedRootBundle(fixture.root)
        await checkPackedComposerBundle(fixture.root)
        continue
      }
      await installFixturePlugins(fixture.root, archives, scope)
      await buildPackedUmbrellaBrowser(fixture.root, fixture.variant)
      await run(['node', driver, fixture.root], tools, scope)
    }
  })
}

function smokeScript(
  releasePackages: readonly ReleasePackage[],
  packages: readonly PackageInfo[],
): string {
  const versions = Object.fromEntries(
    packages.map((packageInfo) => [packageInfo.manifest.name, packageInfo.manifest.version]),
  )
  const packageNames = releasePackages.map((releasePackage) => releasePackage.name)
  return (
    `import { readFile } from 'node:fs/promises'\n` +
    `import path from 'node:path'\n\n` +
    `const packages = ${JSON.stringify(releasePackages)}\n` +
    `const internalVersions = ${JSON.stringify(versions)}\n` +
    `const dependencySections = ['dependencies', 'optionalDependencies', 'peerDependencies']\n` +
    `for (const releasePackage of packages) {\n` +
    `  const module = await import(releasePackage.name)\n` +
    `  if (!module || typeof module !== 'object') throw new Error(\`Empty module: \${releasePackage.name}\`)\n` +
    `  const packagePath = path.join('node_modules', releasePackage.name, 'package.json')\n` +
    `  const manifest = JSON.parse(await readFile(packagePath, 'utf8'))\n` +
    `  if (manifest.name !== releasePackage.name || manifest.version !== releasePackage.version) {\n` +
    `    throw new Error(\`Unexpected manifest for \${releasePackage.name}\`)\n` +
    `  }\n` +
    `  for (const section of dependencySections) {\n` +
    `    for (const [name, specifier] of Object.entries(manifest[section] ?? {})) {\n` +
    `      if (!Object.hasOwn(internalVersions, name)) continue\n` +
    `      if (specifier.startsWith('workspace:')) throw new Error(\`Unresolved workspace dependency: \${name}\`)\n` +
    `      if (specifier !== internalVersions[name]) throw new Error(\`Unexpected internal dependency: \${name}@\${specifier}\`)\n` +
    `    }\n` +
    `  }\n` +
    `  console.log(\`imported \${releasePackage.name}\`)\n` +
    `}\n` +
    `console.log(\`verified \${packages.length} package entry points\`)\n` +
    `// Keep the generated source tied to the complete release set.\n` +
    `if (packages.map((item) => item.name).join('\0') !== ${JSON.stringify(packageNames.join('\0'))}) throw new Error('Package set changed')\n`
  )
}

function nodeGrammarSmokeScript(): string {
  return (
    `import { JAVASCRIPT_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/javascript'\n` +
    `import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'\n` +
    `import { Language, Parser } from 'web-tree-sitter'\n\n` +
    `await Parser.init()\n` +
    `const svelte = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((language) => language.id === 'svelte')\n` +
    `if (!svelte) throw new Error('The packed catalog is missing Svelte')\n` +
    `for (const [grammar, source] of [[JAVASCRIPT_TREE_SITTER_LANGUAGE, 'export const answer = 42;\\n'], [svelte, '<h1>Hello</h1>']]) {\n` +
    `  const assets = await grammar.load()\n` +
    `  if (!assets.highlightQuerySource) throw new Error('Missing queries for ' + grammar.id)\n` +
    `  const language = await Language.load(assets.wasmUrl)\n` +
    `  const parser = new Parser().setLanguage(language)\n` +
    `  const tree = parser.parse(source)\n` +
    `  if (!tree || tree.rootNode.hasError) throw new Error('Node grammar smoke failed for ' + grammar.id)\n` +
    `  tree.delete()\n` +
    `  parser.delete()\n` +
    `}\n` +
    `console.log('verified Node grammar loading for JavaScript and Svelte')\n`
  )
}

function bunWorkerSmokeScript(): string {
  return (
    `import { createEditorTextBuffer } from '@singapore-editor/core'\n` +
    `import { createEditorDocumentAnalysis } from '@singapore-editor/core/internals'\n` +
    `import { createHighlightingService } from '@singapore-editor/highlighting'\n` +
    `import { createShikiHighlighterProvider, createShikiWorkerOwner, editorThemeToShikiTheme, loadShikiGrammar } from '@singapore-editor/shiki'\n` +
    `import { createTreeSitterSyntaxProvider, createTreeSitterWorkerOwner } from '@singapore-editor/tree-sitter'\n` +
    `import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'\n\n` +
    `const jsonContribution = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'json')\n` +
    `const mdContribution = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'markdown')\n` +
    `if (!jsonContribution || !mdContribution) throw new Error('Missing JSON or Markdown contribution')\n` +
    `const worker = createTreeSitterWorkerOwner()\n` +
    `const provider = createTreeSitterSyntaxProvider({ workerOwner: worker })\n` +
    `provider.registerLanguage(jsonContribution)\n` +
    `provider.registerLanguage(mdContribution)\n` +
    `try {\n` +
    `  for (const [id, text] of [['json', '{"answer": 42}'], ['markdown', '# Title\\n\\n**bold**\\n']]) {\n` +
    `    const buffer = createEditorTextBuffer(text)\n` +
    `    const analysis = createEditorDocumentAnalysis({ buffer, documentId: \`smoke.\${id}\` })\n` +
    `    const lease = analysis.borrowStructural({ provider, languageId: id, syntaxMode: 'full' })\n` +
    `    if (!lease) throw new Error(\`Missing syntax lease for \${id}\`)\n` +
    `    try {\n` +
    `      const result = await lease.refresh(buffer.getTextSnapshot())\n` +
    `      if (result.captures.length === 0) throw new Error(\`No captures for \${id}\`)\n` +
    `    } finally {\n` +
    `      lease.dispose()\n` +
    `      analysis.dispose()\n` +
    `    }\n` +
    `  }\n` +
    `  console.log('verified Bun worker JSON and Markdown parsing')\n` +
    `} finally {\n` +
    `  await worker.dispose()\n` +
    `}\n` +
    `const highlighting = createHighlightingService()\n` +
    `try {\n` +
    `  const snippet = await highlighting.highlight('export const answer = 42\\n', { language: 'typescript' })\n` +
    `  if (snippet.tokens.length === 0) throw new Error('No VS Code highlight tokens from @singapore-editor/highlighting')\n` +
    `  console.log('verified Bun worker Tree-sitter VS Code highlighting (scope-compat)')\n` +
    `} finally {\n` +
    `  await highlighting.dispose()\n` +
    `}\n` +
    `const shikiWorker = createShikiWorkerOwner()\n` +
    `try {\n` +
    `  const shikiProvider = createShikiHighlighterProvider({\n` +
    `    workerOwner: shikiWorker,\n` +
    `    theme: 'dark',\n` +
    `    resolveLanguage: (language) => loadShikiGrammar(language),\n` +
    `    resolveTheme: async () => editorThemeToShikiTheme({ type: 'dark' }, { name: 'dark' }),\n` +
    `  })\n` +
    `  const buffer = createEditorTextBuffer('export const answer = 42\\n')\n` +
    `  const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'smoke.ts' })\n` +
    `  const lease = analysis.borrowHighlighter({ provider: shikiProvider, languageId: 'typescript' })\n` +
    `  if (!lease) throw new Error('Missing opt-in Shiki highlighter lease')\n` +
    `  try {\n` +
    `    const shikiResult = await lease.refresh(buffer.getTextSnapshot())\n` +
    `    if (shikiResult.tokens.length === 0) {\n` +
    `      throw new Error('No tokens from opt-in @singapore-editor/shiki')\n` +
    `    }\n` +
    `    console.log('verified Bun worker opt-in Shiki highlighting')\n` +
    `  } finally {\n` +
    `    lease.dispose()\n` +
    `    analysis.dispose()\n` +
    `  }\n` +
    `} finally {\n` +
    `  await shikiWorker.dispose()\n` +
    `}\n`
  )
}

function externalPeerDependencies(
  packages: readonly PackageInfo[],
  internalNames: ReadonlySet<string>,
): Record<string, string> {
  const peers: Record<string, string> = {}
  for (const packageInfo of packages) {
    for (const [name, range] of Object.entries(packageInfo.manifest.peerDependencies ?? {})) {
      if (internalNames.has(name)) continue
      peers[name] = range
    }
  }
  return peers
}

async function writeReleaseManifest(
  output: string,
  input: {
    readonly commit: string
    readonly tag: string
    readonly packages: readonly ReleasePackage[]
  },
): Promise<void> {
  const manifest: ReleaseManifest = {
    format: 'singapore-package-release',
    formatVersion: 1,
    repository: 'ShaulLavo/singapore',
    commit: input.commit,
    tag: input.tag,
    packageCount: input.packages.length,
    checksums: CHECKSUMS_FILE,
    packages: input.packages,
  }
  await writeFile(path.join(output, RELEASE_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)
}

async function writeChecksums(output: string, packages: readonly ReleasePackage[]): Promise<void> {
  const lines = packages
    .toSorted((first, second) => first.filename.localeCompare(second.filename))
    .map((releasePackage) => `${releasePackage.sha256}  ${releasePackage.filename}`)
  await writeFile(path.join(output, CHECKSUMS_FILE), `${lines.join('\n')}\n`)
}

async function readReleaseManifest(output: string): Promise<ReleaseManifest> {
  const content = await readFile(path.join(output, RELEASE_MANIFEST), 'utf8')
  return parseReleaseManifest(content)
}

function parsePackageJson(content: string, source: string): PackageJson {
  const value: unknown = JSON.parse(content)
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.version !== 'string') {
    throw new Error(`Invalid package manifest: ${source}`)
  }
  if (value.private !== undefined && typeof value.private !== 'boolean')
    throw new Error(`Invalid private flag in ${source}`)
  return {
    name: value.name,
    version: value.version,
    private: value.private === true,
    peerDependencies: parseStringMap(value.peerDependencies, source),
  }
}

function parseReleaseManifest(content: string): ReleaseManifest {
  const value: unknown = JSON.parse(content)
  if (!isRecord(value)) throw new Error(`Invalid release manifest in ${RELEASE_MANIFEST}`)
  if (value.format !== 'singapore-package-release' || value.formatVersion !== 1) {
    throw new Error(`Unsupported release manifest format in ${RELEASE_MANIFEST}`)
  }
  if (
    value.repository !== 'ShaulLavo/singapore' ||
    typeof value.commit !== 'string' ||
    typeof value.tag !== 'string' ||
    typeof value.packageCount !== 'number' ||
    value.checksums !== CHECKSUMS_FILE ||
    !Array.isArray(value.packages)
  ) {
    throw new Error(`Invalid release manifest in ${RELEASE_MANIFEST}`)
  }
  return {
    format: 'singapore-package-release',
    formatVersion: 1,
    repository: 'ShaulLavo/singapore',
    commit: value.commit,
    tag: value.tag,
    packageCount: value.packageCount,
    checksums: CHECKSUMS_FILE,
    packages: value.packages.map((item) => parseReleasePackage(item)),
  }
}

function parseReleasePackage(value: unknown): ReleasePackage {
  if (
    !isRecord(value) ||
    typeof value.directory !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.version !== 'string' ||
    typeof value.filename !== 'string' ||
    typeof value.sha256 !== 'string' ||
    typeof value.releaseUrl !== 'string'
  ) {
    throw new Error(`Invalid package entry in ${RELEASE_MANIFEST}`)
  }
  return {
    directory: value.directory,
    name: value.name,
    version: value.version,
    filename: value.filename,
    sha256: value.sha256,
    releaseUrl: value.releaseUrl,
  }
}

function parseStringMap(value: unknown, source: string): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined
  if (!isRecord(value)) throw new Error(`Invalid dependency map in ${source}`)
  const result: Record<string, string> = {}
  for (const [key, entryValue] of Object.entries(value)) {
    if (typeof entryValue !== 'string') throw new Error(`Invalid dependency map in ${source}`)
    result[key] = entryValue
  }
  return result
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function assertPackageSet(
  packages: readonly PackageInfo[],
  releasePackages: readonly ReleasePackage[],
  tag: string,
): void {
  const expected = packages.map(
    (packageInfo) =>
      `${packageInfo.directory}|${packageInfo.manifest.name}|${packageInfo.manifest.version}`,
  )
  const actual = releasePackages.map(
    (releasePackage) =>
      `${releasePackage.directory}|${releasePackage.name}|${releasePackage.version}`,
  )
  assertEqualArrays(actual, expected, 'release package set')

  const filenames = releasePackages.map((releasePackage) => releasePackage.filename)
  if (new Set(filenames).size !== filenames.length)
    throw new Error('Release package filenames are not unique')
  for (const releasePackage of releasePackages) {
    if (releasePackage.filename !== filenameFor(releasePackage)) {
      throw new Error(`Invalid release filename for ${releasePackage.name}`)
    }
    if (releasePackage.releaseUrl !== releaseUrl(tag, releasePackage.filename)) {
      throw new Error(`Invalid release URL for ${releasePackage.name}`)
    }
  }
}

async function assertChecksums(output: string, packages: readonly ReleasePackage[]): Promise<void> {
  const checksumsPath = path.join(output, CHECKSUMS_FILE)
  const lines = (await readFile(checksumsPath, 'utf8')).trimEnd().split('\n')
  const expectedFiles = packages.map((releasePackage) => releasePackage.filename).toSorted()
  const actualFiles: string[] = []
  const actualHashes = new Map<string, string>()

  for (const line of lines) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line)
    if (!match) throw new Error(`Invalid checksum line: ${line}`)
    const [, hash, filename] = match
    if (actualHashes.has(filename)) throw new Error(`Duplicate checksum for ${filename}`)
    actualFiles.push(filename)
    actualHashes.set(filename, hash)
  }

  assertEqualArrays(actualFiles.toSorted(), expectedFiles, CHECKSUMS_FILE)
  const tarballs = (await readdir(output, { withFileTypes: true })).filter((entry) =>
    entry.name.endsWith('.tgz'),
  )
  const unexpectedType = tarballs.find((entry) => !entry.isFile())
  if (unexpectedType) throw new Error(`Expected a regular file for ${unexpectedType.name}`)
  const actualTarballs = tarballs.map((entry) => entry.name).toSorted()
  assertEqualArrays(actualTarballs, expectedFiles, 'release tarballs')

  for (const releasePackage of packages) {
    const filePath = path.join(output, releasePackage.filename)
    const actualHash = await sha256For(filePath)
    if (actualHash !== releasePackage.sha256) {
      throw new Error(`Checksum mismatch for ${releasePackage.filename}`)
    }
    if (actualHash !== actualHashes.get(releasePackage.filename)) {
      throw new Error(`${CHECKSUMS_FILE} does not match ${releasePackage.filename}`)
    }
  }
}

function assertCommit(actual: string, expected: string | null): void {
  if (expected && actual !== expected)
    throw new Error(`Release commit ${actual} does not match ${expected}`)
}

function assertReleaseTag(commit: string, tag: string): void {
  const expectedTag = `${RELEASE_TAG_PREFIX}${commit}`
  if (tag !== expectedTag) throw new Error(`Release tag must be ${expectedTag}, got ${tag}`)
}

function assertEqualArrays(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  if (
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  )
    return
  throw new Error(
    `${label} mismatch\nExpected: ${expected.join(', ')}\nActual: ${actual.join(', ')}`,
  )
}

function filenameFor(manifest: Pick<PackageJson, 'name' | 'version'>): string {
  return `${manifest.name.replace(/^@/, '').replaceAll('/', '-')}-${manifest.version}.tgz`
}

function releaseUrl(tag: string, filename: string): string {
  return `https://github.com/ShaulLavo/singapore/releases/download/${tag}/${filename}`
}

async function sha256For(filePath: string): Promise<string> {
  const content = await Bun.file(filePath).arrayBuffer()
  return createHash('sha256').update(new Uint8Array(content)).digest('hex')
}

function argValue(name: string): string | null {
  const index = Bun.argv.indexOf(name)
  if (index === -1) return null
  const value = Bun.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`)
  return value
}

async function git(command: readonly string[]): Promise<string> {
  const process = Bun.spawn(['git'].concat(command), {
    cwd: repositoryRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  })
  const [exitCode, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ])
  if (exitCode === 0) return stdout.trim()
  throw new Error(`git ${command.join(' ')} failed: ${stderr.trim()}`)
}

async function run(command: string[], cwd: string, signal?: AbortSignal): Promise<void> {
  const process = Bun.spawn(command, {
    cwd,
    signal,
    stdin: 'inherit',
    stderr: 'inherit',
    stdout: 'inherit',
  })
  const exitCode = await process.exited
  if (exitCode === 0) return
  throw new Error(`Command failed in ${cwd}: ${command.join(' ')}`)
}

if (import.meta.main) await main()
