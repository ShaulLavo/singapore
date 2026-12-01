import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const compareDir = dirname(fileURLToPath(import.meta.url))
const runPath = resolve(compareDir, 'run.mjs')

test('run.mjs rejects unknown --theme values and non-singapore --theme vscode', () => {
  const unknown = spawnSync(process.execPath, [runPath, '--theme', 'monokai'], {
    cwd: compareDir,
    encoding: 'utf8',
  })
  assert.notEqual(unknown.status, 0)
  assert.match(unknown.stderr, /RangeError/)

  const multiEditor = spawnSync(
    process.execPath,
    [runPath, '--theme', 'vscode', '--editors', 'singapore,monaco'],
    {
      cwd: compareDir,
      encoding: 'utf8',
    },
  )
  assert.notEqual(multiEditor.status, 0)
  assert.match(multiEditor.stderr, /RangeError/)
})

test('singapore.js wires imported VS Code theme mode from the theme query parameter', async () => {
  const source = await readFile(resolve(compareDir, 'singapore.js'), 'utf8')
  assert.match(source, /params\.get\('theme'\) === 'vscode'/)
  assert.match(source, /format:\s*'vscode'/)
  assert.match(source, /resolveTheme:\s*async\s*\(\)\s*=>\s*BENCH_VSCODE_THEME/)
})
