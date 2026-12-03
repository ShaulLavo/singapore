import { describe, expect, it } from 'vitest'

import { everforestTokenRules, gruvboxTokenRules, type CodeTokenColors } from '../src/index'

const colors: CodeTokenColors = {
  comment: '#000001',
  keyword: '#000002',
  storage: '#000003',
  string: '#000004',
  constant: '#000005',
  function: '#000006',
  type: '#000007',
  property: '#000008',
  variable: '#000009',
  punctuation: '#00000a',
}

describe('code token rules', () => {
  it.each([
    ['gruvbox', gruvboxTokenRules, ['keyword', 'storage'], ['storage.type', 'storage.modifier']],
    [
      'everforest',
      everforestTokenRules,
      ['keyword', 'keyword.control', 'storage.type.function'],
      ['storage', 'keyword.operator'],
    ],
  ] as const)('paints %s rules in theme order', (_name, rules, keyword, storage) => {
    const built = rules(colors)
    expect(built.map((rule) => rule.settings?.foreground)).toEqual(Object.values(colors))
    expect(built[0]?.scope).toEqual(['comment', 'punctuation.definition.comment'])
    expect(built[1]?.scope).toEqual(keyword)
    expect(built[2]?.scope).toEqual(storage)
    expect(built[9]?.scope).toEqual(['punctuation'])
  })
})
