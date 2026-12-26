import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '../../packages/editor/node_modules/vitest/dist/index.js'
import {
  hasPendingChangesets,
  releaseCanAdvanceLatest,
  versionBranchIsCurrent,
} from '../release-mode'
import { PUBLICATION_ORDER, readPackageInfos } from '../release-tarballs'

const firstName = '@singapore-editor/highlighting'
const lastName = '@singapore-editor/typescript-lsp'

async function createFixture(directory: string) {
  const out = path.join(directory, 'release')
  const staged = path.join(directory, 'package')
  const checkout = path.join(directory, 'checkout')
  await mkdir(out)
  await mkdir(staged)
  await mkdir(checkout)
  const infos = await readPackageInfos()
  const commit = await releaseFixtureCommit(checkout, infos)
  const tag = `singapore-${commit}`
  const packages = []
  for (const { directory: packageDirectory, manifest } of infos) {
    const { name, version } = manifest
    const filename = `${name.slice(1).replace('/', '-')}-${version}.tgz`
    const artifact = path.join(out, filename)
    await writeFile(path.join(staged, 'package.json'), JSON.stringify({ name, version }))
    tar(['-czf', artifact, '-C', directory, 'package'])
    const bytes = await readFile(artifact)
    const sha256 = hash(bytes)
    const releaseUrl = `https://github.com/ShaulLavo/singapore/releases/download/${tag}/${filename}`
    packages.push({ directory: packageDirectory, name, version, filename, sha256, releaseUrl })
  }
  const checksums = 'SHA256SUMS'
  await writeFile(
    path.join(out, checksums),
    packages.map(({ sha256, filename }) => `${sha256}  ${filename}\n`).join(''),
  )
  await writeFile(
    path.join(out, 'release-manifest.json'),
    JSON.stringify({
      format: 'singapore-package-release',
      formatVersion: 1,
      repository: 'ShaulLavo/singapore',
      commit,
      tag,
      packageCount: packages.length,
      checksums,
      packages,
    }),
  )
  return { out, commit, packages, checkout }
}

function fixtureGit(checkout: string, args: readonly string[]): string {
  const result = Bun.spawnSync(
    [
      'git',
      '-C',
      checkout,
      '-c',
      'user.name=Release fixture',
      '-c',
      'user.email=release-fixture@example.invalid',
      '-c',
      'commit.gpgSign=false',
    ].concat(args),
  )
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return result.stdout.toString().trim()
}

function selectReleaseMode(checkout: string) {
  return Bun.spawnSync(['bun', path.resolve('scripts/release-mode.ts')], {
    cwd: checkout,
    env: { ...Bun.env, GIT_DIR: path.join(checkout, '.git'), GIT_WORK_TREE: checkout },
  })
}

async function releaseFixtureCommit(
  checkout: string,
  infos: Awaited<ReturnType<typeof readPackageInfos>>,
) {
  fixtureGit(checkout, ['init', '--quiet'])
  fixtureGit(checkout, ['config', 'tag.gpgSign', 'false'])
  const changed = infos.filter(
    ({ manifest }) => manifest.name === firstName || manifest.name === lastName,
  )
  for (const { directory, manifest } of infos) {
    await mkdir(path.join(checkout, directory), { recursive: true })
    const version =
      manifest.name === firstName || manifest.name === lastName ? '0.0.1' : manifest.version
    await writeFile(
      path.join(checkout, directory, 'package.json'),
      JSON.stringify({ name: manifest.name, version }),
    )
  }
  fixtureGit(checkout, ['add', '.'])
  fixtureGit(checkout, ['commit', '-m', 'Before release'])
  for (const { directory, manifest } of changed) {
    await writeFile(path.join(checkout, directory, 'package.json'), JSON.stringify(manifest))
  }
  fixtureGit(checkout, ['commit', '-am', 'Version packages'])
  return fixtureGit(checkout, ['rev-parse', 'HEAD'])
}

function hash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function tar(args: readonly string[]): void {
  const result = Bun.spawnSync(['tar'].concat(args))
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
}

