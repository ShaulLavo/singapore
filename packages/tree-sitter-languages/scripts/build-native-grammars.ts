import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runTreeSitter } from './tree-sitter-cli.mjs'

type NativeGrammarSpec = {
  readonly id: string
  readonly subpath?: string
  readonly patchFile?: string
  readonly generateAbi?: number
  readonly licenseFile: string
  readonly queryFiles?: readonly string[]
}

type SourceEntry = {
  readonly repository: string
  readonly revision: string
  readonly compiler: string
}

type LockEntry = {
  readonly id: string
  readonly repository: string
  readonly revision: string
  readonly archiveSha256: string
  readonly parserSha256: string
  readonly patchSha256?: string
  readonly parserABI: number
  readonly compiler: string
  readonly cliVersion: string
  readonly wasmSha256: string
  readonly licenseSha256: string
}

const NATIVE_GRAMMARS: readonly NativeGrammarSpec[] = [
  { id: 'bibtex', licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  { id: 'clojure', licenseFile: 'COPYING.txt', queryFiles: ['queries/highlights.scm'] },
  { id: 'dart', licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  { id: 'diff', licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  { id: 'dockerfile', licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  { id: 'gleam', licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  { id: 'graphql', licenseFile: 'LICENSE', queryFiles: ['queries/graphql/highlights.scm'] },
  { id: 'ini', licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  { id: 'jsonc', licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  { id: 'latex', licenseFile: 'LICENSE' },
  { id: 'nix', licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  {
    id: 'objective-cpp',
    patchFile: 'patches/objcpp-scanner-c.patch',
    licenseFile: 'LICENSE',
  },
  { id: 'prisma', licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  { id: 'scss', generateAbi: 14, licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  { id: 'swift', licenseFile: 'LICENSE', queryFiles: ['queries/highlights.scm'] },
  { id: 'typst', licenseFile: 'LICENSE', queryFiles: ['queries/typst/highlights.scm'] },
  {
    id: 'vue',
    licenseFile: 'LICENSE',
    queryFiles: [
      'queries/html_tags/highlights.scm',
      'queries/vue/highlights.scm',
      'queries/vue/injections.scm',
    ],
  },
  {
    id: 'xml',
    subpath: 'xml',
    licenseFile: 'LICENSE',
    queryFiles: ['queries/xml/highlights.scm'],
  },
]

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(await readFile(resolve(root, 'languages.json'), 'utf8')) as {
  readonly sources: Readonly<Record<string, SourceEntry>>
}
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const argValue = (flag: string): string | null => {
  const index = process.argv.indexOf(flag)
  return index >= 0 ? (process.argv[index + 1] ?? null) : null
}

const isCheck = process.argv.includes('--check')
const hydrateDir = argValue('--hydrate')
const onlyArg = argValue('--only')
const onlyIds = onlyArg
  ? new Set(
      onlyArg
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    )
  : null
const extractQueriesDir = argValue('--extract-queries')

const run = (command: string, args: readonly string[], cwd: string): void => {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, `${command} ${args.join(' ')}: ${result.stderr}`)
}

const applyOptionalPatch = async (
  spec: NativeGrammarSpec,
  workDir: string,
): Promise<string | undefined> => {
  if (!spec.patchFile) return undefined
  const patchBytes = await readFile(resolve(root, spec.patchFile))
  const patchTarget = resolve(workDir, 'local.patch')
  await writeFile(patchTarget, patchBytes)
  run('patch', ['-p1', '-i', patchTarget], workDir)
  return hash(patchBytes)
}

const extractOptionalQueries = async (spec: NativeGrammarSpec, workDir: string): Promise<void> => {
  if (!extractQueriesDir || !spec.queryFiles) return
  await mkdir(extractQueriesDir, { recursive: true })
  for (const rel of spec.queryFiles) {
    const content = await readFile(resolve(workDir, rel), 'utf8')
    const outName = `${spec.id}__${rel.replaceAll('/', '__')}`
    await writeFile(resolve(extractQueriesDir, outName), content)
  }
}

const writeOrCheckArtifact = async (
  spec: NativeGrammarSpec,
  wasm: Buffer,
  license: Buffer,
  abi: number,
): Promise<void> => {
  const noticeDest = resolve(root, `notices/${spec.id}.txt`)
  if (hydrateDir) {
    assert.deepEqual(await readFile(noticeDest), license, `Notice differs: ${spec.id}`)
    await mkdir(hydrateDir, { recursive: true })
    await writeFile(resolve(hydrateDir, `tree-sitter-${spec.id}.wasm`), wasm)
    return
  }
  const wasmDest = resolve(root, `src/grammars/tree-sitter-${spec.id}.wasm`)
  if (isCheck) {
    assert.deepEqual(await readFile(wasmDest), wasm, `WASM differs: ${spec.id}`)
    assert.deepEqual(await readFile(noticeDest), license, `Notice differs: ${spec.id}`)
    return
  }
  await mkdir(dirname(wasmDest), { recursive: true })
  await mkdir(dirname(noticeDest), { recursive: true })
  await writeFile(wasmDest, wasm)
  await writeFile(noticeDest, license)
  console.log(`Built ${spec.id} (ABI ${abi}, ${(wasm.length / 1024).toFixed(0)} KB)`)
}

type NativeBuildLockFile = {
  readonly schemaVersion: 1
  readonly grammars: readonly LockEntry[]
}

const readRecordedLocks = async (): Promise<ReadonlyMap<string, LockEntry>> => {
  const lockPath = resolve(root, 'native-grammars-build.lock.json')
  const existing = JSON.parse(await readFile(lockPath, 'utf8')) as NativeBuildLockFile
  return new Map(existing.grammars.map((entry) => [entry.id, entry]))
}

const mergeLockEntries = (
  existing: readonly LockEntry[],
  updated: readonly LockEntry[],
): readonly LockEntry[] => {
  const byId = new Map(existing.map((entry) => [entry.id, entry]))
  for (const entry of updated) byId.set(entry.id, entry)
  return NATIVE_GRAMMARS.map((spec) => byId.get(spec.id)).filter(
    (entry): entry is LockEntry => entry !== undefined,
  )
}

const assertLockedEntriesMatch = (
  recordedById: ReadonlyMap<string, LockEntry>,
  locks: readonly LockEntry[],
): void => {
  for (const entry of locks) {
    assert.deepEqual(recordedById.get(entry.id), entry, `Native build lock differs: ${entry.id}`)
  }
}

const writeOrCheckLock = async (
  locks: readonly LockEntry[],
  recordedById: ReadonlyMap<string, LockEntry> | null,
): Promise<void> => {
  const lockPath = resolve(root, 'native-grammars-build.lock.json')
  const checkOnly = isCheck || hydrateDir !== null
  if (onlyIds && checkOnly) {
    assertLockedEntriesMatch(recordedById ?? (await readRecordedLocks()), locks)
    return
  }
  if (onlyIds) {
    const existing = JSON.parse(await readFile(lockPath, 'utf8')) as NativeBuildLockFile
    const merged = mergeLockEntries(existing.grammars, locks)
    const lockText = JSON.stringify({ schemaVersion: 1, grammars: merged }, null, 2) + '\n'
    await writeFile(lockPath, lockText)
    return
  }
  const lockText = JSON.stringify({ schemaVersion: 1, grammars: locks }, null, 2) + '\n'
  if (checkOnly) {
    assert.equal(await readFile(lockPath, 'utf8'), lockText, 'Native build lock differs')
    return
  }
  await writeFile(lockPath, lockText)
}

const buildOne = async (
  spec: NativeGrammarSpec,
  scratchRoot: string,
  cliVersion: string,
  expectedArchiveSha256: string | null,
): Promise<{ readonly lock: LockEntry; readonly wasm: Buffer; readonly license: Buffer }> => {
  const source = manifest.sources[spec.id]
  assert(source, `Missing source entry in languages.json: ${spec.id}`)
  const workDir = resolve(scratchRoot, spec.id)
  await mkdir(workDir, { recursive: true })
  const response = await fetch(`${source.repository}/archive/${source.revision}.tar.gz`)
  assert(response.ok, `${spec.id} source download: ${response.status}`)
  const archive = Buffer.from(await response.arrayBuffer())
  if (expectedArchiveSha256 !== null) {
    assert.equal(
      hash(archive),
      expectedArchiveSha256,
      `${spec.id} source archive differs from lock`,
    )
  }
  await writeFile(resolve(workDir, 'source.tar.gz'), archive)
  run('tar', ['xf', 'source.tar.gz', '--strip-components=1'], workDir)

  const patchSha256 = await applyOptionalPatch(spec, workDir)
  const buildDir = spec.subpath ? resolve(workDir, spec.subpath) : workDir
  if (spec.generateAbi !== undefined) {
    runTreeSitter(['generate', '--abi', String(spec.generateAbi)], buildDir)
  } else if (!existsSync(resolve(buildDir, 'src/parser.c'))) {
    runTreeSitter(['generate'], buildDir)
  }
  const wasmPath = resolve(workDir, `tree-sitter-${spec.id}.wasm`)
  runTreeSitter(['build', '--wasm', buildDir, '-o', wasmPath], buildDir)

  const parser = await readFile(resolve(buildDir, 'src/parser.c'))
  const wasm = await readFile(wasmPath)
  const rawLicense = await readFile(resolve(workDir, spec.licenseFile), 'utf8')
  const license = Buffer.from(rawLicense.replaceAll('\r\n', '\n'))
  await extractOptionalQueries(spec, workDir)

  return {
    wasm,
    license,
    lock: {
      id: spec.id,
      repository: source.repository,
      revision: source.revision,
      archiveSha256: hash(archive),
      parserSha256: hash(parser),
      ...(patchSha256 ? { patchSha256 } : {}),
      parserABI: Number(parser.toString().match(/#define LANGUAGE_VERSION (\d+)/)?.[1]),
      compiler: source.compiler,
      cliVersion,
      wasmSha256: hash(wasm),
      licenseSha256: hash(license),
    },
  }
}

const buildAndRecordOne = async (
  spec: NativeGrammarSpec,
  scratch: string,
  cliVersion: string,
  recordedById: ReadonlyMap<string, LockEntry> | null,
): Promise<LockEntry> => {
  const expectedArchiveSha256 = recordedById
    ? (recordedById.get(spec.id)?.archiveSha256 ?? '')
    : null
  const { lock, wasm, license } = await buildOne(spec, scratch, cliVersion, expectedArchiveSha256)
  await writeOrCheckArtifact(spec, wasm, license, lock.parserABI)
  return lock
}

type WorkerState = {
  readonly selected: readonly NativeGrammarSpec[]
  readonly scratch: string
  readonly cliVersion: string
  readonly recordedById: ReadonlyMap<string, LockEntry> | null
  readonly results: (LockEntry | undefined)[]
  nextIndex: number
  failed: boolean
}

const runWorker = async (state: WorkerState): Promise<void> => {
  while (!state.failed && state.nextIndex < state.selected.length) {
    const index = state.nextIndex
    state.nextIndex += 1
    try {
      state.results[index] = await buildAndRecordOne(
        state.selected[index]!,
        state.scratch,
        state.cliVersion,
        state.recordedById,
      )
    } catch (error) {
      state.failed = true
      throw error
    }
  }
}

const buildSelected = async (
  selected: readonly NativeGrammarSpec[],
  scratch: string,
  cliVersion: string,
  recordedById: ReadonlyMap<string, LockEntry> | null,
): Promise<readonly LockEntry[]> => {
  const state: WorkerState = {
    selected,
    scratch,
    cliVersion,
    recordedById,
    results: Array.from<LockEntry | undefined>({ length: selected.length }),
    nextIndex: 0,
    failed: false,
  }
  const workers = Array.from({ length: Math.min(4, selected.length) }, () => runWorker(state))
  const settled = await Promise.allSettled(workers)
  const rejection = settled.find(
    (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
  )
  if (rejection) throw rejection.reason
  return state.results.filter((entry): entry is LockEntry => entry !== undefined)
}

const main = async (): Promise<void> => {
  const scratchBase = tmpdir()
  await mkdir(scratchBase, { recursive: true })
  const scratch = await mkdtemp(resolve(scratchBase, 'native-grammars-batch-'))
  try {
    const cliVersion = runTreeSitter(['--version'], scratch)
    assert(/^tree-sitter 0[.]27[.]0(?: |$)/.test(cliVersion), `Unexpected compiler: ${cliVersion}`)

    const selected = onlyIds
      ? NATIVE_GRAMMARS.filter((spec) => onlyIds.has(spec.id))
      : NATIVE_GRAMMARS
    assert(selected.length > 0, `Unknown grammar id: ${onlyArg}`)
    if (onlyIds) assert.equal(selected.length, onlyIds.size, `Unknown grammar id in: ${onlyArg}`)

    const recordedById = isCheck || hydrateDir !== null ? await readRecordedLocks() : null
    const locks = await buildSelected(selected, scratch, cliVersion, recordedById)
    await writeOrCheckLock(locks, recordedById)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

await main()
