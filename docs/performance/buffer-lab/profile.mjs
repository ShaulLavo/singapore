import { Session } from 'node:inspector/promises'
import { engine } from './.gen/engine.mjs'
import { fixture } from './workloads.mjs'
import { writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
const [layout, name, out] = process.argv.slice(2)
const api = await engine(layout)
const input = fixture(name, 7, false)
function setup() {
  const s = api.create(input.initial)
  return input.setup.length ? api.apply(s, input.setup) : s
}
function run(s) {
  for (const edits of input.operations) s = api.apply(s, edits)
  if (s.length !== input.expected.length) throw Error('Bad length')
}
const saved = setup()
run(saved)
const session = new Session()
session.connect()
await session.post('Profiler.enable')
await session.post('Profiler.setSamplingInterval', { interval: 250 })
await session.post('Profiler.start')
for (let i = 0; i < 6; i++) run(saved)
const { profile } = await session.post('Profiler.stop')
session.disconnect()
writeFileSync(out + '.json.gz', gzipSync(JSON.stringify(profile)))
const hot = profile.nodes.toSorted((a, b) => b.hitCount - a.hitCount).slice(0, 16)
console.log(
  out,
  profile.samples.length,
  hot.map((n) => n.callFrame.functionName + ' ' + n.hitCount).join(', '),
)
