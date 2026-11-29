import { appendFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  createReleaseArtifacts,
  PUBLICATION_ORDER,
  readPackageInfos,
  releaseVersionsIntroduced,
  validateArtifacts,
} from './release-tarballs'

const repositoryRoot = path.resolve(import.meta.dirname, '..')
const args = new Set(Bun.argv.slice(2))
const output = path.resolve(repositoryRoot, argValue('--out') ?? 'release')
const dryRun = args.has('--dry-run')
const tagRelease = args.has('--tag-release') && !dryRun
const tag = argValue('--tag') ?? 'latest'
const access = argValue('--access') ?? 'public'
const registry = argValue('--registry') ?? 'https://registry.npmjs.org/'
const fromPackage = argValue('--from')
const expectedCommit = process.env.GITHUB_SHA ?? null

interface PackageManifest {
  readonly name: string
  readonly version: string
}

type PackageLocation = PackageManifest & { readonly directory: string }

async function main(): Promise<void> {
  if (args.has('--prepare')) {
    await prepareIfUnpublished()
    return
  }
  const release = await validateArtifacts(output, expectedCommit, null)
  const packages = packagesToPublish(release.packages)
  if (!dryRun && process.env.CI !== 'true') await assertPublishPrerequisites(packages[0].name)
  const pending = await unpublishedPackages(packages)
  if (pending.length === 0 && !tagRelease) return
  const introduced = await releaseVersionsIntroduced(packages)
  assertVersionsIntroduced(pending, introduced)

  for (const releasePackage of pending) {
    await publishTarball(path.join(output, releasePackage.filename))
  }
  if (tagRelease) await tagIntroducedVersions(introduced)
}

async function prepareIfUnpublished(): Promise<void> {
  const packages = (await readPackageInfos()).map(({ directory, manifest }) => ({
    directory,
    ...manifest,
  }))
  const pending = await unpublishedPackages(packages)
  if (pending.length === 0) {
    console.log('All package versions are already published')
    return
  }
  assertVersionsIntroduced(pending, await releaseVersionsIntroduced(pending))
  if (process.env.GITHUB_ACTIONS === 'true') await installReleaseBrowser()
  await createReleaseArtifacts(output, expectedCommit, null)
}

function assertVersionsIntroduced<T extends PackageManifest>(
  pending: readonly T[],
  introduced: readonly T[],
): void {
  const eligible = new Set(introduced)
  const carried = pending.find((manifest) => !eligible.has(manifest))
  if (!carried) return
  throw new Error(
    `Unpublished ${specFor(carried)} belongs to an earlier release commit. Retry from the commit that introduced this version.`,
  )
}

async function tagIntroducedVersions(packages: readonly PackageManifest[]): Promise<void> {
  const output = process.env.CHANGESETS_OUTPUT
  if (output) await writeFile(output, '')
  const tags = await runCaptured(['git', 'tag', '--list'])
  if (tags.exitCode !== 0) throw new Error(`Could not list release tags: ${tags.stderr.trim()}`)
  const existing = new Set(tags.stdout.split('\n'))
  for (const manifest of packages) {
    const tagName = specFor(manifest)
    if (existing.has(tagName)) continue
    await run(['git', 'tag', '-a', '-m', tagName, tagName])
    if (output) {
      const event = { type: 'git-tag', tag: tagName, packageName: manifest.name }
      await appendFile(output, `${JSON.stringify(event)}\n`)
    }
  }
}

async function unpublishedPackages<T extends PackageManifest>(
  packages: readonly T[],
): Promise<T[]> {
  const pending: T[] = []
  for (const manifest of packages) {
    if (await isPackagePublished(manifest))
      console.log(`${specFor(manifest)} is already published, skipping`)
    else pending.push(manifest)
  }
  return pending
}

function packagesToPublish<T extends PackageLocation>(
  manifests: readonly T[],
): readonly [T, ...T[]] {
  const byDirectory = new Map(manifests.map((manifest) => [manifest.directory, manifest]))
  const ordered = PUBLICATION_ORDER.flatMap((directory) => {
    const manifest = byDirectory.get(directory)
    return manifest ? [manifest] : []
  })
  const start =
    fromPackage === null
      ? 0
      : ordered.findIndex(
          (manifest) => manifest.name === fromPackage || manifest.directory === fromPackage,
        )
  const [first, ...remaining] = ordered.slice(start)
  if (start < 0 || !first) throw new Error(`No package matched --from ${fromPackage}`)
  return [first, ...remaining]
}

function argValue(name: string): string | null {
  const index = Bun.argv.indexOf(name)
  if (index === -1) return null
  const value = Bun.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`)
  return value
}

async function installReleaseBrowser(): Promise<void> {
  await run([
    'packages/tree-sitter/node_modules/.bin/playwright',
    'install',
    '--with-deps',
    'chromium',
    'chromium-headless-shell',
  ])
}

async function publishTarball(tarballPath: string): Promise<void> {
  const command = [
    'npm',
    'publish',
    tarballPath,
    '--ignore-scripts',
    '--registry',
    registry,
    '--tag',
    tag,
    '--access',
    access,
  ]
  if (process.env.GITHUB_ACTIONS === 'true') {
    command.push('--provenance')
  } else if (dryRun) {
    command.push('--provenance=false')
  }

  await run(dryRun ? command.concat(['--dry-run']) : command)
}

async function assertPublishPrerequisites(packageName: string): Promise<void> {
  const username = await npmUsername()
  const scope = /^@([^/]+)\//.exec(packageName)?.[1]
  if (!scope) throw new Error(`Expected ${packageName} to be a scoped package name`)
  if (username === scope) return
  const membership = await runCaptured([
    'npm',
    'org',
    'ls',
    scope,
    username,
    '--registry',
    registry,
  ])
  if (membership.exitCode === 0) return

  throw new Error(
    `npm user ${username} cannot publish @${scope}/* packages. ` +
      `Create the npm org/user "${scope}" or add ${username} to that org, then rerun.`,
  )
}

async function npmUsername(): Promise<string> {
  const result = await runCaptured(['npm', 'whoami', '--registry', registry])
  if (result.exitCode === 0) return result.stdout.trim()

  throw new Error(
    'npm is not logged in for publishing. Run `npm login --registry https://registry.npmjs.org/`, then rerun.',
  )
}

function specFor(manifest: PackageManifest): string {
  return `${manifest.name}@${manifest.version}`
}

async function isPackagePublished(manifest: PackageManifest): Promise<boolean> {
  const spec = specFor(manifest)
  const { exitCode, stdout, stderr } = await runCaptured([
    'npm',
    'view',
    spec,
    'version',
    '--json',
    '--registry',
    registry,
  ])
  if (exitCode === 0 && stdout.trim() === JSON.stringify(manifest.version)) return true
  if (exitCode !== 0 && /^npm (?:ERR!|error) code E404\s*$/m.test(stderr)) return false
  throw new Error(
    `Could not determine publication status for ${spec}: ${stderr.trim() || stdout.trim()}`,
  )
}

async function runCaptured(
  command: readonly string[],
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  const process = Bun.spawn(command, {
    cwd: repositoryRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  })
  const [exitCode, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ])
  return { exitCode, stdout, stderr }
}

async function run(command: readonly string[]): Promise<void> {
  const process = Bun.spawn(command, {
    cwd: repositoryRoot,
    stdin: 'inherit',
    stderr: 'inherit',
    stdout: 'inherit',
  })
  const exitCode = await process.exited
  if (exitCode === 0) return

  throw new Error(`Command failed: ${command.join(' ')}`)
}

await main()
