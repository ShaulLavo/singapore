import { strict as assert } from 'node:assert'
import { readFileSync, readdirSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

function read(file) {
  return gunzipSync(readFileSync('browser/' + file))
    .toString()
    .trim()
}
function median(values) {
  const a = values.toSorted((x, y) => x - y)
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2
}
function checkCase(layout, name, group, rounds) {
  assert.equal(group.length, rounds)
  const active = ['direct', 'both', 'repeat-direct'].includes(layout) && !name.startsWith('edited')
  for (const [i, row] of group.entries()) {
    assert.equal(row.trial, i)
    assert.equal(row.applied, 1)
    assert.equal(row.direct, Number(active))
    assert.equal(row.count, Number(name.split('-')[1]))
    assert(row.sync >= row.buffer && row.buffer >= 0 && row.frames >= row.sync)
  }
}
function display(header, rows, name) {
  const groups = header.layouts.map((layout) =>
    rows.filter((r) => r.name === name && r.layout === layout),
  )
  for (const group of groups) {
    const layout = group[0].layout
    checkCase(layout, name, group, header.rounds)
    const ratios = group.map((s, i) => s.sync / groups[0][i].sync)
    const stats = ['sync', 'buffer', 'frames'].map((k) => median(group.map((s) => s[k])).toFixed(2))
    console.log(
      name,
      layout,
      stats.join(' '),
      Math.round(1000 * median(ratios) - 1000) / 10 + '%',
      ratios.filter((r) => r < 1).length,
    )
  }
}
function timing(file) {
  const [header, ...rows] = read(file)
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.equal(rows.length, header.rounds * header.names.length * header.layouts.length)
  if (header.warm) {
    assert.equal(header.hashes.avl, header.hashes.repeat)
    assert.equal(header.hashes.direct, header.hashes['repeat-direct'])
  }
  console.log(
    file,
    header.version,
    'synchronous, buffer, two frames (ms), paired change in synchronous time, wins',
  )
  for (const name of header.names) display(header, rows, name)
  return rows.length
}
function attribution(file) {
  const { profile } = JSON.parse(read(file))
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]))
  const parents = new Map()
  for (const n of profile.nodes) for (const child of n.children ?? []) parents.set(child, n.id)
  function chain(id) {
    const names = []
    for (let i = id; i !== undefined; i = parents.get(i))
      names.push(nodes.get(i).callFrame.functionName)
    return names
  }
  const matched = profile.samples.filter((id) => {
    const names = chain(id)
    return (
      names.includes('projectDecorationRangeThroughEdits') &&
      names.includes('carryElsewhereForward')
    )
  })
  assert(matched.length > 0)
  console.log(
    file,
    matched.length,
    'of',
    profile.samples.length,
    'samples under off-screen range projection',
  )
}
const files = readdirSync('browser')
const counts = files.filter((n) => n.endsWith('.jsonl.gz')).map(timing)
for (const file of files.filter((n) => n.endsWith('.profile.json.gz'))) attribution(file)
console.log(
  'Verified',
  counts.reduce((x, y) => x + y, 0),
  'browser actions',
)
