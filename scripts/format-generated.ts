import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

// Both generators format in memory, before writing any output. Use the version and
// style shipped by standards even on a fresh checkout without generated configs.
const standards = createRequire(import.meta.resolve('@shaulavo/standards/package.json'))
const { $schema: _schema, ...style } = standards('./config/oxfmt/base.json')
const { format } = (await import(standards.resolve('oxfmt'))) as {
  format(
    path: string,
    text: string,
    options: object,
  ): Promise<{ code: string; errors: readonly unknown[] }>
}

export async function formatGenerated(path: string, text: string): Promise<string> {
  const result = await format(path, text, style)
  assert.deepEqual(result.errors, [], `oxfmt could not format ${path}`)
  return result.code
}
