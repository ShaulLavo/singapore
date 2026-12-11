import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, expect, test } from '../../packages/editor/node_modules/vitest/dist/index.js'
import {
  checkCoverage,
  checkSiteAdmission,
  describeCoverage,
  readCoverage,
  runsStep,
  siteBuildCondition,
  type Coverage,
} from './test-projects.ts'

// A hang cap, not a speed budget: the first read starts every Vitest project in the repository,
// which takes minutes on a loaded machine. Later reads reuse its cached discoveries.
const DISCOVERY_HANG_CAP_MS = 600_000

let actual: Coverage
beforeAll(async () => {
  actual = await readCoverage()
  console.info(describeCoverage(actual))
}, DISCOVERY_HANG_CAP_MS)

test('ordinary CI owns every required project and file exactly once', () => {
  expect(checkCoverage(actual)).toEqual([])
})

test('basic editing runs once per desktop engine and mobile WebKit in ordinary CI', () => {
  const projects = actual.projects.filter(
    (project) =>
      project.directory === 'packages/editor' &&
      project.files.includes('test/basicEditing.browser.test.ts'),
  )
  expect(projects.map((project) => [project.name, project.engine]).toSorted()).toEqual([
    ['editing-chromium', 'chromium'],
    ['editing-firefox', 'firefox'],
    ['editing-mobile-webkit', 'webkit'],
    ['editing-webkit', 'webkit'],
  ])
  expect(projects.every((project) => project.policy.kind === 'required')).toBe(true)
  const invocations = actual.invocations.filter(
    (invocation) =>
      invocation.directory === 'packages/editor' &&
      invocation.files.includes('test/basicEditing.browser.test.ts'),
  )
  expect(checkCoverage({ ...actual, projects, invocations })).toEqual([])
})

test('TypeScript source-worker synchronization and parity have ordinary CI owners', () => {
  const required = actual.projects.filter(
    (project) => project.directory === 'packages/typescript-lsp',
  )
  expect(
    required.filter((project) => project.engine !== 'node').map((project) => project.engine),
  ).toEqual(['chromium', 'firefox', 'webkit'])
  expect(
    checkCoverage({
      ...actual,
      projects: required,
      invocations: actual.invocations.filter(
        (item) => item.directory === 'packages/typescript-lsp',
      ),
    }),
  ).toEqual([])
})

test('Tree-sitter document source sharing and restart files have one ordinary owner', () => {
  const projects = actual.projects.filter((project) => project.directory === 'packages/tree-sitter')
  expect(projects.flatMap((project) => project.files)).toContain(
    'test/document-runtime.browser.test.ts',
  )
  expect(projects.flatMap((project) => project.files)).toContain(
    'test/documentWork.browser.test.ts',
  )
  expect(
    checkCoverage({
      ...actual,
      projects,
      invocations: actual.invocations.filter((item) => item.directory === 'packages/tree-sitter'),
    }),
  ).toEqual([])
})

function fixture(): Coverage {
  return {
    projects: [
      {
        directory: 'package',
        config: 'vitest.config.ts',
        name: 'browser',
        engine: 'chromium',
        policy: { kind: 'required' },
        files: ['test/worker.browser.test.ts'],
      },
    ],
    invocations: [
      {
        owner: 'ci/packages/test',
        directory: 'package',
        config: 'vitest.config.ts',
        name: 'browser',
        engine: 'chromium',
        files: ['test/worker.browser.test.ts'],
      },
    ],
    errors: [],
    workflow: '',
  }
}

test('rejects an omitted required project', () => {
  const graph = fixture()
  graph.invocations = []
  expect(checkCoverage(graph).join('\n')).toContain('unowned')
})

test('rejects unknown project and engine selections', () => {
  const graph = fixture()
  graph.invocations[0].name = 'unknown'
  expect(checkCoverage(graph).join('\n')).toContain('unknown project')
  graph.invocations[0].name = 'browser'
  graph.invocations[0].engine = 'firefox'
  expect(checkCoverage(graph).join('\n')).toContain('unknown project')
})

