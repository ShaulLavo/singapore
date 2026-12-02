import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runTreeSitter } from './tree-sitter-cli.mjs'

/** One grammar built from its pinned upstream archive, with its highlight query adapted here. */
export type PinnedGrammarBuild = {
  /** Key in `languages.json` and stem of every file the build writes. */
  readonly id: string
  /** How messages name the grammar. */
  readonly label: string
  /** A patch under `patches/` applied to the source before generating; its hash goes in the lock. */
  readonly patchFile?: string
  /** Hashes the hand-written external scanner into the lock too. */
  readonly lockScanner?: boolean
  /** Runs the grammar's own corpus tests before building the WASM. */
  readonly runCorpusTests?: boolean
  readonly adaptQuery: (upstreamQuery: string) => string
}

type SourceEntry = {
  readonly repository: string
  readonly revision: string
  readonly queryRevision: string
  readonly compiler: string
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const hash = (bytes: string | Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex')

/**
 * Downloads, builds and records the grammar, or with `--check` / `--hydrate <dir>` verifies that the
 * committed outputs match what the pinned source builds into (hydrate also writes the WASM there).
 */
export async function buildPinnedGrammar(build: PinnedGrammarBuild): Promise<void> {
  const hydrateDir = hydrateDirectory(process.argv)
  const checkOnly = process.argv.includes('--check') || hydrateDir !== null
  const { sources } = JSON.parse(await readFile(resolve(root, 'languages.json'), 'utf8')) as {
    readonly sources: Readonly<Record<string, SourceEntry>>
  }
  const source = sources[build.id]
  assert(source, `languages.json has no source for ${build.id}`)
  const scratchRoot = tmpdir()
  await mkdir(scratchRoot, { recursive: true })
  const scratch = await mkdtemp(resolve(scratchRoot, `native-${build.id}-build-`))

  try {
    const outputs = await buildOutputs(build, source, scratch, checkOnly)
    await writeOutputs(build, outputs, { checkOnly, hydrateDir })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** The directory after `--hydrate`, or null without the flag; the flag without one is an error. */
function hydrateDirectory(argv: readonly string[]): string | null {
  const index = argv.indexOf('--hydrate')
  if (index < 0) return null
  const directory = argv[index + 1]
  assert(directory && !directory.startsWith('-'), 'Missing --hydrate output directory')
  return directory
}

async function buildOutputs(
  build: PinnedGrammarBuild,
  source: SourceEntry,
  scratch: string,
  checkOnly: boolean,
): Promise<Map<string, Buffer>> {
  const run = (command: string, args: readonly string[]): void => {
    const result = spawnSync(command, args, { cwd: scratch, encoding: 'utf8' })
    assert.equal(result.status, 0, `${command}: ${result.stderr}`)
  }
  const cliVersion = runTreeSitter(['--version'], scratch)
  assert(/^tree-sitter 0[.]27[.]0(?: |$)/.test(cliVersion), `Unexpected compiler: ${cliVersion}`)
  const response = await fetch(`${source.repository}/archive/${source.revision}.tar.gz`)
  assert(response.ok, `${build.label} source download: ${response.status}`)
  const archive = Buffer.from(await response.arrayBuffer())
  if (checkOnly) {
    const lockPath = resolve(root, `${build.id}-build.lock.json`)
    const recorded = JSON.parse(await readFile(lockPath, 'utf8')) as { archiveSha256: string }
    assert.equal(
      hash(archive),
      recorded.archiveSha256,
      `${build.label} source archive differs from lock`,
    )
  }
  await writeFile(resolve(scratch, 'source.tar.gz'), archive)
  run('tar', ['xf', 'source.tar.gz', '--strip-components=1'])
  const patch = build.patchFile ? await readFile(resolve(root, 'patches', build.patchFile)) : null
  if (patch) {
    await writeFile(resolve(scratch, 'source.patch'), patch)
    run('patch', ['-p1', '-i', 'source.patch'])
  }
  runTreeSitter(['generate'], scratch)
  if (build.runCorpusTests) runTreeSitter(['test'], scratch)
  const wasmName = `tree-sitter-${build.id}.wasm`
  runTreeSitter(['build', '--wasm', '.', '-o', wasmName], scratch)

  const parser = await readFile(resolve(scratch, 'src/parser.c'))
  const upstreamQuery = await readFile(resolve(scratch, 'queries/highlights.scm'), 'utf8')
  const query = build.adaptQuery(upstreamQuery)
  const wasm = await readFile(resolve(scratch, wasmName))
  const license = await readFile(resolve(scratch, 'LICENSE'))
  // Key order is the lock file's byte layout, which `--check` compares.
  const lock: Record<string, unknown> = {
    repository: source.repository,
    revision: source.revision,
    archiveSha256: hash(archive),
    parserSha256: hash(parser),
  }
  if (patch) lock.patchSha256 = hash(patch)
  if (build.lockScanner) {
    lock.scannerSha256 = hash(await readFile(resolve(scratch, 'src/scanner.c')))
  }
  Object.assign(lock, {
    parserABI: Number(parser.toString().match(/#define LANGUAGE_VERSION (\d+)/)?.[1]),
    compiler: source.compiler,
    cliVersion,
    wasmSha256: hash(wasm),
    querySources: [
      {
        file: 'queries/highlights.scm',
        revision: source.queryRevision,
        sha256: hash(upstreamQuery),
      },
    ],
    adaptedQuerySha256: hash(query),
    licenseSha256: hash(license),
  })
  return new Map([
    [`src/grammars/${wasmName}`, wasm],
    [`src/queries/${build.id}-highlights.scm`, Buffer.from(query)],
    [`notices/${build.id}.txt`, Buffer.from(license.toString().replaceAll('\r\n', '\n'))],
    [`${build.id}-build.lock.json`, Buffer.from(JSON.stringify(lock, null, 2) + '\n')],
  ])
}

async function writeOutputs(
  build: PinnedGrammarBuild,
  outputs: ReadonlyMap<string, Buffer>,
  mode: { readonly checkOnly: boolean; readonly hydrateDir: string | null },
): Promise<void> {
  const wasmFile = `src/grammars/tree-sitter-${build.id}.wasm`
  for (const [file, bytes] of outputs) {
    const path = resolve(root, file)
    if (mode.hydrateDir && file === wasmFile) {
      await mkdir(mode.hydrateDir, { recursive: true })
      await writeFile(resolve(mode.hydrateDir, `tree-sitter-${build.id}.wasm`), bytes)
      continue
    }
    if (mode.checkOnly) {
      assert.deepEqual(await readFile(path), bytes, `${build.label} build differs: ${file}`)
      continue
    }
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, bytes)
  }
}
