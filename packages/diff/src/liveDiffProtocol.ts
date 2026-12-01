import { structuredPatch } from 'diff/lib/patch/create.js'
import type { TextEdit, TextReadSnapshot } from '@singapore-editor/core'
import { joinRenderLines, splitTextLines } from './lines'
import { convertPatchHunks, type ParsedPatchHunk } from './model'
import type { DiffFileChangeType, DiffHunk } from './types'

export function readLiveDiffFullText(snapshot: TextReadSnapshot): string {
  return snapshot.readRange(0, snapshot.length)
}

export type LiveDiffWorkerRequest =
  | {
      readonly kind: 'init'
      readonly requestId: number
      readonly baselineGeneration: number
      readonly originalText: string
      readonly modifiedText: string
      readonly path: string
    }
  | {
      readonly kind: 'edit'
      readonly requestId: number
      readonly baselineGeneration: number
      readonly edits: readonly TextEdit[]
    }
  | {
      readonly kind: 'resync'
      readonly requestId: number
      readonly baselineGeneration: number
      readonly modifiedText: string
    }

export type LiveDiffHunksResult = {
  readonly originalLineCount: number
  readonly originalEndsWithNewline: boolean
  readonly modifiedLineCount: number
  readonly modifiedEndsWithNewline: boolean
  readonly hunks: readonly DiffHunk[]
  readonly changeType: DiffFileChangeType
}

export type LiveDiffWorkerReply = LiveDiffHunksResult & {
  readonly requestId: number
  readonly baselineGeneration: number
}

export type NormalizedOriginal = {
  readonly text: string
  readonly lineCount: number
  readonly endsWithNewline: boolean
}

export function normalizeOriginalSource(original: string): NormalizedOriginal {
  const text = splitTextLines(original).join('\n')
  const lines = text.length === 0 ? [] : text.split('\n')
  return {
    text,
    lineCount: lines.length,
    endsWithNewline: lines.length > 0 && lines.at(-1) === '',
  }
}

export function applyLiveTextEdits(text: string, edits: readonly TextEdit[]): string {
  if (edits.length === 0) return text
  const parts: string[] = []
  let cursor = 0
  for (const edit of edits) {
    const from = Math.max(cursor, Math.min(edit.from, edit.to))
    const to = Math.max(from, Math.max(edit.from, edit.to))
    if (from > cursor) parts.push(text.slice(cursor, from))
    if (edit.text.length > 0) parts.push(edit.text)
    cursor = to
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts.join('')
}

export function computeLiveDiffHunks(
  original: NormalizedOriginal,
  modifiedText: string,
  path: string,
): LiveDiffHunksResult {
  const oldInput = joinRenderLines([{ text: original.text }])
  const newInput = joinRenderLines([{ text: modifiedText }])
  const patch = structuredPatch(path, path, oldInput, newInput, undefined, undefined, {
    context: 0,
  }) as { readonly hunks?: readonly ParsedPatchHunk[] }

  const modifiedLineCount = countTextLines(modifiedText)
  const modifiedEndsWithNewline =
    modifiedText.length > 0 && modifiedText.charCodeAt(modifiedText.length - 1) === 0x0a

  return {
    originalLineCount: original.lineCount,
    originalEndsWithNewline: original.endsWithNewline,
    modifiedLineCount,
    modifiedEndsWithNewline,
    hunks: convertPatchHunks(patch.hunks ?? []),
    changeType: 'change',
  }
}

function countTextLines(text: string): number {
  if (text.length === 0) return 0
  let count = 1
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    count += 1
  }
  return count
}