test('rejects double ownership, including a nested aggregate and a direct invocation', () => {
  const graph = fixture()
  graph.invocations.push({ ...graph.invocations[0], owner: 'ci/packages/direct test:browser' })
  expect(checkCoverage(graph).join('\n')).toContain('2 owners')
})

test.each(['scheduled', 'diagnostic'] as const)(
  'keeps deliberate %s projects out of ordinary CI',
  (kind) => {
    const graph = fixture()
    graph.projects[0].policy = {
      kind,
      reason: 'Explicit separate qualification',
      owner: 'separate-workflow/test',
    }
    graph.invocations = []
    expect(checkCoverage(graph)).toEqual([])
    graph.invocations = fixture().invocations
    expect(checkCoverage(graph).join('\n')).toContain('not ordinary CI')
  },
)

test('rejects empty required projects and empty invocation selections', () => {
  const graph = fixture()
  graph.projects[0].files = []
  graph.invocations[0].files = []
  expect(checkCoverage(graph).join('\n')).toContain('empty')
})

test('source mutations cannot silently remove the TypeScript browser route', async () => {
  expect(actual.workflow).toContain(
    'bun run test:browser -- --concurrency=1 --filter=@singapore-editor/typescript-lsp',
  )
  const graph = await readCoverage({
    workflow: actual.workflow.replace(
      'bun run test:browser -- --concurrency=1 --filter=@singapore-editor/typescript-lsp',
      'echo omitted TypeScript browser tests',
    ),
  })
  expect(checkCoverage(graph).join('\n')).toContain('unowned')
}, 120_000)

test('adding a direct Tree-sitter call duplicates the real nested browser route', async () => {
  const workflow = actual.workflow.replace(
    '      - name: Test (no browser)',
    '      - name: Duplicate browser run\n        run: bun run --cwd packages/tree-sitter test:browser\n\n      - name: Test (no browser)',
  )
  const graph = await readCoverage({ workflow })
  expect(checkCoverage(graph).join('\n')).toContain('2 owners')
}, 120_000)

const treeScripts: Record<string, string> = JSON.parse(
  readFileSync(new URL('../../packages/tree-sitter/package.json', import.meta.url), 'utf8'),
).scripts

test('removing an actual Tree-sitter browser filename fails admission', async () => {
  const script = treeScripts['test:browser'].replace(' test/documentWork.browser.test.ts', '')
  expect(script === treeScripts['test:browser']).toBe(false)
  const graph = await readCoverage({
    scripts: { 'packages/tree-sitter': { 'test:browser': script } },
  })
  expect(checkCoverage(graph).join('\n')).toContain(
    'unowned packages/tree-sitter/vitest.config.ts:chromium:chromium/test/documentWork.browser.test.ts',
  )
}, 120_000)

test('a duplicated nested browser script fails admission', async () => {
  const graph = await readCoverage({
    scripts: { 'packages/tree-sitter': { test: treeScripts.test + ' && bun run test:browser' } },
  })
  expect(checkCoverage(graph).join('\n')).toContain('2 owners')
}, 120_000)

test('unknown workspace selection fails closed', async () => {
  await expect(
    readCoverage({
      workflow: actual.workflow.replace(
        '--filter=@singapore-editor/dom',
        '--filter=@singapore-editor/unknown',
      ),
    }),
  ).rejects.toThrow('Unknown workspace filter')
}, 120_000)

test('an extra condition cannot silently skip a required test route', async () => {
  const workflow = actual.workflow.replace(
    "steps.filter.outputs.code == 'true'",
    "steps.filter.outputs.code == 'true' && false",
  )
  await expect(readCoverage({ workflow })).rejects.toThrow('Conditional test selection')
}, 120_000)

test('a group cannot become unfiltered or lose its serial package limit', async () => {
  const workflow = actual.workflow.replace(
    'bun run test:browser -- --concurrency=1 --filter=@singapore-editor/typescript-lsp',
    'bun run test:browser',
  )
  await expect(readCoverage({ workflow })).rejects.toThrow('explicitly select workspaces')
  await expect(
    readCoverage({ workflow: actual.workflow.replaceAll('--concurrency=1', '') }),
  ).rejects.toThrow('--concurrency=1')
}, 120_000)

