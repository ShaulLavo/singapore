import { mkdirSync, writeFileSync } from 'node:fs'
import { expected, check, ref } from './inputs.mjs'
mkdirSync('.input', { recursive: true })
for (const name of Object.keys(expected)) {
  const file = name + '.json.gz'
  const url =
    'https://raw.githubusercontent.com/josephg/editing-traces/' + ref + '/sequential_traces/' + file
  const response = await fetch(url)
  if (!response.ok) throw Error(response.status + ' ' + file)
  const bytes = Buffer.from(await response.arrayBuffer())
  check(name, bytes)
  writeFileSync('.input/' + file, bytes)
}
