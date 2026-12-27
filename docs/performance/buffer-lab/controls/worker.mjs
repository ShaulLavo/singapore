import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { loadAdapter } from '../../../../packages/textbuffer/bench/adapters.mjs'
import { input } from '../recorded/inputs.mjs'
import { indexLines, oraclePoint, randomSource } from '../.input/fixtures.mjs'
import { engine } from '../.gen/engine.mjs'
const [variant, name, trial] = process.argv.slice(2)
const trace = input(name)
const starts = indexLines(trace.endContent)
const random = randomSource(27189 + Number(trial) * 239)
const positions = Array.from({ length: 2500 }, () => random(trace.endContent.length - 128))
const editTimes = new Float64Array(trace.transactions)
async function builder() {
  if (variant === 'wide') {
    Object.assign(process.env, { KIND: 'b', WIDTH: '32', FAN: '16', PACK: 'obj', FAST: '1' })
    const api = await engine('page-cold-bulk')
    return () => {
      let s = api.create('')
      return {
        batch: (edits) => {
          s = api.apply(s, edits)
        },
        full: () => api.reads.readPieceTableTextRange(s, 0, s.length),
        range: (a, b) => api.reads.readPieceTableTextRange(s, a, b),
        point: (offset) => api.positions.offsetToPoint(s, offset),
        lineCount: () => s.root.subtreeLineBreaks + 1,
      }
    }
  }
  if (['avl', 'repeat', 'transient'].includes(variant)) {
    const retention = variant === 'transient' ? 'history' : 'always'
    const adapter = await loadAdapter('singapore', { singapore: resolve('.gen/avl') }, retention)
    return () => adapter.create('')
  }
  const adapter = await loadAdapter(variant)
  return () => adapter.create('')
}
const create = await builder()

function apply(doc, group) {
  if (group.length === 1 && doc.edit) return doc.edit(group[0])
  // The trace is a sequence of right-to-left edits. At the same offset,
  // later inserts precede earlier ones. ChangeSet takes final document order.
  if (variant === 'codemirror') return doc.batch(group.toReversed())
  doc.batch(group)
}

function run(doc, limit) {
  for (let i = 0; i < limit; i++) {
    const group = trace.edits[i]
    const t = performance.now()
    apply(doc, group)
    editTimes[i] = (performance.now() - t) * 1000
  }
}
function memory() {
  global.gc()
  global.gc()
  const usage = process.memoryUsage()
  return usage.heapUsed + usage.arrayBuffers
}
function time(task) {
  const start = process.cpuUsage()
  const t = performance.now()
  task()
  const wall = performance.now() - t
  const { user, system } = process.cpuUsage(start)
  return { wall, cpu: (user + system) / 1000 }
}
function measure() {
  for (let i = 0; i < 3; i++) run(create(), 2000)
  const before = memory()
  const doc = create()
  const timing = time(() => run(doc, trace.transactions))
  const retained = (memory() - before) / 1048576
  assert(doc.full() === trace.endContent)
  assert.equal(doc.lineCount(), starts.length)
  let sum = 0
  const query = () => {
    for (const pos of positions) {
      const p = doc.point(pos)
      sum += doc.range(pos, pos + 128).charCodeAt(63) + p.row + p.column
    }
  }
  query()
  const reads = time(query)
  for (const pos of positions) {
    assert.deepEqual(doc.point(pos), oraclePoint(starts, pos))
    assert.equal(doc.range(pos, pos + 128), trace.endContent.slice(pos, pos + 128))
  }
  editTimes.sort()
  const p99 = editTimes[Math.ceil(0.99 * trace.transactions) - 1]
  return { name, variant, ...timing, p99, retained, reads, sum, transactions: trace.transactions }
}
console.log(JSON.stringify(measure()))