test('test logging flags preserve every required owner', async () => {
  const workflow = actual.workflow.replace(
    '--filter=@singapore-editor/dom --log-order=stream',
    '--filter=@singapore-editor/dom -- --reporter=verbose',
  )
  expect(workflow === actual.workflow).toBe(false)
  const withDifferentLogging = await readCoverage({ workflow })
  expect(withDifferentLogging.invocations).toEqual(actual.invocations)
  expect(checkCoverage(withDifferentLogging)).toEqual([])
}, 120_000)

test('unsupported test flags and recursive package scripts fail closed', async () => {
  await expect(
    readCoverage({
      workflow: actual.workflow.replace(
        '--filter=@singapore-editor/dom',
        '--filter=@singapore-editor/dom --only',
      ),
    }),
  ).rejects.toThrow('Unsupported Turbo test arguments')
  await expect(
    readCoverage({ scripts: { 'packages/tree-sitter': { 'test:browser': 'bun run test' } } }),
  ).rejects.toThrow('Recursive test script')
}, 120_000)

test('source-derived Firefox selection rejects the Chromium-only document-source file', () => {
  const firefox = actual.invocations.find(
    (item) => item.directory === 'packages/typescript-lsp' && item.engine === 'firefox',
  )
  expect(Boolean(firefox)).toBe(true)
  if (!firefox) return
  const invocations = actual.invocations.concat([
    { ...firefox, files: ['test/documentSource.browser.test.ts'] },
  ])
  expect(checkCoverage({ ...actual, invocations }).join('\n')).toContain(
    'unknown file/engine selection packages/typescript-lsp/vitest.browser.config.ts:firefox:firefox/test/documentSource.browser.test.ts',
  )
})

test('nested Bun forwarding cannot silently exclude a required browser file', async () => {
  const script = treeScripts.test.replace(
    'bun run test:browser',
    'bun run test:browser --exclude test/documentWork.browser.test.ts',
  )
  expect(script === treeScripts.test).toBe(false)
  await expect(
    readCoverage({ scripts: { 'packages/tree-sitter': { test: script } } }),
  ).rejects.toThrow('Unsupported nested test arguments')
}, 120_000)

test('Tree-sitter node discovery matches the real CLI and preserves dependency exclusions', async () => {
  expect(treeScripts.test.split(' && ')[0]).toBe("vitest run --exclude '**/*.browser.test.ts'")
  const directory = fileURLToPath(new URL('../../packages/tree-sitter/', import.meta.url))
  const scratch = mkdtempSync(resolve(tmpdir(), 'singapore-ci-cli-'))
  const output = resolve(scratch, 'files.json')
  try {
    const child = Bun.spawn(
      [
        process.execPath,
        '--bun',
        resolve(directory, 'node_modules/vitest/vitest.mjs'),
        'list',
        '--exclude',
        '**/*.browser.test.ts',
        '--filesOnly',
        `--json=${output}`,
      ],
      { cwd: directory, stdout: 'pipe', stderr: 'pipe' },
    )
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    expect(code, `${stdout}\n${stderr}`).toBe(0)
    const listed: unknown = JSON.parse(readFileSync(output, 'utf8'))
    if (!Array.isArray(listed)) throw new Error('Expected a CLI file list')
    const files = listed
      .map((entry: unknown) => {
        if (
          !entry ||
          typeof entry !== 'object' ||
          !('file' in entry) ||
          typeof entry.file !== 'string'
        ) {
          throw new Error('Expected a CLI file entry')
        }
        return relative(directory, entry.file)
      })
      .toSorted()
    expect(files.length).toBeGreaterThan(0)
    expect(files.some((file) => file.includes('node_modules'))).toBe(false)
    const project = actual.projects.find(
      (project) => project.directory === 'packages/tree-sitter' && project.engine === 'node',
    )
    expect(project?.files).toEqual(files)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}, 120_000)

test('ordinary CI runs the example app end-to-end suite', () => {
  const command =
    '.github/scripts/record-gate.sh example-e2e "example app E2E passed" -- bun run --cwd examples/app playwright test'
  const condition =
    "${{ github.event_name != 'pull_request' || steps.filter.outputs.code == 'true' }}"
  expect(runsStep(actual.workflow, 'ci', command, condition)).toBe(true)
})

test('the site build must run its browser suite as a step nothing can skip', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const site = readFileSync(resolve(root, '.github/workflows/site.yml'), 'utf8')
  const command = 'bun run --cwd site test:browser'
  const step = `        if: *site-build\n        run: ${command}\n`
  expect(site).toContain(step)
  expect(runsStep(site, 'build', command, siteBuildCondition)).toBe(true)
  for (const mutation of [
    `        # run: ${command}\n`,
    step.replace('if: *site-build', 'if: ${{ false }}'),
    `        continue-on-error: true\n${step}`,
    `        working-directory: site\n${step}`,
  ])
    expect(runsStep(site.replace(step, mutation), 'build', command, siteBuildCondition)).toBe(false)
  expect(runsStep(site, 'deploy', command)).toBe(false)
})

