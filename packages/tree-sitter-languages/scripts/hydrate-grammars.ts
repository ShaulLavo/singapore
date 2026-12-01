import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

type LockedGrammar = {
  readonly id: string
  readonly file: string
  readonly filename: string
  readonly sha256: string
}

type LanguagesLock = {
  readonly languages: readonly {
    readonly id: string
    readonly files: readonly { readonly file: string; readonly sha256: string }[]
  }[]
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const grammarsDir = path.join(root, 'src/grammars')
const LOCK_FILES = [
  'languages.lock.json',
  'astro-build.lock.json',
  'sql-build.lock.json',
  'mdx-build.lock.json',
  'native-grammars-build.lock.json',
] as const

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

async function fileMatchesSha256(filepath: string, expectedSha256: string): Promise<boolean> {
  if (!existsSync(filepath)) return false
  return sha256(await readFile(filepath)) === expectedSha256
}

async function readExpectedGrammars(): Promise<readonly LockedGrammar[]> {
  const lock = JSON.parse(
    await readFile(path.join(root, 'languages.lock.json'), 'utf8'),
  ) as LanguagesLock
  const entries = new Map<string, LockedGrammar>()
  for (const language of lock.languages) {
    for (const file of language.files) {
      if (!file.file.startsWith('./grammars/') || !file.file.endsWith('.wasm')) continue
      const filename = path.basename(file.file)
      const existing = entries.get(filename)
      if (existing) {
        assert.equal(existing.sha256, file.sha256, `Conflicting SHA-256 for ${filename}`)
        continue
      }
      entries.set(filename, {
        id: language.id,
        file: file.file,
        filename,
        sha256: file.sha256,
      })
    }
  }
  const list = Array.from(entries.values())
  list.sort((a, b) => a.filename.localeCompare(b.filename, 'en'))
  return list
}

async function computeBundleKey(): Promise<string> {
  const hash = createHash('sha256')
  for (const file of LOCK_FILES) {
    hash.update(file)
    hash.update('\0')
    hash.update(await readFile(path.join(root, file)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

async function findMissing(
  expected: readonly LockedGrammar[],
  directory: string,
): Promise<readonly LockedGrammar[]> {
  const checks = await Promise.all(
    expected.map(async (entry) => ({
      entry,
      ok: await fileMatchesSha256(path.join(directory, entry.filename), entry.sha256),
    })),
  )
  return checks.filter((item) => !item.ok).map((item) => item.entry)
}

async function atomicInstall(
  sourcePath: string,
  targetDir: string,
  filename: string,
): Promise<void> {
  await mkdir(targetDir, { recursive: true })
  const tempName = `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}-${filename}`
  const tempPath = path.join(targetDir, tempName)
  try {
    await copyFile(sourcePath, tempPath)
    await rename(tempPath, path.join(targetDir, filename))
  } catch (error) {
    await rm(tempPath, { force: true })
    throw error
  }
}

async function stageFromLocalCache(
  missing: readonly LockedGrammar[],
  cacheDir: string,
  stagingDir: string,
): Promise<readonly LockedGrammar[]> {
  const stillMissing: LockedGrammar[] = []
  for (const entry of missing) {
    const cached = path.join(cacheDir, entry.filename)
    if (await fileMatchesSha256(cached, entry.sha256)) {
      await copyFile(cached, path.join(stagingDir, entry.filename))
      continue
    }
    stillMissing.push(entry)
  }
  return stillMissing
}

async function collectWasmFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await collectWasmFiles(full)))
      continue
    }
    if (entry.isFile() && entry.name.endsWith('.wasm')) files.push(full)
  }
  return files
}

async function defaultBundleUrl(): Promise<string> {
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
    readonly version: string
  }
  return `https://registry.npmjs.org/@singapore-editor/tree-sitter-languages/-/tree-sitter-languages-${manifest.version}.tgz`
}

