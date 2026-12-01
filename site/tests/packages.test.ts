import { test, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { isAbsolute, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { packages } from '../scripts/packages'

const root = fileURLToPath(new URL('../../packages/', import.meta.url))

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
