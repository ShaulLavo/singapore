import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const workflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')
const packageAction = readFileSync(
  resolve(root, '.github/actions/playwright-deps/action.yml'),
  'utf8',
)
const expectedKey =
  'playwright-v3-${{ runner.os }}-${{ steps.playwright.outputs.platform }}-${{ steps.playwright.outputs.editor }}-${{ steps.playwright.outputs.site }}'
const platformOutput = 'platform=${ID}-${VERSION_ID}-${{ runner.arch }}'

function record(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value))
  return Object.fromEntries(Object.entries(value))
}

function platformCommand(source: string): string {
  const jobs = record(record(Bun.YAML.parse(source)).jobs)
  const steps = record(jobs.ci).steps
  assert.ok(Array.isArray(steps), 'CI must have steps')
  const records = steps.map(record)
  const platformIndex = records.findIndex((step) => step.id === 'playwright')
  const cacheIndex = records.findIndex(
    (step) => record(step.with ?? {}).path === '~/.cache/ms-playwright',
  )
  assert.ok(
    platformIndex >= 0 && cacheIndex > platformIndex,
    'CI must compute the platform before restoring browsers',
  )
  const run = records[platformIndex].run
  assert.ok(typeof run === 'string' && run.includes('. /etc/os-release'))
  assert.ok(
    run.includes(platformOutput),
    'Browser platform must include distro, version and architecture',
  )
  const cache = record(records[cacheIndex].with)
  assert.equal(
    cache.key,
    expectedKey,
    'Browser cache must use the platform and both Playwright versions',
  )
  assert.equal(cache['restore-keys'], undefined, 'Browser cache requires an exact key match')
  return run
}

function fixtureKey(
  command: string,
  directory: string,
  version: string,
  architecture: string,
): string {
  const osRelease = join(directory, `${version}-${architecture}.release`)
  const output = `${osRelease}.output`
  writeFileSync(osRelease, `ID=ubuntu\nVERSION_ID=${version}\n`)
  const run = command
    .replace('/etc/os-release', `'${osRelease}'`)
    .replaceAll('${{ runner.arch }}', architecture)
  execFileSync('bash', ['-euo', 'pipefail', '-c', run], {
    cwd: root,
    env: { ...process.env, GITHUB_OUTPUT: output },
    stdio: 'pipe',
  })
  const values = Object.fromEntries(
    readFileSync(output, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split('=')),
  )
  assert.equal(values.platform, `ubuntu-${version}-${architecture}`)
  assert.match(values.editor, /^\d+\.\d+\.\d+$/)
  assert.match(values.site, /^\d+\.\d+\.\d+$/)
  return expectedKey
    .replaceAll('${{ runner.os }}', 'Linux')
    .replaceAll('${{ steps.playwright.outputs.platform }}', values.platform)
    .replaceAll('${{ steps.playwright.outputs.editor }}', values.editor)
    .replaceAll('${{ steps.playwright.outputs.site }}', values.site)
}

const command = platformCommand(workflow)
assert.throws(() =>
  platformCommand(workflow.replaceAll(platformOutput, 'platform=${ID}-${{ runner.arch }}')),
)
assert.throws(() =>
  platformCommand(workflow.replaceAll(platformOutput, 'platform=${VERSION_ID}-${{ runner.arch }}')),
)
assert.throws(() =>
  platformCommand(workflow.replaceAll(platformOutput, 'platform=${ID}-${VERSION_ID}')),
)
for (const output of ['platform', 'editor', 'site']) {
  assert.throws(() =>
    platformCommand(workflow.replace('-${{ steps.playwright.outputs.' + output + ' }}', '')),
  )
}
assert.throws(() =>
  platformCommand(
    workflow.replace(
      '          key: playwright-v3-',
      '          restore-keys: playwright-Linux-\n          key: playwright-v3-',
    ),
  ),
)

type PackageSteps = Record<'key' | 'restore' | 'install' | 'save', Record<string, unknown>>

function packageSteps(source: string): PackageSteps {
  const steps = record(record(Bun.YAML.parse(source)).runs).steps
  assert.ok(Array.isArray(steps), 'The package action must have steps')
  const records = steps.map(record)
  const named = (id: string) => records.find((step) => step.id === id) ?? {}
  const save = records.find((step) => String(step.uses ?? '').startsWith('actions/cache/save@'))
  return {
    key: named('key'),
    restore: named('restore'),
    install: named('install'),
    save: save ?? {},
  }
}

