import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

const local = 'f64d6f3ec380c06f21acf95d70efb362e94f83ee'
const precision = 'ca1fe9eae1bb5cc769bdc2c9c503720ce05833ad'
const prior = 'b9340d3885653764c348ec037b1c5c2599cc98b0'
const base = '12fdc4c9191536cc7d142ac12f81a2d36fe91364'
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
const get = (rev, file) => git('show', rev + ':packages/textbuffer/' + file)
mkdirSync('.input', { recursive: true })
const put = (file, source) => writeFileSync('.input/' + file, source)
for (const rev of [precision, local]) {
  if (git('rev-parse', rev + '^').trim() !== base) throw Error('Unexpected base')
}
const files = git('ls-tree', '--full-tree', '--name-only', local + ':packages/textbuffer/src')
  .trim()
  .split('\n')
for (const file of files) {
  if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue
  put(file, get(file === 'orders.ts' ? precision : local, 'src/' + file))
}
for (const file of ['engine', 'tree', 'fixtures', 'worker']) {
  put('prior-' + file + '.mjs', get(prior, 'bench/packed/' + file + '.mjs'))
}
for (const file of ['support.mjs', 'fixtures.mjs', 'upstream.json'])
  put(file, get(base, 'bench/' + file))
put('source.txt', get(base, 'src/tree.ts'))
put('windows.txt', git('show', base + ':packages/core/src/text/textWindows.ts'))
