import { cpSync, readFileSync, writeFileSync } from 'node:fs'
const read = (path) => readFileSync(path, 'utf8')
cpSync('.gen/page-cold-bulk', '.gen/page-shared', { recursive: true })
for (const file of ['buffers', 'lineIndex', 'reverseIndex', 'textPages']) {
  writeFileSync('.gen/page-shared/' + file + '.js', "export * from '../avl/" + file + ".js'\n")
}
const worker = read('worker.mjs')
  .replace('./.gen/engine.mjs', './adaptive.mjs')
  .replace('./workloads.mjs', './aging.mjs')
  .replace(
    'if (input.retain) history.push(version)',
    'if (input.retain || (input.sparse && i%25===0)) history.push(version)',
  )
  .replace(
    'if (input.retain) {',
    `if (input.sparse) verifySparse(input,history)
  if (input.retain) {`,
  )
writeFileSync(
  'follow-worker.mjs',
  worker +
    `
function verifySparse(input,history) {
  assert.equal(history.length,input.checkpoints.length)
  for (let i=0;i<history.length;i++) {
    const s=history[i]
    assert(api.reads.readPieceTableTextRange(s,0,s.length)===input.checkpoints[i])
  }
}
`,
)
writeFileSync('follow-run.mjs', read('run.mjs').replace("'worker.mjs'", "'follow-worker.mjs'"))
for (const f of ['adaptive', 'aging']) cpSync('followup/' + f + '.mjs', f + '.mjs')