function createRegistry() {
  type NpmPackage = { versions: Set<string>; tags: Map<string, string> }
  const visible = new Map<string, NpmPackage>()
  const reads: string[] = []
  const writes: { name: string; sha256: string }[] = []
  let rejectNext = true

  function record(name: string, versions: readonly string[], tags: Record<string, string>): void {
    const metadata = visible.get(name) ?? {
      versions: new Set<string>(),
      tags: new Map<string, string>(),
    }
    for (const version of versions) metadata.versions.add(version)
    for (const [tag, version] of Object.entries(tags)) metadata.tags.set(tag, version)
    visible.set(name, metadata)
  }

  function answerDistTags(request: Request, pathname: string): Response {
    const match = /^-\/package\/(.+)\/dist-tags$/u.exec(pathname)
    const metadata = match && visible.get(match[1])
    // Public npm returns 401 from dist-tags for unpublished scoped packages without auth.
    if (!metadata) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    if (request.method !== 'GET') return new Response(null, { status: 405 })
    return Response.json(Object.fromEntries(metadata.tags))
  }

  record(lastName, ['0.0.1'], { latest: '0.0.1' })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const name = decodeURIComponent(new URL(request.url).pathname.slice(1))
      if (name.startsWith('-/package/')) return answerDistTags(request, name)
      if (request.method === 'GET') {
        reads.push(name)
        const metadata = visible.get(name)
        if (!metadata) return Response.json({ error: 'Not found' }, { status: 404 })
        return Response.json({
          name,
          'dist-tags': Object.fromEntries(metadata.tags),
          versions: Object.fromEntries(
            Array.from(metadata.versions, (version) => [version, { name, version }]),
          ),
        })
      }
      if (request.method !== 'PUT') return new Response(null, { status: 405 })
      const payload = (await request.json()) as {
        _attachments: Record<string, { data: string }>
        versions: Record<string, unknown>
        'dist-tags': Record<string, string>
      }
      const [attachment] = Object.values(payload._attachments)
      writes.push({ name, sha256: hash(Buffer.from(attachment.data, 'base64')) })
      if (name === lastName && rejectNext) {
        rejectNext = false
        return Response.json({ error: 'Test interruption' }, { status: 503 })
      }
      record(name, Object.keys(payload.versions), payload['dist-tags'])
      return Response.json({ ok: true }, { status: 201 })
    },
  })
  return { server, reads, writes, record, visible }
}

async function publish(options: {
  directory: string
  out: string
  commit: string
  registry: URL
  checkout: string
  tagRelease?: boolean
  distTag?: string
}) {
  const npmrc = path.join(options.directory, 'npmrc')
  const globalNpmrc = path.join(options.directory, 'global-npmrc')
  await writeFile(npmrc, `//${options.registry.host}/:_authToken=local-test-token\n`)
  await writeFile(globalNpmrc, '')
  const process = Bun.spawn(
    [
      'bun',
      'run',
      options.tagRelease ? 'release:publish' : 'publish:packages',
      '--',
      '--out',
      options.out,
      '--from',
      firstName,
      '--registry',
      options.registry.href,
      '--tag',
      options.distTag ?? 'latest',
    ],
    {
      env: {
        ...Bun.env,
        CI: 'true',
        GITHUB_ACTIONS: 'false',
        GITHUB_SHA: options.commit,
        GITHUB_REF_TYPE: 'branch',
        GITHUB_REF_NAME: 'main',
        GIT_DIR: path.join(options.checkout, '.git'),
        GIT_WORK_TREE: options.checkout,
        GIT_COMMITTER_NAME: 'Release fixture',
        GIT_COMMITTER_EMAIL: 'release-fixture@example.invalid',
        NPM_CONFIG_CACHE: path.join(options.directory, 'npm-cache'),
        NPM_CONFIG_USERCONFIG: npmrc,
        NPM_CONFIG_GLOBALCONFIG: globalNpmrc,
        NPM_CONFIG_PROVENANCE: 'false',
        NPM_CONFIG_FETCH_RETRIES: '0',
      },
      stdout: 'pipe',
      stderr: 'pipe',
      signal: AbortSignal.timeout(20_000),
    },
  )
  const [code, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ])
  return { code, output: stdout + stderr }
}

async function withFixture(
  run: (
    fixture: Awaited<ReturnType<typeof createFixture>>,
    registry: ReturnType<typeof createRegistry>,
    directory: string,
  ) => Promise<void>,
) {
  const directory = await mkdtemp(path.join(tmpdir(), 'singapore-publish-test-'))
  const registry = createRegistry()
  try {
    const fixture = await createFixture(directory)
    for (const { name, version } of fixture.packages) {
      if (name === firstName || name === lastName) continue
      registry.record(name, [version], { latest: version })
    }
    await run(fixture, registry, directory)
  } finally {
    await registry.server.stop(true)
    await rm(directory, { recursive: true, force: true })
  }
}

