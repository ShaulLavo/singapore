// Variable spacing, Unicode, deletions and multiline replacements on a
// different distribution from the constant-width calibration edits.
import assert from 'node:assert/strict'
import { randomSource } from '../.input/fixtures.mjs'
export function holdout(count, prior, trial, clustered) {
  const rnd = randomSource((Number(trial) + 1) * 123457)
  const indexes = new Set()
  if (clustered) {
    const at = rnd(count - prior)
    for (let i = at; i < at + prior; i++) indexes.add(i)
  }
  while (indexes.size < prior) indexes.add(rnd(count))
  const original = []
  const final = []
  const setup = []
  const edits = []
  let offset = 0
  const choices = ['', 'field', 'data.字段', 'value\n  + next', '✨']
  for (let i = 0; i < count; i++) {
    const lead = ' '.repeat(rnd(10)) + 'let ' + i + ' = '
    const prefix = lead + 'φ/'.repeat(rnd(11))
    const tail = '; // ' + '.'.repeat(rnd(37)) + '😀\n'
    const replacement = choices[rnd(choices.length)]
    const from = offset + prefix.length
    if (indexes.has(i)) setup.push({ from: offset, to: offset + 1, text: '@' })
    edits.push({ from, to: from + 3, text: replacement })
    original.push(prefix + 'foo' + tail)
    final.push((indexes.has(i) ? '@' + prefix.slice(1) : prefix) + replacement + tail)
    offset = from + 3 + tail.length
  }
  assert.equal(setup.length, prior)
  return { initial: original.join(''), expected: final.join(''), setup, edits: edits.reverse() }
}

export function typescript(count, prior, trial, source) {
  const pattern = /\b(node|piece|order)\b/g
  const occurrences = Array.from(source.matchAll(pattern)).length
  const initial = source.repeat(Math.ceil(count / occurrences))
  const matches = Array.from(initial.matchAll(pattern)).slice(0, count)
  const rnd = randomSource(Number(trial) * 65537 + 8527)
  const indexes = new Set()
  while (indexes.size < prior) indexes.add(rnd(count))
  const setup = Array.from(indexes, (i) => {
    const from = matches[i].index + 1
    return { from, to: from + 1, text: '_' }
  })
  const names = { node: 'cursorNode', piece: 'part', order: 'rank' }
  const edits = matches.map((m) => ({
    from: m.index,
    to: m.index + m[0].length,
    text: names[m[0]],
  }))
  let i = 0
  const expected = initial.replace(pattern, (match) => (i++ < count ? names[match] : match))
  return { initial, setup, edits, expected }
}
