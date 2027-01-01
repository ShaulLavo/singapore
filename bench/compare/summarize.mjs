import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { comparisonEditors, summarize, verifyGeometry } from './protocol.mjs'

export function summary(result) {
  if (result.config.profileOpen)
    throw new RangeError('Use summarize-open.mjs for diagnostic profiles')
  const rows = []
  const editors = comparisonEditors(result.config)
  const variant = result.config.variant ?? 'typescript'
  for (const mib of result.config.selected) {
    for (const editor of editors) {
      const samples = result.samples.filter((row) => row.editor === editor && row.mib === mib)
      const successful = samples.filter((row) => row.status === 'ok')
      const typing = (where, metric = 'inputToFrameMs') =>
        summarize(successful.flatMap((row) => row.typing[where].raw.map((key) => key[metric])))
      const work = successful.flatMap((row) => row.scroll.rendering.samplesMs)
      rows.push({
        editor,
        mib,
        successful: successful.length,
        attempted: samples.length,
        mountedMs: summarize(successful.map((row) => row.open.mountedMs).filter(Number.isFinite)),
        openMs:
          variant === 'typescript'
            ? summarize(successful.map((row) => row.open.highlightedFrameMs))
            : null,
        firstFrameMs: summarize(successful.map((row) => row.open.firstFrameMs)),
        finalFrameMs: summarize(
          successful.map((row) => row.open.finalFrameMs).filter(Number.isFinite),
        ),
        endMs: typing('end'),
        middleMs: typing('middle'),
        endMutationMs: typing('end', 'mutationMs'),
        middleMutationMs: typing('middle', 'mutationMs'),
        scrollRenderingMs: summarize(work),
        meanScrollMs: work.length
          ? work.reduce((sum, value) => sum + value, 0) / work.length
          : null,
        scrollIntervalMs: summarize(successful.flatMap((row) => row.scroll.rawIntervalsMs)),
        heapMiB: summarize(successful.map((row) => row.heapAfterBytes / 2 ** 20)),
        backingMiB: summarize(successful.map((row) => row.heapAfter.backingStorageSize / 2 ** 20)),
        failures: samples
          .filter((row) => row.status !== 'ok')
          .map((row) => ({ repetition: row.repetition, status: row.status, errors: row.errors })),
      })
    }
  }
  return {
    variant,
    rows,
    bundles: result.bundles.map(({ id, initial, totals }) => ({ id, initial, ...totals })),
  }
}

export function verify(result) {
  if (result.config.profileOpen)
    throw new RangeError('Use summarize-open.mjs for diagnostic profiles')
  const editors = comparisonEditors(result.config)
  const expected = result.config.selected.length * result.config.repetitions * editors.length
  if (result.samples.length !== expected)
    throw new RangeError(`Expected ${expected} samples, got ${result.samples.length}`)
  const identities = new Set(
    result.samples.map((row) => `${row.editor}/${row.mib}/${row.repetition}`),
  )
  if (identities.size !== expected) throw new RangeError('Duplicate sample identities')
  for (const mib of result.config.selected) {
    for (const editor of editors) {
      for (let repetition = 0; repetition < result.config.repetitions; repetition++) {
        if (!identities.has(`${editor}/${mib}/${repetition}`))
          throw new RangeError('Missing sample identity')
      }
    }
  }
  for (const mib of [1].filter((mib) => result.config.selected.includes(mib))) {
    for (const editor of editors) {
      const samples = result.samples.filter((row) => row.editor === editor && row.mib === mib)
      if (
        samples.length !== result.config.repetitions ||
        samples.some((row) => row.status !== 'ok')
      )
        throw new RangeError(`Incomplete usable ${editor} ${mib} MiB comparison`)
    }
  }
  for (const sample of result.samples) {
    if (!['ok', 'failed', 'timeout', 'page-error'].includes(sample.status))
      throw new RangeError('Unknown sample outcome')
    if (sample.status !== 'ok' && !sample.errors?.length)
      throw new RangeError('Failed sample has no retained error')
    if (sample.open) verifyGeometry(sample.open)
  }
  for (const sample of result.samples.filter((row) => row.status === 'ok')) {
    verifyGeometry(sample.open)
    if (
      result.config.variant &&
      result.config.variant !== 'typescript' &&
      sample.open.highlightedFrameMs !== null
    )
      throw new RangeError('Core comparison contains a highlighted open')
    for (const where of ['end', 'middle']) {
      if (sample.typing[where].raw.length !== result.config.keys)
        throw new RangeError('Missing keystroke samples')
      if (
        sample.typing[where].raw.some(
          (key) =>
            !key.trusted ||
            !key.rendered ||
            !Number.isFinite(key.mutationMs) ||
            !Number.isFinite(key.inputToFrameMs),
        )
      )
        throw new RangeError('Invalid input evidence')
    }
    if (sample.scroll.rendering.ms.n < result.config.frames - 5)
      throw new RangeError('Missing scroll frames')
  }
  return `${result.samples.length} samples retained; ${result.samples.filter((row) => row.status === 'ok').length} usable`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new RangeError('Pass an experiment.json or .json.gz path')
  const input = await readFile(resolve(process.argv[2]))
  const result = JSON.parse(
    process.argv[2].endsWith('.gz') ? gunzipSync(input).toString() : input.toString(),
  )
  console.error(verify(result))
  console.log(JSON.stringify(summary(result), null, 2))
}
