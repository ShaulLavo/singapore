import { lspPositionToOffset } from '@singapore-editor/lsp'
import { UPSERT_WORKSPACE_FILES } from '../../../src/worker/customMethods'
import type { ParityCase } from '../contract'
import { diagnosticsFromReport } from '../validators'
import {
  answer,
  close,
  Code,
  diagnostic,
  documentAt,
  Method,
  open,
  publish,
  remove,
} from './checks'

const valid = 'export const size = 1'
const invalid = 'export const size = "bad"'
const caller = 'import { size } from "./my shape"; /* 🪐 */ export const value: number = size'

function dependencyCases(
  kind: string,
  importer: string,
  dependency: string,
): readonly ParityCase[] {
  const key = (scenario: string) => `${kind} path · ${scenario}`
  return [
    diagnostic(key('initial import'), importer, [], async (s) => {
      await publish(s, { [importer]: caller, [dependency]: valid })
      await open(s, importer, caller)
    }),
    diagnostic(key('unopened dependency updated'), importer, [Code.mismatch], (s) =>
      publish(s, { [dependency]: invalid }, UPSERT_WORKSPACE_FILES),
    ),
    answer(key('UTF-16 error span after astral text'), Method.diagnostic, ['value'], async (s) => {
      const response = await s.client.request(Method.diagnostic, documentAt(importer))
      return diagnosticsFromReport(response)
        .filter((item) => item.code === Code.mismatch)
        .map(({ range }) =>
          caller.slice(
            lspPositionToOffset(caller, range.start),
            lspPositionToOffset(caller, range.end),
          ),
        )
    }),
    diagnostic(key('dependency removed'), importer, [Code.missingModule], (s) =>
      remove(s, dependency),
    ),
    diagnostic(key('dependency recreated'), importer, [], (s) =>
      publish(s, { [dependency]: valid }, UPSERT_WORKSPACE_FILES),
    ),
    diagnostic(key('open draft overrides disk'), importer, [Code.mismatch], (s) =>
      open(s, dependency, invalid),
    ),
    diagnostic(key('replacement omits dirty file'), importer, [Code.mismatch], (s) =>
      publish(s, { [importer]: caller }),
    ),
    diagnostic(key('close reveals omission'), importer, [Code.missingModule], (s) =>
      close(s, dependency),
    ),
    diagnostic(key('new backing text on close'), importer, [Code.mismatch], async (s) => {
      await open(s, dependency, valid)
      await publish(s, { [dependency]: invalid }, UPSERT_WORKSPACE_FILES)
      await close(s, dependency)
    }),
    diagnostic(key('closed importer still sees backing text'), importer, [Code.mismatch], (s) =>
      close(s, importer),
    ),
  ]
}

export const PATH_CASES = dependencyCases('relative', 'src/main.ts', 'src/my shape.ts').concat(
  dependencyCases('absolute', '/repo/src/main.ts', '/repo/src/my shape.ts'),
  dependencyCases('URI', 'file:///repo/src/main.ts', 'file:///repo/src/my%20shape.ts'),
)
