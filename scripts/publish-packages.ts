import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { releaseCanAdvanceLatest } from './release-mode'
import {
  createReleaseArtifacts,
  PUBLICATION_ORDER,
  readPackageInfos,
  releaseVersionsIntroduced,
  stagedReleaseWorkspaces,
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
  const staged = await stagedReleaseWorkspaces()
  if (staged.length > 0)
    throw new Error(`Release set contains private workspaces: ${staged.join(', ')}`)
  if (args.has('--prepare')) {
    await prepareIfUnpublished()
    return
  }
  const release = await validateArtifacts(output, expectedCommit, null)
  const packages = packagesToPublish(release.packages)
  if (!dryRun && process.env.CI !== 'true') await assertPublishPrerequisites(packages[0].name)
  const pending = await unpublishedPackages(packages)
  const introduced = await releaseVersionsIntroduced(packages)
  assertVersionsIntroduced(pending, introduced)

  for (const releasePackage of pending) await publishVersion(releasePackage, release.commit)
  if (tagRelease) await tagIntroducedVersions(introduced, release.commit)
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

async function tagIntroducedVersions(
  packages: readonly PackageLocation[],
  commit: string,
): Promise<void> {
  const tags = await runCaptured(['git', 'tag', '--list'])
  if (tags.exitCode !== 0) throw new Error(`Could not list release tags: ${tags.stderr.trim()}`)
  const existing = new Set(tags.stdout.split('\n'))
  const hosted = process.env.GITHUB_ACTIONS === 'true'
  for (const manifest of packages) {
    const tagName = specFor(manifest)
    const tagRef = `refs/tags/${tagName}`
    if (existing.has(tagName)) await assertTagCommit(tagRef, commit)
    else await run(['git', 'tag', '-a', '-m', tagName, tagName, commit])
    if (hosted) await publishGitHubRelease(manifest, tagRef, commit)
  }
}

async function assertTagCommit(tagRef: string, commit: string): Promise<void> {
  const target = await runCaptured(['git', 'rev-parse', `${tagRef}^{commit}`])
  if (target.exitCode === 0 && target.stdout.trim() === commit) return
  throw new Error(`${tagRef} does not point at release commit ${commit}`)
}

async function publishGitHubRelease(
  manifest: PackageLocation,
  tagRef: string,
  commit: string,
): Promise<void> {
  await run(['git', 'push', 'origin', tagRef])
  const changelog = path.join(repositoryRoot, manifest.directory, 'CHANGELOG.md')
  if (!existsSync(changelog)) return

  const tagName = specFor(manifest)
  const repo = process.env.GITHUB_REPOSITORY
  if (!repo) throw new Error('GITHUB_REPOSITORY is required to publish GitHub releases')
  const prerelease = manifest.version.includes('-')
  const ref = process.env.GITHUB_REF ?? ''
  const latest = prerelease || ref !== 'refs/heads/main' ? null : await readLatestReleaseTag(repo)
  const advance =
    !prerelease &&
    latest !== tagName &&
    (await releaseCanAdvanceLatest(repositoryRoot, ref, latest, commit))
  const status = await runCaptured([
    'gh',
    'api',
    '--silent',
    `repos/${repo}/releases/tags/${encodeURIComponent(tagName)}`,
  ])
  if (status.exitCode === 0) {
    if (advance) await run(['gh', 'release', 'edit', '--repo', repo, '--latest', '--', tagName])
    return
  }
  if (!status.stderr.includes('(HTTP 404)')) throw new Error(status.stderr.trim())

  const notes = releaseNotes(await readFile(changelog, 'utf8'), manifest.version)
  const command = [
    'gh',
    'release',
    'create',
    '--repo',
    repo,
    '--verify-tag',
    `--latest=${advance}`,
    '--title',
    tagName,
    '--notes',
    notes,
    '--',
    tagName,
  ]
  if (prerelease) command.splice(-2, 0, '--prerelease')
  const created = await runCaptured(command)
  if (created.exitCode !== 0)
    throw new Error(`Could not create ${tagName}: ${created.stderr.trim()}`)
  console.log(created.stdout.trim())
}

async function readLatestReleaseTag(repo: string): Promise<string | null> {
  const result = await runCaptured([
    'gh',
    'api',
    `repos/${repo}/releases/latest`,
    '--jq',
    '.tag_name',
  ])
  if (result.exitCode === 0 && result.stdout.trim()) return result.stdout.trim()
  if (result.stderr.includes('(HTTP 404)')) return null
  throw new Error(`Could not read the latest GitHub release: ${result.stderr.trim()}`)
}

function releaseNotes(changelog: string, version: string): string {
  const lines = changelog.split(/\r?\n/u)
  const first = lines.findIndex((line) => line === `## ${version}`)
  if (first < 0) throw new Error(`No changelog entry for ${version}`)
  const body = lines.slice(first + 1)
  const next = body.findIndex((line) => line.startsWith('## '))
  return body
    .slice(0, next < 0 ? body.length : next)
    .join('\n')
    .trim()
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

async function publishVersion(
  manifest: PackageManifest & { readonly filename: string },
  commit: string,
): Promise<void> {
  const tags = await readDistTags(manifest.name)
  const current = tags.get(tag)
  const keepTag = current !== undefined && Bun.semver.order(manifest.version, current) < 0
  const distTag = keepTag ? `singapore-recovered-${commit}` : tag
  await publishTarball(path.join(output, manifest.filename), distTag)
}

async function readDistTags(name: string): Promise<ReadonlyMap<string, string>> {
  const result = await runCaptured([
    'npm',
    'view',
    name,
    'dist-tags',
    '--json',
    '--registry',
    registry,
  ])
  if (result.exitCode !== 0) {
    if (isRegistryMissing(result.stderr)) return new Map()
    throw new Error(
      `Could not read npm dist-tags for ${name}: ${result.stderr.trim() || result.stdout.trim()}`,
    )
  }
  const trimmed = result.stdout.trim()
  if (trimmed) return parseDistTagsJson(name, trimmed)
  // Package exists without a `latest` tag (e.g. only `next` or empty tags); query dist-tags directly.
  return readExistingDistTagsList(name)
}

async function readExistingDistTagsList(name: string): Promise<ReadonlyMap<string, string>> {
  const result = await runCaptured(['npm', 'dist-tag', 'ls', name, '--registry', registry])
  if (result.exitCode !== 0) {
    const empty = result.stderr.split('\n').includes(`npm error No dist-tags found for ${name}`)
    if (empty || isRegistryMissing(result.stderr)) return new Map()
    throw new Error(`Could not read npm dist-tags for ${name}: ${result.stderr.trim()}`)
  }
  const tags = new Map<string, string>()
  for (const line of result.stdout.trim().split('\n')) {
    if (!line) continue
    const match = /^(\S+): (\S+)$/u.exec(line)
    if (!match) throw new Error(`Invalid npm dist-tag line for ${name}: ${line}`)
    tags.set(match[1], match[2])
  }
  return tags
}

function parseDistTagsJson(name: string, raw: string): ReadonlyMap<string, string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`Invalid npm dist-tags JSON for ${name}: ${raw}`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid npm dist-tags payload for ${name}: ${raw}`)
  }
  const tags = new Map<string, string>()
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') {
      throw new Error(`Invalid npm dist-tag value for ${name} (${key}): ${String(value)}`)
    }
    tags.set(key, value)
  }
  return tags
}

async function publishTarball(tarballPath: string, distTag: string): Promise<void> {
  const command = [
    'npm',
    'publish',
    tarballPath,
    '--ignore-scripts',
    '--registry',
    registry,
    '--tag',
    distTag,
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
  if (exitCode !== 0 && isRegistryMissing(stderr)) return false
  throw new Error(
    `Could not determine publication status for ${spec}: ${stderr.trim() || stdout.trim()}`,
  )
}

function isRegistryMissing(stderr: string): boolean {
  return /^npm (?:ERR!|error) code E404\s*$/m.test(stderr)
}

async function runCaptured(
  command: readonly string[],
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  const process = Bun.spawn(command.slice(), {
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
  const process = Bun.spawn(command.slice(), {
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
