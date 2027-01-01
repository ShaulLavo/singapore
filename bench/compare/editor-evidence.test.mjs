import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { test } from 'node:test'
import { order } from './protocol.mjs'
import { summary, verify } from './summarize.mjs'
import { verifyControl } from './verify-control.mjs'
import { verifyOpenProfiles, openProfileRows } from './summarize-open.mjs'
import { verifyOutputEquality } from './output-proof.mjs'

const reports = new URL('../../docs/performance/modular-editor-2026-12-26/', import.meta.url)
const full = new URL('../full-editor-2026-12-26/', reports)
async function saved(name, directory = reports) {
  return JSON.parse(gunzipSync(await readFile(new URL(name + '.json.gz', directory))).toString())
}

test('replays the full-editor runs and distinguishes visible tokens from complete coverage', async () => {
  const plain = await saved('plain', full)
  const syntax = await saved('typescript', full)
  assert.equal(verify(plain), '40 samples retained; 40 usable')
  assert.equal(verify(syntax), '80 samples retained; 80 usable')
  assert.equal(plain.config.variant, 'core')
  assert.equal(syntax.config.variant, 'typescript')
  assert.deepEqual(plain.fixtures, syntax.fixtures)
  assert.deepEqual(plain.builds, syntax.builds)
  assert.ok(syntax.samples.every((row) => row.open.highlightedFrameMs >= row.open.firstFrameMs))
  const complete = await saved('complete', full)
  assert.equal(verifyOpenProfiles(complete), '4 open profiles retained; 4 completed')
  verifyOutputEquality(complete.samples)
  for (const sample of complete.samples.filter((row) => row.mib === 10)) {
    assert.equal(sample.outputProof.tokenCount, 1_198_376)
    const parts = sample.openProfile.requests.filter((request) => request.type === 'sourcePart')
    assert.equal(parts.length, 5)
    assert.ok(parts.every((part) => part.responseOk && part.sourceCodeUnits === 2_097_152))
  }
})

test('the opening profiles retain the initial source sizes and the bounded posts', async () => {
  const previous = await saved('before-transfer', full)
  const current = await saved('open-profile', full)
  for (const profile of [previous, current])
    assert.equal(verifyOpenProfiles(profile), '9 open profiles retained; 9 completed')
  assert.deepEqual(previous.fixtures, current.fixtures)
  for (const row of openProfileRows(previous)) {
    assert.equal(row.sourceCodeUnits, row.mib * 1024 * 1024)
    assert.equal(row.sourceParts, 1)
  }
  for (const row of openProfileRows(current)) {
    assert.equal(row.prefixUnits, 65_536)
    assert.equal(row.prefixOf, row.mib * 1024 * 1024)
    assert.ok(row.prefixStartMs < row.parseStartMs)
  }
})

test('the saved modular runs use matched inputs, orders and editing configurations', async () => {
  const base = await saved('base')
  for (const [name, variant, corpus, attempts] of [
    ['base', 'base', 'repeated', 40],
    ['setup', 'setup', 'repeated', 40],
    ['varied', 'base', 'realistic', 40],
    ['mixed', 'base', 'mixed', 40],
    ['extended', 'base', 'repeated', 48],
  ]) {
    const result = await saved(name)
    assert.equal(verify(result), `${attempts} samples retained; ${attempts} usable`)
    assert.equal(result.config.variant, variant)
    assert.equal(result.config.corpus, corpus)
    assert.deepEqual(result.bundles, base.bundles)
    assert.deepEqual(result.builds, base.builds)
    assert.deepEqual(result.machine, base.machine)
    assert.equal(result.browser, base.browser)
    for (const [i, row] of result.samples.entries()) {
      assert.equal(row.editor, order(row.repetition, result.config.editors)[i % 2])
      assert.equal(row.open.facts.basicSetup, variant === 'setup')
      assert.equal(row.open.facts.language, 'plain')
      assert.equal(row.open.length, row.mib * 1024 * 1024)
      assert.ok(row.scroll.top >= result.config.frames * 200 - 1000)
    }
  }
  const control = await saved('control')
  assert.equal(verify(control), '4 samples retained; 4 usable')
  assert.deepEqual(control.builds, base.builds)
  assert.equal(verifyControl(base, control).length, 2)
})