test.each(['missing', 'substituted', 'wrong commit'] as const)(
  'rejects a %s release before contacting npm',
  async (kind) => {
    await withFixture(async ({ out, commit, packages, checkout }, registry, directory) => {
      const last = packages.find(({ name }) => name === lastName)
      if (!last) throw new Error('Missing last package in test fixture')
      const artifact = path.join(out, last.filename)
      if (kind === 'missing') await rm(artifact)
      if (kind === 'substituted') await writeFile(artifact, 'unexpected tarball contents')
      const result = await publish({
        directory,
        out,
        checkout,
        registry: registry.server.url,
        commit: kind === 'wrong commit' ? 'wrong-commit' : commit,
      })
      expect(result.code).toBeGreaterThan(0)
      expect(result.output).toMatch(/release tarballs mismatch|Checksum mismatch|Release commit/)
      expect(registry.reads).toEqual([])
      expect(registry.writes).toEqual([])
    })
  },
  30_000,
)

test('resumes a partial publication from the retained tarballs on a fresh runner', async () => {
  await withFixture(async ({ out, commit, packages, checkout }, registry, directory) => {
    const options = { directory, out, commit, checkout, registry: registry.server.url }
    const expected = packages
      .filter(({ name }) => name === firstName || name === lastName)
      .map(({ name, sha256 }) => ({ name, sha256 }))
    const retained = path.join(directory, 'retained.tar')
    tar(['-cf', retained, '-C', out, '.'])
    const partial = await publish(options)
    expect(partial.code).toBeGreaterThan(0)
    expect(partial.output).toContain('Test interruption')
    expect(registry.writes).toEqual(expected)

    await rm(out, { recursive: true })
    const retryDirectory = path.join(directory, 'retry')
    const restored = path.join(retryDirectory, 'release')
    await mkdir(restored, { recursive: true })
    tar(['-xf', retained, '-C', restored])
    const retry = await publish({ ...options, directory: retryDirectory, out: restored })
    expect(retry.code, retry.output).toBe(0)
    expect(registry.writes).toEqual(expected.concat(expected.slice(-1)))
    expect(retry.output).toContain(`${firstName}@`)
    expect(retry.output).toContain('is already published, skipping')
  })
}, 45_000)

test('blocks a later commit from taking over an unpublished version', async () => {
  await withFixture(async ({ out, commit, checkout }, registry, directory) => {
    const options = { directory, out, commit, checkout, registry: registry.server.url }
    const partial = await publish(options)
    expect(partial.output).toContain('Test interruption')
    const attempted = registry.writes.length
    expect(attempted).toBe(2)

    fixtureGit(checkout, ['commit', '--allow-empty', '-m', 'Later change'])
    const nextCommit = fixtureGit(checkout, ['rev-parse', 'HEAD'])
    const manifest = path.join(out, 'release-manifest.json')
    await writeFile(manifest, (await readFile(manifest, 'utf8')).replaceAll(commit, nextCommit))
    const result = await publish({ ...options, commit: nextCommit })
    expect(result.code).toBeGreaterThan(0)
    expect(result.output).toContain('belongs to an earlier release commit')
    expect(registry.writes).toHaveLength(attempted)
  })
}, 45_000)

test.each(['latest', 'next'])(
  'recovers an older version without rolling back %s',
  async (distTag) => {
    await withFixture(async ({ out, commit, checkout, packages }, registry, directory) => {
      const options = { directory, out, commit, checkout, distTag, registry: registry.server.url }
      const original = packages.find(({ name }) => name === lastName)
      if (!original) throw new Error('Missing package in release fixture')
      expect((await publish(options)).output).toContain('Test interruption')

      registry.record(lastName, ['99.0.0'], { [distTag]: '99.0.0' })
      if (distTag === 'next') registry.visible.get(lastName)?.tags.delete('latest')
      const recovered = await publish(options)
      expect(recovered.code, recovered.output).toBe(0)
      const metadata = registry.visible.get(lastName)
      const recoveryTag = `singapore-recovered-${commit}`
      expect(metadata?.tags.get(distTag)).toBe('99.0.0')
      expect(metadata?.versions.has(original.version)).toBe(true)
      expect(metadata?.tags.get(recoveryTag)).toBe(original.version)

      const writes = registry.writes.length
      const retry = await publish(options)
      expect(retry.code, retry.output).toBe(0)
      expect(registry.writes).toHaveLength(writes)
      expect(metadata?.tags.get(distTag)).toBe('99.0.0')
      expect(metadata?.tags.get(recoveryTag)).toBe(original.version)
    })
  },
  45_000,
)

