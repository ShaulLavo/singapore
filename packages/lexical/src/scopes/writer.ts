import { Frame, LanguageId } from '../context'
import * as Kind from '../kinds'
import type { ScanState } from '../language'
import type { StringForm, TokenSink } from '../runs'
import { skipSpace } from '../code'
import type { Palette, Role } from './palette'
import { docComment } from './embedded'

const common: Record<number, Role> = {
  [Kind.keyword]: 'keyword',
  [Kind.declaration]: 'storage',
  [Kind.variable]: 'variable',
  [Kind.callable]: 'fn',
  [Kind.number]: 'number',
  [Kind.parameter]: 'parameter',
  [Kind.builtin]: 'builtin',
  [Kind.namespace]: 'namespace',
  [Kind.property]: 'property',
  [Kind.attribute]: 'attribute',
  [Kind.constant]: 'constant',
  [Kind.type]: 'type',
  [Kind.typeParameter]: 'type',
  [Kind.definition]: 'type',
  [Kind.punctuation]: 'punctuation',
}

export type Classify = (token: ScopeWriter) => Role
export type SymbolRole = (token: ScopeWriter, scope: string, previous: string) => Role

// Index once per block. Repeated forward searches are expensive on unfinished
// text, especially a paste with a long sequence of open parentheses.
function parenEnds(text: string) {
  const pairs = new Uint32Array(text.length)
  const stack: number[] = []
  for (let pos = 0; pos < text.length; pos++) {
    if (text.charCodeAt(pos) === 40) stack.push(pos)
    if (text.charCodeAt(pos) === 41 && stack.length) pairs[stack.pop()!] = pos + 1
  }
  return pairs
}

// One cursor per scan. The scanner supplies original token boundaries, before
// packing would coalesce neighbors or drop tokens with no built-in capture.
export class ScopeWriter implements TokenSink {
  readonly scopes = true
  start = 0
  end = 0
  kind = 0
  form?: StringForm
  private pathEnd = 0
  private pathRole: Role = 'plain'
  private parens?: Uint32Array
  private callIndex: number
  private templateIndex: number
  private nextIndex = 0
  private value?: string

  constructor(
    readonly id: string,
    readonly text: string,
    readonly state: ScanState,
    private readonly out: TokenSink,
    private readonly palette: Palette,
    private readonly classify: Classify,
    private readonly literal: Classify,
    private readonly punctuation: SymbolRole,
  ) {
    this.callIndex = state.stack.indexOf(id === 'python' ? Frame.arguments : Frame.chain)
    this.templateIndex = state.stack.indexOf('$')
  }

  get word() {
    return (this.value ??= this.text.slice(this.start, this.end))
  }
  get ch() {
    return this.text[this.start]!
  }
  get next() {
    if (this.nextIndex < this.end) this.nextIndex = skipSpace(this.text, this.end)
    return this.text[this.nextIndex]
  }
  get previous() {
    return this.state.previous
  }
  get scope() {
    return this.state.stack[this.state.stack.length - 1] ?? ''
  }
  get fallback() {
    return common[this.kind] ?? 'plain'
  }

  // The scanner pops its own stack. Remember the outermost enclosing frame
  // and check its slot directly, including after an edit or a block boundary.
  get inCall() {
    if (this.callIndex < 0) return false
    const marker = this.state.stack[this.callIndex]
    return marker === Frame.chain || marker === Frame.arguments
  }

  get closeParen() {
    this.parens ??= parenEnds(this.text)
    return this.parens[this.start]
  }

  get path() {
    return this.start < this.pathEnd ? this.pathRole : undefined
  }

  startPath(end: number, role: Role) {
    this.pathEnd = end
    this.pathRole = role
    return role
  }

  get inTemplate() {
    return this.templateIndex >= 0 && this.state.stack[this.templateIndex] === '$'
  }

  enterCall() {
    if (!this.inCall) this.callIndex = this.state.stack.length - 1
  }

  enterTemplate() {
    if (!this.inTemplate) this.templateIndex = this.state.stack.length
  }

  paint(start: number, end: number, role: Role) {
    this.out.add(start, end, this.palette[role])
  }

  add(start: number, end: number, kind: number, form?: StringForm) {
    if (start >= end) return
    this.start = start
    this.end = end
    this.kind = kind
    this.form = form
    this.value = undefined
    if (kind === Kind.comment) return this.comment()
    const role = kind === Kind.string ? this.literal(this) : this.classify(this)
    this.paint(start, end, role)
  }

  symbol(start: number, end: number, scope: string, previous: string) {
    this.start = start
    this.end = end
    this.paint(start, end, this.punctuation(this, scope, previous))
  }

  private comment() {
    const { start, end, text } = this
    if (this.id === LanguageId.csharp || this.id === LanguageId.jsonc)
      return this.paint(start, end, 'rawComment')
    const resumed = this.state.blockComment
    const block = resumed !== undefined || text.startsWith('/*', start)
    const doc = resumed
      ? resumed === 'doc'
      : text.startsWith('/**', start) || text.startsWith('///', start)
    this.state.blockComment = undefined
    if (block && this.state.continued) this.state.blockComment = doc ? 'doc' : 'block'
    if (
      block &&
      doc &&
      (this.id === LanguageId.tsx ||
        this.id === LanguageId.typescript ||
        this.id === LanguageId.javascript)
    )
      return docComment(this)
    const role = block ? 'blockComment' : 'comment'
    if (resumed) return this.paint(start, end, doc ? 'doc' : role)
    const mark = text[start] === '#' ? 1 : 2
    this.paint(start, Math.min(end, start + mark), 'commentMark')
    if (this.id === 'rust' && !block && (doc || text.startsWith('//!', start))) {
      this.paint(start + 2, start + 3, 'operator')
      this.paint(start + 3, end, 'doc')
      return
    }
    this.paint(start + mark, end, doc ? 'doc' : role)
  }
}
