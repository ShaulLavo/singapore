import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

// Both paths operate on exactly the same production-built initial root.
// Only the measured call can use the direct builder. Remove the 128-range
// guard here so that this experiment can measure either side of it.
const root = '.gen/avl-ranked/'
const batch = readFileSync(root + 'batch.js', 'utf8')
const edits = readFileSync(root + 'edits.js', 'utf8')
assert(batch.includes('edits.length < 128'))
assert(edits.includes('if (eligible(snapshot, applied))'))
const body = batch.replace('edits.length < 128', 'edits.length < 2')
writeFileSync(root + 'experiment.js', body)
const alternate = edits.replace('./batch.js', './experiment.js')
writeFileSync(root + 'direct.js', alternate)
copyFileSync('.gen/avl/edits.js', root + 'control.js')
