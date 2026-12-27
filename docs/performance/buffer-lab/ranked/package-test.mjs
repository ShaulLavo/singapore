// Exercise the proposed dispatch with the full upstream test suite in an
// isolated directory. This script never writes to the production package.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const dir = mkdtempSync(tmpdir() + '/singapore-rank-')
const local = 'f64d6f3ec380c06f21acf95d70efb362e94f83ee'
const precision = 'ca1fe9eae1bb5cc769bdc2c9c503720ce05833ad'
const pkg = resolve('../../../packages/textbuffer')
const read = (file) => readFileSync(file, 'utf8')
const output = (name, text) => writeFileSync(dir + '/src/' + name, text)
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
function setup() {
  cpSync('.input', dir + '/src', {
    recursive: true,
    filter: (file) => file === '.input' || file.endsWith('.ts'),
  })
  const files = git('ls-tree', '--full-tree', '--name-only', local + ':packages/textbuffer/src')
    .trim()
    .split('\n')
  const tests = files.filter((f) => f.endsWith('.test.ts'))
  assert.equal(tests.length, 17, 'Incomplete test inputs for the pinned base')
  for (const name of tests) output(name, git('show', local + ':packages/textbuffer/src/' + name))
  output('orders.test.ts', git('show', precision + ':packages/textbuffer/src/orders.test.ts'))
  for (const file of ['package.json', 'tsconfig.json', 'vitest.config.ts'])
    cpSync(pkg + '/' + file, dir + '/' + file)
  symlinkSync(pkg + '/node_modules', dir + '/node_modules', 'dir')
}
function install() {
  const dispatch = read(dir + '/src/edits.ts')
  const marker = 'const ordered = applied.length'
  assert.equal(dispatch.split(marker).length, 2)
  const condition = 'if (useBuilder(snapshot, applied)) return buildBatch(snapshot, applied, epoch)'
  output(
    'edits.ts',
    "import {useBuilder} from './dispatch.mjs'\nimport {buildBatch} from './direct.mjs'\n" +
      dispatch.replace(marker, condition + '\n  ' + marker),
  )
  const original = read('ranked/batch.mjs')
  output('dispatch.mjs', read('ranked/dispatch.mjs'))
  output(
    'direct.mjs',
    original.replaceAll(/(from '\.\/\w+)\.js'/g, "$1'").replace("'./layout'", "'./layout.mjs'"),
  )
  const rows = read('.gen/avl-ranked/layout.js').split('export {bulkRoot')[0]
  const builder = read('bulk-avl.mjs')
    .replace('function bulkRoot', 'function build')
    .replaceAll('bulkRoot(', 'build(')
  output('layout.mjs', "import {createNode} from './node'\n" + rows + builder)
  output('adoption.test.ts', read('ranked/adoption.fixture.mjs'))
}
try {
  setup()
  install()
  execFileSync('bun', ['run', 'test'], { cwd: dir, stdio: 'inherit' })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
