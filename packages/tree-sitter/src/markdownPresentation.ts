import type { PresentationInput, PresentationRoot } from 'tree-sitter-md'
import type { TreeSitterBackend } from './treeSitter/workerClient'

export type MarkdownPresentation = {
  readonly root: PresentationRoot
  readonly frontmatter: string | null
  readonly extractionMs: number
}

export type PresentationRequest = {
  readonly type: 'markdownPresentation'
  readonly runtimeSessionId: string
  readonly snapshotVersion: number
  readonly languageId: 'markdown'
  readonly input: PresentationInput
}

type Reader = (input: PresentationInput) => Promise<MarkdownPresentation | undefined>
const readers = new WeakMap<Uint32Array, Reader>()

export function bindMarkdownPresentation(
  data: Uint32Array,
  backend: TreeSitterBackend,
  runtimeSessionId: string,
  snapshotVersion: number,
): void {
  const generation = backend.generation
  readers.set(data, async (input) => {
    if (generation !== backend.generation) return undefined
    return backend.markdownPresentation?.({
      type: 'markdownPresentation',
      languageId: 'markdown',
      runtimeSessionId,
      snapshotVersion,
      input,
    })
  })
}

/** Read the complete tree for this exact publication of Markdown records. */
export async function readMarkdownPresentation(
  records: Uint32Array,
  input: PresentationInput,
): Promise<MarkdownPresentation | undefined> {
  return readers.get(records)?.(input)
}
