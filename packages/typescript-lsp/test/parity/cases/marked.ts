import { UPSERT_WORKSPACE_FILES } from '../../../src/worker/customMethods'
import type { ParityCase } from '../contract'
import { close, diagnostic, open, publish, uri } from './checks'
import { navigation, target } from './navigation'

const modulePath = '/marked/main.ts'
const callerPath = '/marked/calls.ts'
const source = 'export function old() { return 1 }\n'
// The mark is one UTF-16 unit of the text, so names on the first line sit one column later.
const caller = '\uFEFFimport { old } from "./main"\nold()\n'
const updated = '\uFEFFimport { old } from "./main"\nexport const result = old()\n'
const declaration = target(modulePath, source, 'old')

function uses(id: string, text: string, version: number | null) {
  return navigation(
    `${id} caller that starts with U+FEFF`,
    declaration,
    declaration,
    [target(callerPath, text, 'old'), target(callerPath, text, 'old()', 'old'), declaration],
    { versions: { [uri(callerPath)]: version, [uri(modulePath)]: null } },
  )
}

export const MARKED_CASES: readonly ParityCase[] = [
  diagnostic('caller that starts with U+FEFF resolves its import', callerPath, [], (s) =>
    publish(
      s,
      { '/marked/tsconfig.json': '{}', [modulePath]: source, [callerPath]: caller },
      UPSERT_WORKSPACE_FILES,
    ),
  ),
].concat(
  uses('unopened', caller, null),
  diagnostic('unopened marked caller updated', callerPath, [], (s) =>
    publish(s, { [callerPath]: updated }, UPSERT_WORKSPACE_FILES),
  ),
  uses('unopened and updated', updated, null),
  diagnostic('marked caller opened', callerPath, [], (s) => open(s, callerPath, updated)),
  uses('opened', updated, 1),
  diagnostic('marked caller closed', callerPath, [], (s) => close(s, callerPath)),
)