async function stageFromRemoteBundle(
  missing: readonly LockedGrammar[],
  stagingDir: string,
  scratchDir: string,
): Promise<readonly LockedGrammar[]> {
  if (process.env.SINGAPORE_GRAMMAR_HYDRATE_MODE === 'rebuild') return missing
  const url = process.env.SINGAPORE_GRAMMAR_BUNDLE_URL || (await defaultBundleUrl())
  let response: Response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  } catch {
    return missing
  }
  if (!response.ok) return missing

  const archivePath = path.join(scratchDir, 'bundle.tgz')
  const extractDir = path.join(scratchDir, 'extracted')
  await mkdir(extractDir, { recursive: true })
  await writeFile(archivePath, Buffer.from(await response.arrayBuffer()))
  const tar = spawnSync('tar', ['-xzf', archivePath, '-C', extractDir], { encoding: 'utf8' })
  if (tar.status !== 0) return missing

  const bySha = new Map<string, LockedGrammar[]>()
  for (const entry of missing) {
    const group = bySha.get(entry.sha256)
    if (group) group.push(entry)
    else bySha.set(entry.sha256, [entry])
  }
  for (const wasmPath of await collectWasmFiles(extractDir)) {
    const digest = sha256(await readFile(wasmPath))
    const entries = bySha.get(digest)
    if (!entries) continue
    for (const entry of entries) {
      await copyFile(wasmPath, path.join(stagingDir, entry.filename))
    }
    bySha.delete(digest)
  }
  return Array.from(bySha.values()).flat()
}

function runBuilder(command: string, args: readonly string[]): void {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  assert.equal(result.status, 0, `${command} ${args.join(' ')} failed`)
}

function rebuildMissingGrammars(missing: readonly LockedGrammar[], stagingDir: string): void {
  if (missing.length === 0) return
  const missingIds = new Set(missing.map((entry) => entry.id))
  if (missingIds.delete('astro')) {
    runBuilder('node', ['scripts/build-grammars.mjs', '--hydrate', stagingDir])
  }
  if (missingIds.delete('sql')) {
    runBuilder('node', ['scripts/build-sql.mjs', '--hydrate', stagingDir])
  }
  if (missingIds.delete('mdx')) {
    runBuilder('node', ['scripts/build-mdx.mjs', '--hydrate', stagingDir])
  }
  if (missingIds.size > 0) {
    const ids = Array.from(missingIds)
    ids.sort()
    runBuilder('bun', [
      'scripts/build-native-grammars.ts',
      '--hydrate',
      stagingDir,
      '--only',
      ids.join(','),
    ])
  }
}

async function main(): Promise<void> {
  const expected = await readExpectedGrammars()
  const missing = await findMissing(expected, grammarsDir)
  if (missing.length === 0) return

  const bundleKey = await computeBundleKey()
  const cacheRoot =
    process.env.SINGAPORE_GRAMMAR_CACHE_DIR ||
    path.join(homedir(), '.cache', 'singapore', 'tree-sitter-grammars')
  const cacheDir = path.join(cacheRoot, bundleKey)
  const scratchDir = await mkdtemp(path.join(tmpdir(), 'singapore-grammars-hydrate-'))
  const stagingDir = path.join(scratchDir, 'staging')
  await mkdir(stagingDir, { recursive: true })

  try {
    let remaining = await stageFromLocalCache(missing, cacheDir, stagingDir)
    if (remaining.length > 0) {
      remaining = await stageFromRemoteBundle(remaining, stagingDir, scratchDir)
    }
    if (remaining.length > 0) {
      rebuildMissingGrammars(remaining, stagingDir)
    }

    for (const entry of missing) {
      const staged = path.join(stagingDir, entry.filename)
      assert.ok(
        await fileMatchesSha256(staged, entry.sha256),
        `Hydrated grammar failed SHA-256 verification: ${entry.filename}`,
      )
      await atomicInstall(staged, cacheDir, entry.filename)
      await atomicInstall(staged, grammarsDir, entry.filename)
    }
    console.log(`Hydrated ${missing.length} Tree-sitter grammar binaries into src/grammars/`)
  } finally {
    await rm(scratchDir, { recursive: true, force: true })
  }
}

await main()
