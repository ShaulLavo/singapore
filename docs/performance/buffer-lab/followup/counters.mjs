import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { engine } from '../.gen/engine.mjs'
import { fixture } from '../workloads.mjs'

function build(name, base) {
  const dir = '.gen/' + name
  const avl = base === 'avl'
  cpSync('.gen/' + base, dir, { recursive: true })
  const file = dir + (avl ? '/node.js' : '/tree.js')
  const src = readFileSync(file, 'utf8')
  const instrumented = avl
    ? src.replace(
        '=> node.epoch === epoch ? node : cloneNode(node, epoch);',
        '=> { if(node.epoch===epoch){stats.reuse++;return node} stats.copies++;return cloneNode(node,epoch) };',
      )
    : src.replace(
        'if (reuse && node.epoch === epoch) return node',
        'if (reuse && node.epoch === epoch) {stats.reuse++; return node} stats.copies++; stats.slots+=node.children?.length ?? node.subtreePieces',
      )
  assert.notEqual(instrumented, src)
  writeFileSync(file, 'export const stats={reuse:0,copies:0,slots:0}\n' + instrumented)
}
async function probe(base, copy) {
  const name = base + '-count' + Number(copy)
  build(name, base)
  if (copy) process.env.COPY = '1'
  else delete process.env.COPY
  const api = await engine(name)
  const { stats } = await import(
    '../.gen/' + name + '/' + (base === 'avl' ? 'node' : 'tree') + '.js'
  )
  const data = {}
  for (const scenario of ['typing', 'random', 'eight-cursors', 'medium']) {
    const { initial, operations, expected } = fixture(scenario, 7, false)
    let s = api.create(initial)
    Object.assign(stats, { copies: 0, reuse: 0, slots: 0 })
    for (const edits of operations) s = api.apply(s, edits)
    assert.equal(api.inspect(s).value, expected)
    data[scenario] = { ...stats, height: s.root.height, pieces: s.pieceCount }
  }
  return data
}
Object.assign(process.env, { PACK: 'obj', WIDTH: '32', FAN: '16', FAST: '1' })
const report = {
  avl: await probe('avl', false),
  pages: await probe('page', false),
  copy: await probe('page', true),
}
console.log(JSON.stringify(report, null, 2))
