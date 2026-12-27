import { respond } from './host.mjs'
import { createRequire } from 'node:module'
import { readFileSync, existsSync, appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { cpus, release, loadavg } from 'node:os'
import assert from 'node:assert/strict'
const require = createRequire(new URL('../../../../packages/editor/package.json', import.meta.url))
const playwright = require('@playwright/test')
const [output, browserName = 'chromium', rounds = '8'] = process.argv.slice(2)
assert(!existsSync(output))
const append = (r) => appendFileSync(output, JSON.stringify(r) + '\n')
const names = [
  'plain-256',
  'plain-1024',
  'plain-4096',
  'find-4096',
  'plain-20000',
  'find-20000',
  'edited-4096',
]
const indexed = process.argv.includes('--indexed')
const matrix = process.argv.includes('--matrix')
const warm = process.argv.includes('--warm')
function group() {
  if (warm) return ['avl', 'direct', 'repeat', 'repeat-direct']
  return matrix ? ['avl', 'direct', 'indexed', 'both'] : ['avl', 'direct']
}
function cases() {
  if (warm) return ['edited-4096', 'plain-4096', 'plain-20000']
  if (!matrix) return names
  return names.filter((n) => n === 'plain-20000' || n.startsWith('find-') || n.startsWith('edited'))
}
const layouts = group()
const selection = cases()
const optimized = (layout) => ['direct', 'both', 'repeat-direct'].includes(layout)
const script = new Map()
const hashes = {}
for (const layout of layouts) {
  const useIndex = indexed || layout === 'indexed' || layout === 'both'
  const path =
    (useIndex ? '.gen/indexed-' : '.gen/browser-') +
    (optimized(layout) ? 'direct' : 'avl') +
    '/bundle.'
  const js = readFileSync(path + 'js', 'utf8')
  const css = readFileSync(path + 'css', 'utf8')
  hashes[layout] = createHash('sha256').update(js).update(css).digest('hex')
  script.set(layout, { js, css })
}
const browser = await playwright[browserName].launch({ headless: true })
async function series(layout, trial) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  try {
    await page.route('https://buffer.invalid/**', (route) => respond(route, script.get(layout)))
    await page.goto('https://buffer.invalid/')
    assert.deepEqual(errors, [])
    await page.evaluate(() => globalThis.bench('plain-512'))
    await page.evaluate(() => globalThis.bench('find-512'))
    if (warm)
      await page.evaluate(async () => {
        for (let i = 0; i < 3; i++) await globalThis.bench('edited-4096')
      })
    const rows = await execute(page, layout, trial)
    assert.deepEqual(errors, [])
    return rows
  } finally {
    await page.close()
  }
}
async function execute(page, layout, trial) {
  const rows = []
  for (let i = 0; i < selection.length; i++) {
    const name = selection[(trial + i) % selection.length]
    const start = new Date().toISOString()
    const result = await page.evaluate((name) => globalThis.bench(name), name)
    assert.equal(result.direct, Number(optimized(layout) && !name.startsWith('edited')))
    rows.push({ layout, trial, start, load: loadavg(), ...result })
  }
  return rows
}
try {
  append({
    layouts,
    names: selection,
    rounds: +rounds,
    hashes,
    indexed,
    matrix,
    warm,
    browser: browserName,
    version: browser.version(),
    cpu: cpus()[0].model,
    os: release(),
  })
  for (let k = 0; k < Number(rounds); k++) {
    const rotations = matrix || warm ? [0, 1, 3, 2] : [0, 1]
    for (const step of rotations) {
      const rows = await series(layouts[(k + step) % layouts.length], k)
      rows.forEach(append)
    }
    console.log('completed pair', k)
  }
} finally {
  await browser.close()
}
