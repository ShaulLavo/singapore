import type { EditorSyntaxLanguageId, EditorSyntaxSession } from '@singapore-editor/core'
import { EditorSyntaxStatus } from './syntaxControllerTypes'

export type EditorSyntaxDebugPayload = Record<string, unknown>

export type EditorFallbackFoldReason =
  | 'no-language'
  | 'no-session'
  | 'unsupported'
  | 'structural-error'

export function fallbackFoldReason(options: {
  readonly languageId: EditorSyntaxLanguageId | null
  readonly session: Pick<EditorSyntaxSession, 'foldingSupport'> | null
  readonly status: EditorSyntaxStatus
}): EditorFallbackFoldReason | null {
  if (!options.session) return options.languageId ? 'no-session' : 'no-language'
  if (options.status === EditorSyntaxStatus.error) return 'structural-error'
  if (options.session.foldingSupport === 'unsupported') return 'unsupported'
  return null
}

export const warnEditorSyntax = (message: string, payload: EditorSyntaxDebugPayload): void => {
  console.warn(`[editor-syntax] ${message}\n${JSON.stringify(payload, null, 2)}`)
}

export const syntaxDebugError = (error: unknown): EditorSyntaxDebugPayload => {
  if (error instanceof Error) {
    return {
      message: error.message,
      name: error.name,
      stack: error.stack,
    }
  }

  return { value: String(error) }
}

export const syntaxLogError = (
  error: unknown,
): { readonly message: string; readonly name?: string; readonly stack?: string } => {
  if (error instanceof Error) {
    return {
      message: error.message,
      name: error.name,
      stack: error.stack,
    }
  }

  return { message: String(error) }
}

export const syntaxErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message
  return String(error)
}
