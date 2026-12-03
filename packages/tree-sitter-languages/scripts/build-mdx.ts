import assert from 'node:assert/strict'
import { buildPinnedGrammar } from './pinned-grammar-build.ts'

function adaptQuery(query: string): string {
  // Omit both locals-dependent specializations; identifiers keep their ordinary categories.
  const builtins = query.slice(
    query.indexOf('((identifier) @variable.builtin'),
    query.indexOf('; Literals'),
  )
  assert(builtins.includes('#is-not? local'), 'Upstream MDX builtins changed')
  return (
    '; Generated from the pinned MDX query. Builtin-name specialization is not admitted.\n' +
    query
      .replace(builtins, '')
      .replace('(fenced_code_block)\n] @text.literal', '(info_string)\n] @text.literal') +
    `
(comment) @comment
(jsx_opening_element name: (identifier) @tag (#match? @tag "^[a-z]"))
(jsx_closing_element name: (identifier) @tag (#match? @tag "^[a-z]"))
(jsx_self_closing_element name: (identifier) @tag (#match? @tag "^[a-z]"))
(jsx_attribute (property_identifier) @attribute)
(jsx_opening_element ["<" ">"] @punctuation.bracket)
(jsx_closing_element ["</" ">"] @punctuation.bracket)
(jsx_self_closing_element ["<" "/>"] @punctuation.bracket)
`
  )
}

await buildPinnedGrammar({
  id: 'mdx',
  label: 'MDX',
  patchFile: 'mdx-inline.patch',
  lockScanner: true,
  runCorpusTests: true,
  adaptQuery,
})