test('publishes to an empty dist-tag list on a known package', async () => {
  await withFixture(async ({ out, commit, checkout, packages }, registry, directory) => {
    const options = { directory, out, commit, checkout, registry: registry.server.url }
    registry.visible.get(lastName)?.tags.clear()
    expect((await publish(options)).output).toContain('Test interruption')
    const result = await publish(options)
    expect(result.code, result.output).toBe(0)
    expect(registry.visible.get(lastName)?.tags.get('latest')).toBe(
      packages.find(({ name }) => name === lastName)?.version,
    )
  })
}, 45_000)

test('tags fully published versions only from their release commit', async () => {
  await withFixture(async ({ out, commit, checkout, packages }, registry, directory) => {
    const options = { directory, out, commit, checkout, registry: registry.server.url }
    const partial = await publish(options)
    expect(partial.output).toContain('Test interruption')
    const finished = await publish(options)
    expect(finished.code, finished.output).toBe(0)

    const manifest = path.join(out, 'release-manifest.json')
    const original = await readFile(manifest, 'utf8')
    fixtureGit(checkout, ['commit', '--allow-empty', '-m', 'Later change'])
    const later = fixtureGit(checkout, ['rev-parse', 'HEAD'])
    await writeFile(manifest, original.replaceAll(commit, later))
    const carried = await publish({ ...options, commit: later, tagRelease: true })
    expect(carried.code, carried.output).toBe(0)
    expect(fixtureGit(checkout, ['tag', '--list'])).toBe('')

    fixtureGit(checkout, ['checkout', '--detach', commit])
    await writeFile(manifest, original)
    const release = await publish({ ...options, tagRelease: true })
    expect(release.code, release.output).toBe(0)
    const expected = packages.filter(({ name }) => name === firstName || name === lastName)
    expect(new Set(fixtureGit(checkout, ['tag', '--list']).split('\n'))).toEqual(
      new Set(expected.map(({ name, version }) => `${name}@${version}`)),
    )
    for (const { name, version } of expected) {
      expect(fixtureGit(checkout, ['rev-parse', `${name}@${version}^{commit}`])).toBe(commit)
    }
  })
}, 45_000)