test('the position replay agrees on every answer for the two browser fixtures', async () => {
  const data = JSON.parse(await readFile(new URL('positions.json', reports), 'utf8'))
  assert.deepEqual(data.runs.map((run) => run.corpus).toSorted(), ['mixed', 'repeated'])
  for (const run of data.runs) {
    const browser = await saved(run.corpus === 'mixed' ? 'mixed' : 'base')
    assert.equal(browser.fixtures.find((row) => row.mib === data.mib).sha256, run.inputSha256)
    assert.equal(run.samples.length, data.repetitions * 3)
    assert.equal(new Set(run.samples.map((s) => s.answers)).size, 1)
    for (const name of ['merged', 'candidate', 'codemirror']) {
      const samples = run.samples.filter((sample) => sample.engine === name)
      assert.equal(new Set(samples.map((sample) => sample.repetition)).size, data.repetitions)
      assert.ok(samples.every((sample) => sample.randomMs > 0 && sample.sequentialMs > 0))
    }
  }
})

test('saved bundle sizes include every emitted asset in the minimal builds', async () => {
  const result = await saved('base')
  const { bundles } = summary(result)
  for (const { id, files } of result.bundles) {
    const total = bundles.find((bundle) => bundle.id === id)
    assert.ok(files.length > 0)
    for (const key of ['bytes', 'gzip', 'brotli'])
      assert.equal(
        total[key],
        files.reduce((sum, entry) => sum + entry[key], 0),
      )
  }
})

const current = new URL('../full-editor-2027-01-01/', reports)

test('each TypeScript pair shows real foregrounds and a settled result on the opening row', async () => {
  const run = await saved('typescript', current)
  assert.equal(verify(run), '160 samples retained; 160 usable')
  assert.deepEqual(run.config.editors, ['singapore', 'preview', 'lexer', 'codemirror'])
  assert.deepEqual(
    run.fixtures.map(({ bytes }) => bytes),
    [10_000, 200_000, 2 ** 20, 10 * 2 ** 20, 100 * 2 ** 20],
  )
  for (const [index, row] of run.samples.entries()) {
    const { open, editor } = row
    assert.equal(editor, order(row.repetition, run.config.editors)[index % 4])
    assert.ok(open.firstFrameMs <= open.highlightedFrameMs)
    assert.ok(open.highlightedFrameMs <= open.finalFrameMs)
    assert.equal(open.finalColor.final, true)
    if (editor !== 'singapore') assert.equal(open.firstFrameMs, open.highlightedFrameMs)
    assert.equal(row.scroll.rendering.samplesMs.length, run.config.frames)
    assert.equal(row.scroll.top, run.config.frames * 200)
    for (const { token } of [open.firstColor, open.finalColor]) {
      assert.equal(token.text, 'export')
      assert.notEqual(token.color, token.base)
      assert.ok(token.x >= 0 && token.x < open.geometry.width)
      assert.ok(token.y >= 0 && token.y < 20)
    }
    if (editor === 'preview') {
      assert.equal(open.firstColor.status, 'loading')
      assert.equal(open.finalColor.status, 'painted')
    }
    if (editor === 'lexer') assert.equal(row.heapAfter.workers.length, 0)
  }
})

test('TypeScript bundles separate startup assets and exclude parser code from the lexer', async () => {
  const run = await saved('typescript', current)
  for (const name of ['aa', 'aa-ac']) {
    const control = await saved(name, current)
    assert.equal(verify(control), '16 samples retained; 16 usable')
    assert.deepEqual(control.builds, run.builds)
    assert.deepEqual(control.bundles, run.bundles)
  }
  const lexer = run.bundles.find(({ id }) => id === 'lexer-typescript')
  assert.ok(!lexer.files.some(({ file }) => /worker|wasm/i.test(file)))
  for (const { files, initial, totals } of run.bundles) {
    assert.ok(files.some(({ file, initial }) => initial && file === 'entry.js'))
    for (const metric of ['bytes', 'gzip', 'brotli']) {
      const sum = (total, file) => total + file[metric]
      assert.equal(initial[metric], files.filter((file) => file.initial).reduce(sum, 0))
      assert.equal(totals[metric], files.reduce(sum, 0))
    }
  }
})

test('profiles distinguish a worker handoff from standalone lexer colors', async () => {
  const opens = await saved('open-profile', current)
  assert.equal(verifyOpenProfiles(opens), '36 open profiles retained; 36 completed')
  for (const { editor, openProfile } of opens.samples) {
    const parser = editor === 'singapore' || editor === 'preview'
    assert.equal(
      openProfile.assets.some((asset) => asset.endsWith('.wasm')),
      parser,
    )
    assert.equal(
      openProfile.requests.some((request) => request.type === 'queryRange'),
      parser,
    )
  }
  const edits = await saved('edit-profile', current)
  for (const row of edits.samples.filter((sample) => sample.editor === 'preview')) {
    assert.ok(row.typing.end.raw[0].diagnostics.some((event) => event.name === 'session.applyText'))
  }
})
