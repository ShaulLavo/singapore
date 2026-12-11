import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  afterEach,
  describe,
  expect,
  it,
} from '../../packages/editor/node_modules/vitest/dist/index.js'
import {
  checkCoreInternalsRatchet,
  collectModuleExportNames,
  readCoreInternalsBaseline,
} from './core-internals-ratchet'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const scratchDirs: string[] = []

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function createFixture(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'core-internals-ratchet-'))
  scratchDirs.push(dir)
  for (const [relativePath, content] of Object.entries(files)) {
    const absolute = path.join(dir, relativePath)
    mkdirSync(path.dirname(absolute), { recursive: true })
    writeFileSync(absolute, content)
  }
  return dir
}

describe('core/internals export-count ratchet', () => {
  it('passes on the live workspace with zero public duplicates', () => {
    const result = checkCoreInternalsRatchet()
    expect(result.errors).toEqual([])
    expect(result.duplicates).toEqual([])
    expect(result.internalsCount).toBeLessThanOrEqual(result.maxExports)
  })

  it('wires CORE_INTERNALS_BASE into the CI health step', () => {
    const ciWorkflow = readFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8')
    const healthBlock = ciWorkflow.match(
      /- name: Check architecture health baselines[\s\S]*?run:.*bun run health/,
    )?.[0]
    expect(healthBlock).toBeDefined()
    expect(healthBlock).toContain('CORE_INTERNALS_BASE:')
    expect(healthBlock).toContain('HEAD^1')
  })

  it('counts all TypeScript export forms via resolved module exports', () => {
    const rootDir = createFixture({
      'node_modules/fake-pkg/package.json': JSON.stringify({
        name: 'fake-pkg',
        types: './index.d.ts',
      }),
      'node_modules/fake-pkg/index.d.ts': 'export declare const fromPkg: number\n',
      'packages/core/src/fromJsExt.ts': 'export const fromJsSpec = 1\n',
      'packages/core/src/internals.ts': [
        'export namespace DeclaredNs { export const inner = 1 }',
        'export const { destructuredA, nested: { destructuredB } } = { destructuredA: 1, nested: { destructuredB: 2 } }',
        "export * from './fromJsExt.js'",
        "export * from 'fake-pkg'",
        'export type AliasType = string',
      ].join('\n'),
    })
    const exports = collectModuleExportNames(
      path.join(rootDir, 'packages/core/src/internals.ts'),
      rootDir,
    )
    expect(Array.from(exports).toSorted()).toEqual([
      'AliasType',
      'DeclaredNs',
      'destructuredA',
      'destructuredB',
      'fromJsSpec',
      'fromPkg',
    ])
  })

  it('rejects growth past maxExports including wildcard re-exports', () => {
    const rootDir = createFixture({
      'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 2 }),
      'packages/core/src/index.ts': 'export const publicOne = 1\n',
      'packages/core/src/helper.ts': 'export const a = 1\nexport const b = 2\n',
      'packages/core/src/internals.ts': "export * from './helper'\nexport const c = 3\n",
    })
    const result = checkCoreInternalsRatchet({ rootDir })
    expect(result.internalsCount).toBe(3)
    expect(result.errors).toContain(
      '@singapore-editor/core/internals exports 3 symbols, exceeding ratchet ceiling 2.',
    )
  })

  it('rejects exports duplicated between core public index and internals', () => {
    const rootDir = createFixture({
      'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 5 }),
      'packages/core/src/shared.ts': 'export type Shared = string\n',
      'packages/core/src/index.ts': "export type { Shared } from './shared'\n",
      'packages/core/src/internals.ts': "export type { Shared } from './shared'\n",
    })
    const result = checkCoreInternalsRatchet({ rootDir })
    expect(result.duplicates).toEqual(['Shared'])
    expect(result.errors).toContain(
      '@singapore-editor/core/internals duplicates public @singapore-editor/core export "Shared".',
    )
  })

  it('rejects raising maxExports in a PR against the git base ref via CLI', () => {
    const rootDir = createFixture({
      'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 1 }),
      'packages/core/src/index.ts': 'export const pub = 1\n',
      'packages/core/src/internals.ts': 'export const a = 1\n',
    })
    const git = (args: string[]) =>
      execFileSync('git', args, {
        cwd: rootDir,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
        stdio: 'pipe',
      })
    git(['init'])
    git(['add', '.'])
    git(['commit', '-m', 'base'])

    writeFileSync(
      path.join(rootDir, 'scripts/ci/core-internals-baseline.json'),
      JSON.stringify({ maxExports: 2 }),
    )
    writeFileSync(
      path.join(rootDir, 'packages/core/src/internals.ts'),
      'export const a = 1\nexport const b = 2\n',
    )

    const cli = spawnSync('bun', [path.join(repoRoot, 'scripts/ci/core-internals-ratchet.ts')], {
      cwd: rootDir,
      env: {
        ...process.env,
        CORE_INTERNALS_ROOT: rootDir,
        CORE_INTERNALS_BASE: 'HEAD',
      },
      encoding: 'utf8',
    })
    expect(cli.status).toBe(1)
    expect(cli.stderr).toContain('Core internals baseline maxExports grew from 1 to 2.')
  })

  it('rejects missing local, package, transitive wildcard targets and missing named re-exports via CLI', () => {
    const cases: readonly { readonly name: string; readonly files: Record<string, string> }[] = [
      {
        name: 'missing local wildcard',
        files: {
          'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 10 }),
          'packages/core/src/index.ts': 'export const pub = 1\n',
          'packages/core/src/internals.ts': "export * from './missingLocal'\n",
        },
      },
      {
        name: 'missing package wildcard',
        files: {
          'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 10 }),
          'packages/core/src/index.ts': 'export const pub = 1\n',
          'packages/core/src/internals.ts': "export * from 'nonexistent-pkg-xyz'\n",
        },
      },
      {
        name: 'missing transitive wildcard',
        files: {
          'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 10 }),
          'packages/core/src/index.ts': 'export const pub = 1\n',
          'packages/core/src/barrel.ts': "export * from './missingLeaf'\n",
          'packages/core/src/internals.ts': "export * from './barrel'\n",
        },
      },
      {
        name: 'missing named re-export member',
        files: {
          'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 10 }),
          'packages/core/src/index.ts': 'export const pub = 1\n',
          'packages/core/src/present.ts': 'export const exists = 1\n',
          'packages/core/src/internals.ts': "export { missingMember } from './present'\n",
        },
      },
      {
        name: 'missing named re-export in transitive declaration file',
        files: {
          'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 10 }),
          'node_modules/bad-dts-pkg/package.json': JSON.stringify({
            name: 'bad-dts-pkg',
            types: './index.d.ts',
          }),
          'node_modules/bad-dts-pkg/leaf.d.ts': 'export declare const present: number\n',
          'node_modules/bad-dts-pkg/index.d.ts': "export { missingMember } from './leaf.js'\n",
          'packages/core/src/index.ts': 'export const pub = 1\n',
          'packages/core/src/internals.ts': "export * from 'bad-dts-pkg'\n",
        },
      },
    ]

    for (const testCase of cases) {
      const rootDir = createFixture(testCase.files)
      const result = checkCoreInternalsRatchet({ rootDir })
      expect(result.errors.length, testCase.name).toBeGreaterThan(0)

      const cli = spawnSync('bun', [path.join(repoRoot, 'scripts/ci/core-internals-ratchet.ts')], {
        cwd: rootDir,
        env: { ...process.env, CORE_INTERNALS_ROOT: rootDir, CORE_INTERNALS_BASE: '' },
        encoding: 'utf8',
      })
      expect(cli.status, testCase.name).toBe(1)
      expect(cli.stderr, testCase.name).toContain('Core internals ratchet failed:')
    }
  })

  it('accepts valid type re-exports using explicit resolution-mode attributes', () => {
    const rootDir = createFixture({
      'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 2 }),
      'node_modules/fixture-package/package.json': JSON.stringify({
        name: 'fixture-package',
        exports: {
          '.': {
            require: {
              types: './require.d.ts',
              default: './require.cjs',
            },
          },
        },
      }),
      'node_modules/fixture-package/require.d.ts':
        'export interface Fixture { readonly ok: true }\n',
      'packages/core/src/index.ts': 'export const pub = 1\n',
      'packages/core/src/internals.ts':
        'export type { Fixture } from \'fixture-package\' with { "resolution-mode": "require" }\n',
    })
    const result = checkCoreInternalsRatchet({ rootDir })
    expect(result.errors).toEqual([])
    expect(result.internalsCount).toBe(1)
  })

  it('accepts valid synthetic default re-exports from CommonJS export = declarations', () => {
    const rootDir = createFixture({
      'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 2 }),
      'node_modules/cjs-fixture/package.json': JSON.stringify({
        name: 'cjs-fixture',
        types: './index.d.cts',
      }),
      'node_modules/cjs-fixture/index.d.cts': 'declare function fn(): number\nexport = fn\n',
      'packages/core/src/index.ts': 'export const pub = 1\n',
      'packages/core/src/internals.ts': "export { default as Fixture } from 'cjs-fixture'\n",
    })
    const result = checkCoreInternalsRatchet({ rootDir })
    expect(result.errors).toEqual([])
    expect(result.internalsCount).toBe(1)
  })

  it('rejects malformed baselines', () => {
    expect(() => readCoreInternalsBaseline('{"maxExports": -1}')).toThrow()
    expect(() => readCoreInternalsBaseline('[]')).toThrow()
  })
})
