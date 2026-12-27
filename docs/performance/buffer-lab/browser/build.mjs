import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

function measureEdits(dir, direct) {
  const input = direct ? 'avl-ranked' : 'avl'
  cpSync('.gen/' + input, dir, { recursive: true })
  const path = dir + '/edits.js'
  const old = readFileSync(path, 'utf8')
  const name = 'export const applyBatchToPieceTable ='
  assert.equal(old.split(name).length, 2)
  let next = old.replace(name, 'const apply =')
  if (direct) next = select(next, dir)
  writeFileSync(
    path,
    next +
      `
export function applyBatchToPieceTable(snapshot,edits) {
  const metrics = globalThis.metrics
  if (!metrics) return apply(snapshot,edits)
  const start = performance.now()
  const result = apply(snapshot,edits)
  metrics.ms += performance.now() - start
  metrics.applied++
  metrics.edits += edits.length
  return result
}
`,
  )
}
function select(src, dir) {
  cpSync('ranked/dispatch.mjs', dir + '/dispatch.js')
  const before = 'if (eligible(snapshot, applied)) return buildBatch(snapshot, applied, epoch)'
  assert.equal(src.split(before).length, 2)
  const body = `if (useBuilder(snapshot, applied)) {
    if (globalThis.metrics)globalThis.metrics.direct++
    return buildBatch(snapshot, applied, epoch)
  }`
  return "import {useBuilder} from './dispatch.js'\n" + src.replace(before, body)
}

function patchFind({ path }) {
  const src = readFileSync(path, 'utf8')
  const marker =
    'this.elsewhere = edits ? this.elsewhere.map((range) => projectDecorationRangeThroughEdits('
  assert.equal(src.split(marker).length, 2)
  const body =
    'const project = edits && projector(edits, projectDecorationRangeThroughEdits); this.elsewhere = edits ? this.elsewhere.map((range) => project('
  const link = 'import {projector} from ' + JSON.stringify(resolve('browser/projection.mjs'))
  return { contents: link + ';\n' + src.replace(marker, body), loader: 'js' }
}
function plugin(dir) {
  return {
    name: 'isolated-buffer',
    setup(build) {
      if (indexed) build.onLoad({ filter: /packages\/find\/dist\/plugin\.js$/ }, patchFind)
      build.onResolve({ filter: /^@singapore-editor\/textbuffer(?:\/.*)?$/ }, ({ path }) => {
        const file = path.split('/')[2] ?? 'index'
        return { path: resolve(dir, file + '.js') }
      })
    },
  }
}

const profile = process.argv.includes('--profile')
const indexed = process.argv.includes('--indexed')
function prefix() {
  if (profile) return '.gen/profile-'
  return indexed ? '.gen/indexed-' : '.gen/browser-'
}
for (const version of ['avl', 'direct']) {
  const dir = prefix() + version
  measureEdits(dir, version === 'direct')
  const built = await Bun.build({
    entrypoints: ['browser/entry.mjs'],
    target: 'browser',
    format: 'iife',
    minify: !profile,
    plugins: [plugin(dir)],
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  if (!built.success) throw new AggregateError(built.logs)
  for (const file of built.outputs) {
    if (file.path.endsWith('.js')) writeFileSync(dir + '/bundle.js', await file.text())
    if (file.path.endsWith('.css')) writeFileSync(dir + '/bundle.css', await file.text())
  }
}