test('the site build runs for every root build input turbo hashes', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const site = readFileSync(resolve(root, '.github/workflows/site.yml'), 'utf8')
  const turbo = readFileSync(resolve(root, 'turbo.json'), 'utf8')
  const manifest = readFileSync(resolve(root, 'package.json'), 'utf8')
  expect(checkSiteAdmission(site, turbo, manifest)).toEqual([])
  const narrowed = site
    .replace("            - 'scripts/browser-test-timeouts.ts'\n", '')
    .replace("            - 'patches/**'\n", '')
  const patches: Record<string, string> = JSON.parse(manifest).patchedDependencies
  expect(Object.keys(patches).length).toBeGreaterThan(0)
  expect(checkSiteAdmission(narrowed, turbo, manifest)).toEqual(
    ['scripts/browser-test-timeouts.ts']
      .concat(Object.values(patches))
      .map((input) => `Site workflow pull_request skips build input ${input}`),
  )
  const excluded = site.replace(
    "            - 'scripts/browser-test-timeouts.ts'\n",
    "            - 'scripts/browser-test-timeouts.ts'\n            - '!scripts/browser-test-timeouts.ts'\n",
  )
  expect(checkSiteAdmission(excluded, turbo, manifest)).toEqual([
    'Site workflow pull_request excludes scripts/browser-test-timeouts.ts',
  ])
})

const FORBIDDEN_UNKNOT_FILES = [
  '.unknot.json',
  '.unknot.allow',
  'packages/.unknot.json',
  'packages/.unknot.allow',
] as const

function findUnknotOverrides(rootDir: string): string[] {
  return FORBIDDEN_UNKNOT_FILES.filter((rel) =>
    Boolean(lstatSync(resolve(rootDir, rel), { throwIfNoEntry: false })),
  )
}

test('ordinary CI runs the structure gate over all packages without unknot config or allow overrides', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const condition =
    "${{ github.event_name != 'pull_request' || steps.filter.outputs.code == 'true' }}"
  expect(runsStep(actual.workflow, 'ci', 'bun run lint:structure', condition)).toBe(true)
  const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
    readonly scripts: Record<string, string>
  }
  expect(manifest.scripts['lint:structure']).toBe('standards structure packages')
  expect(findUnknotOverrides(root)).toEqual([])

  const scratch = mkdtempSync(join(tmpdir(), 'singapore-unknot-scope-'))
  try {
    mkdirSync(join(scratch, 'packages'), { recursive: true })
    writeFileSync(join(scratch, 'packages', '.unknot.json'), '{"ignore":["debt/**"]}\n')
    expect(findUnknotOverrides(scratch)).toEqual(['packages/.unknot.json'])

    writeFileSync(join(scratch, '.unknot.json'), '{"projects":["packages/core"]}\n')
    writeFileSync(join(scratch, '.unknot.allow'), 'long-file packages/debt/big.ts\n')
    symlinkSync('missing-target', join(scratch, 'packages', '.unknot.allow'))
    expect(findUnknotOverrides(scratch)).toEqual([
      '.unknot.json',
      '.unknot.allow',
      'packages/.unknot.json',
      'packages/.unknot.allow',
    ])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
