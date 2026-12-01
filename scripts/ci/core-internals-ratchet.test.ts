import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  afterEach,
  describe,
  expect,
  it,
} from '../../packages/editor/node_modules/vitest/dist/index.js'
import { checkCoreInternalsRatchet, readCoreInternalsBaseline } from './core-internals-ratchet'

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

  it('rejects baseline growth and malformed baselines', () => {
    const rootDir = createFixture({
      'scripts/ci/core-internals-baseline.json': JSON.stringify({ maxExports: 10 }),
      'packages/core/src/index.ts': 'export const a = 1\n',
      'packages/core/src/internals.ts': 'export const b = 2\n',
    })
    const result = checkCoreInternalsRatchet({
      rootDir,
      previousBaseline: { maxExports: 8 },
    })
    expect(result.errors).toContain('Core internals baseline maxExports grew from 8 to 10.')
    expect(() => readCoreInternalsBaseline('{"maxExports": -1}')).toThrow()
    expect(() => readCoreInternalsBaseline('[]')).toThrow()
  })
})