// The deb cache must never replay a set that failed: each invocation has its own directory,
// entries are saved under the run and restored by prefix, and restored files install offline
// through apt, which resolves the whole set before it changes anything and never removes a
// package, so a failed restore leaves the runner as a cold cache would.
function packageCache(source: string): string {
  const { key, restore, install, save } = packageSteps(source)
  const restoreWith = record(restore.with ?? {})
  const saveWith = record(save.with ?? {})
  assert.equal(restoreWith.path, '${{ steps.key.outputs.path }}', 'Restore the scoped directory')
  assert.equal(restoreWith.key, '${{ steps.key.outputs.save }}', 'Restore this run first')
  assert.equal(
    restoreWith['restore-keys'],
    '${{ steps.key.outputs.prefix }}',
    'Restore the newest entry by prefix',
  )
  assert.equal(saveWith.path, '${{ steps.key.outputs.path }}', 'Save the scoped directory')
  assert.equal(saveWith.key, '${{ steps.key.outputs.save }}', 'Save under this run')
  const condition = String(save.if ?? '')
  assert.ok(condition.includes("steps.install.outputs.downloaded == 'true'"), 'Save fresh files')
  assert.ok(
    condition.includes('steps.restore.outputs.cache-matched-key != steps.key.outputs.save'),
    'Never save under the key that was restored',
  )
  const run = install.run
  assert.ok(typeof run === 'string', 'The package action must have an install step')
  assert.ok(
    run.includes(
      'sudo timeout --kill-after=30 "$limit" apt-get install -y --no-download --no-remove --no-install-recommends -o Dir::Cache::Archives="$DEBS/" "$DEBS"/*.deb',
    ),
    'Restored packages install offline through apt with a hard deadline and no removals',
  )
  assert.ok(
    !/apt-get install -f|dpkg -i/.test(run),
    'Restored packages are discarded, not repaired',
  )
  const discard = run.indexOf('sudo rm -rf "$DEBS"')
  assert.ok(
    discard > 0 && discard < run.indexOf('before=$(mktemp)'),
    'The real install saves only files it downloaded',
  )
  assert.ok(
    run.includes('timeout --kill-after=30 "$limit" "$PLAYWRIGHT" install-deps'),
    'The real install has a hard deadline',
  )
  assert.equal(typeof key.run, 'string', 'The package action must compute its key')
  return String(key.run)
}

function packageKey(command: string, directory: string, browsers: string): Record<string, string> {
  const osRelease = join(directory, 'package.release')
  const playwright = join(directory, 'playwright')
  const output = join(directory, `package-${browsers.replaceAll(' ', '-')}.output`)
  writeFileSync(osRelease, 'ID=ubuntu\nVERSION_ID=26.04\n')
  writeFileSync(playwright, '#!/bin/sh\necho "Version 1.63.0"\n', { mode: 0o755 })
  execFileSync(
    'bash',
    ['-euo', 'pipefail', '-c', command.replace('/etc/os-release', `'${osRelease}'`)],
    {
      cwd: root,
      env: {
        ...process.env,
        BROWSERS: browsers,
        GITHUB_OUTPUT: output,
        GITHUB_RUN_ATTEMPT: '2',
        GITHUB_RUN_ID: '7',
        HOME: directory,
        ImageVersion: '20261122.9.1',
        PLAYWRIGHT: playwright,
        RUNNER_ARCH: 'X64',
      },
      stdio: 'pipe',
    },
  )
  const values = Object.fromEntries(
    readFileSync(output, 'utf8')
      .trim()
      .split('\n')
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  )
  assert.equal(values.save, `${values.prefix}7-2`, 'The save key is the prefix plus this run')
  assert.equal(values.path, join(directory, '.cache/playwright-debs', values.prefix))
  assert.match(values.prefix, /^playwright-debs-v3-ubuntu-26\.04-X64-20261122\.9\.1-1\.63\.0-.+@$/)
  return values
}

const packageCommand = packageCache(packageAction)
for (const [from, to] of [
  ['--no-remove ', ''],
  ['--no-download ', ''],
  ['sudo rm -rf "$DEBS"', ': "$DEBS"'],
  [' && steps.restore.outputs.cache-matched-key != steps.key.outputs.save', ''],
  ['restore-keys: ${{ steps.key.outputs.prefix }}', 'restore-keys: playwright-debs-'],
]) {
  assert.throws(() => packageCache(packageAction.replace(from, to)), `mutation ${from}`)
}

const scratch = mkdtempSync(join(tmpdir(), 'sg-cache-'))
try {
  const keys = ['24.04', '26.04'].flatMap((version) =>
    ['X64', 'ARM64'].map((architecture) => fixtureKey(command, scratch, version, architecture)),
  )
  assert.equal(
    new Set(keys).size,
    4,
    'Every distribution and architecture combination needs a distinct browser cache',
  )
  console.log(keys.join('\n'))
  const site = packageKey(packageCommand, scratch, 'chromium')
  const editor = packageKey(
    packageCommand,
    scratch,
    'chromium chromium-headless-shell firefox webkit',
  )
  assert.notEqual(site.path, editor.path, 'Each invocation needs its own package directory')
  assert.ok(!editor.save.startsWith(site.prefix), 'One prefix must not restore another invocation')
  console.log(
    'Browser cache platform checks passed, including twelve source mutations and six shell fixtures',
  )
} finally {
  rmSync(scratch, { recursive: true })
}