test('selects versioning with a changeset before querying a registry', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'singapore-release-mode-'))
  try {
    const changesets = path.join(directory, '.changeset')
    await mkdir(changesets)
    expect(await hasPendingChangesets(directory)).toBe(false)
    await writeFile(
      path.join(changesets, 'release.md'),
      '---\n"@singapore-editor/core": patch\n---\n\nFix save checkpoints.\n',
    )
    expect(await hasPendingChangesets(directory)).toBe(true)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('selects publication and versioning for a version commit with newer changesets', async () => {
  await withFixture(async ({ checkout }) => {
    const changesets = path.join(checkout, '.changeset')
    await mkdir(changesets)
    await writeFile(
      path.join(changesets, 'later.md'),
      '---\n"@singapore-editor/core": patch\n---\n\nA later change.\n',
    )
    const combined = selectReleaseMode(checkout)
    expect(combined.exitCode, combined.stderr.toString()).toBe(0)
    expect(combined.stdout.toString().trim()).toBe('version=true\npublish=true')

    fixtureGit(checkout, ['add', '.changeset'])
    fixtureGit(checkout, ['commit', '-m', 'Later source change'])
    const versionOnly = selectReleaseMode(checkout)
    expect(versionOnly.exitCode, versionOnly.stderr.toString()).toBe(0)
    expect(versionOnly.stdout.toString().trim()).toBe('version=true\npublish=false')
  })
}, 30_000)

test('skips automated versioning and publication while a workspace is staged', async () => {
  await withFixture(async ({ checkout, out, packages }, registry, directory) => {
    await mkdir(path.join(checkout, '.changeset'))
    const pending = path.join(checkout, '.changeset', 'release.md')
    await writeFile(pending, '---\n"@singapore-editor/core": patch\n---\n\nRelease pending work.\n')
    const staged = packages.find(({ name }) => name === firstName)!
    const candidate = path.join(checkout, staged.directory, 'package.json')
    await writeFile(
      candidate,
      JSON.stringify({ name: staged.name, version: staged.version, private: true }),
    )
    fixtureGit(checkout, ['commit', '-a', '--amend', '--no-edit'])
    const commit = fixtureGit(checkout, ['rev-parse', 'HEAD'])

    const selected = selectReleaseMode(checkout)
    expect(selected.exitCode, selected.stderr.toString()).toBe(0)
    expect(selected.stdout.toString().trim()).toBe('version=false\npublish=false')

    const result = await publish({
      directory,
      out,
      commit,
      checkout,
      registry: registry.server.url,
    })
    expect(result.code).toBeGreaterThan(0)
    expect(result.output).toContain(`Release set contains private workspaces: ${staged.name}`)
    expect(registry.reads).toEqual([])
    expect(registry.writes).toEqual([])

    await rm(pending)
    await writeFile(candidate, JSON.stringify({ name: staged.name, version: staged.version }))
    fixtureGit(checkout, ['commit', '-am', 'Approve staged package'])
    const approved = selectReleaseMode(checkout)
    expect(approved.exitCode, approved.stderr.toString()).toBe(0)
    expect(approved.stdout.toString().trim()).toBe('version=false\npublish=true')
  })
}, 30_000)

test('an old publication retry loses authority to update the version PR', async () => {
  await withFixture(async ({ checkout, commit }, _registry, directory) => {
    const remote = path.join(directory, 'origin.git')
    const ref = 'refs/heads/main'
    fixtureGit(directory, ['init', '--bare', remote])
    fixtureGit(checkout, ['remote', 'add', 'origin', remote])
    fixtureGit(checkout, ['push', 'origin', `HEAD:${ref}`])
    expect(await versionBranchIsCurrent(checkout, ref, commit)).toBe(true)

    fixtureGit(checkout, ['commit', '--allow-empty', '-m', 'Later source change'])
    fixtureGit(checkout, ['push', 'origin', `HEAD:${ref}`])
    expect(await versionBranchIsCurrent(checkout, ref, commit)).toBe(false)
    const tip = fixtureGit(checkout, ['rev-parse', 'HEAD'])
    expect(await versionBranchIsCurrent(checkout, ref, tip)).toBe(true)
  })
}, 30_000)

test('GitHub Latest can advance past an earlier release even when the branch has moved', async () => {
  await withFixture(async ({ checkout, commit }) => {
    fixtureGit(checkout, ['tag', 'older-release', 'HEAD^'])
    fixtureGit(checkout, ['commit', '--allow-empty', '-m', 'Unrelated work on main'])
    expect(
      await releaseCanAdvanceLatest(checkout, 'refs/heads/main', 'older-release', commit),
    ).toBe(true)
    expect(
      await releaseCanAdvanceLatest(checkout, 'refs/heads/side', 'older-release', commit),
    ).toBe(false)
    expect(await releaseCanAdvanceLatest(checkout, 'refs/heads/side', null, commit)).toBe(false)
    fixtureGit(checkout, ['tag', 'newer-release'])
    expect(
      await releaseCanAdvanceLatest(checkout, 'refs/heads/main', 'newer-release', commit),
    ).toBe(false)
  })
}, 30_000)

test('release discovery ignores tooling directories and rejects unlisted packages', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'singapore-release-dirs-'))
  try {
    for (const directory of PUBLICATION_ORDER) {
      await mkdir(path.join(root, directory), { recursive: true })
      await writeFile(
        path.join(root, directory, 'package.json'),
        JSON.stringify({ name: directory, version: '0.0.1' }),
      )
    }
    await mkdir(path.join(root, 'packages/.baselines'))
    const packages = await readPackageInfos(root)
    expect(packages.map(({ directory }) => directory)).toEqual(PUBLICATION_ORDER.toSorted())
    await mkdir(path.join(root, 'packages/unlisted'))
    await expect(readPackageInfos(root)).rejects.toThrow('package directories mismatch')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('PUBLICATION_ORDER publishes every runtime workspace dependency before its dependents', async () => {
  const infos = await readPackageInfos()
  const orderByName = new Map(
    infos.map(({ directory, manifest }) => [
      manifest.name,
      PUBLICATION_ORDER.indexOf(directory as (typeof PUBLICATION_ORDER)[number]),
    ]),
  )
  for (const { directory, manifest } of infos) {
    const selfIndex = orderByName.get(manifest.name)!
    expect(selfIndex, directory).toBeGreaterThanOrEqual(0)
    const raw = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    const runtimeDeps = Object.keys(raw.dependencies ?? {}).concat(
      Object.keys(raw.optionalDependencies ?? {}),
    )
    for (const dep of runtimeDeps) {
      const depIndex = orderByName.get(dep)
      if (depIndex === undefined) continue
      expect(depIndex, `${manifest.name} depends on ${dep}`).toBeLessThan(selfIndex)
    }
  }
})
