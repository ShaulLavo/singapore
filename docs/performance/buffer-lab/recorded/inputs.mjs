import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'

export const ref = '762fa6c51605c88a05ebe5c4b9d4540caca30b97'
export const expected = {
  rustcode: 'a13d472b5641dcad18d52882eff8c2d68ecbc27aa0f1e5a17eeb42f0f3130f38',
  sveltecomponent: '0393353a1ff0281f4a2adad080b0843bffa7988f9a4869ed04faf0984f78a234',
  'seph-blog1': '43b5d326ca8c9094cd94e28ab66cd2f3073ce2893db959a0388c53f0aed8156d',
  'automerge-paper': '42c0ff1720c0cad77077e190e36135c9cab9f7bbc266351c0a7fe4981c6a1546',
}
export function check(name, bytes) {
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected[name])
}
function transaction({ patches }) {
  let limit = Infinity
  return patches.map(([from, n, text]) => {
    assert(from + n <= limit && from >= 0 && n >= 0)
    assert(!/[\ud800-\udfff]/.test(text), 'Codepoint conversion needed')
    limit = from
    return { from, to: from + n, text }
  })
}
export function input(name) {
  assert(Object.hasOwn(expected, name))
  const bytes = readFileSync('.input/' + name + '.json.gz')
  check(name, bytes)
  const { startContent, endContent, txns } = JSON.parse(gunzipSync(bytes))
  assert.equal(startContent, '')
  const edits = txns.map(transaction)
  const counts = edits.map((t) => t.length)
  const patches = counts.reduce((a, b) => a + b, 0)
  const max = counts.reduce((a, b) => Math.max(a, b), 0)
  return {
    edits,
    endContent,
    transactions: edits.length,
    patches,
    max,
    multi: counts.filter((n) => n > 1).length,
  }
}
