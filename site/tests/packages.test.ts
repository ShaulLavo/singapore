import { test, expect } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSiteDependencies, loadPackages } from '../scripts/packages'

const root = fileURLToPath(new URL('../../packages/', import.meta.url))
const packages = loadPackages()

test('documents the portable core entry and omits its internal declarations', () => {
  const core = packages.find((entry) => entry.name === '@singapore-editor/core')
  expect(core?.entryPoints).toEqual([resolve(root, 'core/dist/index.d.ts')])
})

test('published package groups have existing public declaration entry points', () => {
  expect(packages.length).toBeGreaterThan(0)
  for (const entry of packages) {
    expect(entry.name).toMatch(/^@singapore-editor\//)
    expect(entry.private).not.toBe(true)
    expect(entry.entryPoints.length, entry.name).toBeGreaterThan(0)
    for (const path of entry.entryPoints) {
      expect(isAbsolute(path), path).toBe(true)
      expect(path).toBe(normalize(path))
      expect(relative(root, path)).not.toContain('internal')
      expect(existsSync(path), path).toBe(true)
    }
  }
})

test('the site depends on the workspace copy of every documented package', () => {
  const site = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const names = packages.map((entry) => entry.name)
  expect(names.filter((name) => site.dependencies[name] !== 'workspace:*')).toEqual([])
})

test('a documented package missing from the site dependencies fails with its name', () => {
  const dependencies = { '@singapore-editor/core': 'workspace:*' }
  expect(() => assertSiteDependencies(['@singapore-editor/core'], dependencies)).not.toThrow()
  expect(() =>
    assertSiteDependencies(['@singapore-editor/core', '@singapore-editor/added'], dependencies),
  ).toThrow(/must depend on @singapore-editor\/added as "workspace:\*"/)
  expect(() => assertSiteDependencies(['toString'], dependencies)).toThrow(/toString/)
})

test('a documented package that resolves outside the workspace fails', () => {
  for (const specifier of [
    'npm:@singapore-editor/core@0.0.18',
    '0.0.18',
    'file:../packages/core',
  ]) {
    expect(() =>
      assertSiteDependencies(['@singapore-editor/core'], { '@singapore-editor/core': specifier }),
    ).toThrow(/@singapore-editor\/core/)
  }
})

test('the package scan skips stray files, manifestless directories and private or foreign packages', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'singapore-packages-'))
  try {
    writeFileSync(join(scratch, '.DS_Store'), '')
    writeFileSync(join(scratch, 'notes.md'), '')
    mkdirSync(join(scratch, 'scratch-dir'))
    for (const [directory, manifest] of [
      ['private-tool', { name: '@singapore-editor/private-tool', private: true }],
      ['foreign', { name: 'unrelated-tool' }],
    ] as const) {
      mkdirSync(join(scratch, directory))
      writeFileSync(join(scratch, directory, 'package.json'), JSON.stringify(manifest))
    }
    mkdirSync(join(scratch, 'demo'))
    writeFileSync(
      join(scratch, 'demo/package.json'),
      JSON.stringify({
        name: '@singapore-editor/demo',
        exports: { '.': { types: './dist/index.d.ts' } },
      }),
    )
    const found = loadPackages(scratch, { '@singapore-editor/demo': 'workspace:*' })
    expect(found.map((entry) => entry.name)).toEqual(['@singapore-editor/demo'])
    expect(() => loadPackages(scratch, {})).toThrow(/@singapore-editor\/demo/)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
