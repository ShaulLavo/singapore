import type { DocumentSessionChange, TextEdit } from '@singapore-editor/core'
import type {
  EditorLogInput,
  EditorLogEvent,
  EditorLogLevel,
  EditorLogger,
  EditorPlugin,
} from '../plugins'
import { DocumentSessionChangeKind } from '@singapore-editor/core'

export type EditorLoggingPluginOptions = {
  readonly name?: string
}

export type EditorConsoleLoggingPluginOptions = EditorLoggingPluginOptions & {
  readonly console?: Pick<Console, 'debug' | 'error' | 'log' | 'warn'>
  readonly minLevel?: EditorLogLevel
}

export function createEditorLoggingPlugin(
  logger: EditorLogger,
  options: EditorLoggingPluginOptions = {},
): EditorPlugin {
  return {
    name: options.name ?? 'editor.logging',
    activate(context) {
      return context.registerLogger(logger)
    },
  }
}

export function createEditorConsoleLoggingPlugin(
  options: EditorConsoleLoggingPluginOptions = {},
): EditorPlugin {
  return createEditorLoggingPlugin(createEditorConsoleLogger(options), {
    name: options.name ?? 'editor.console-logging',
  })
}

export function createEditorConsoleLogger(
  options: EditorConsoleLoggingPluginOptions = {},
): EditorLogger {
  const target = options.console ?? console
  const minLevel = options.minLevel ?? 'info'

  return (event) => {
    if (!levelEnabled(event.level, minLevel)) return

    writeConsoleEvent(target, event)
  }
}

function writeConsoleEvent(
  target: Pick<Console, 'debug' | 'error' | 'log' | 'warn'>,
  event: EditorLogEvent,
): void {
  const method = consoleMethod(event.level)
  target[method]('[editor]', event.action, event)
}

function consoleMethod(level: EditorLogLevel): 'debug' | 'error' | 'log' | 'warn' {
  if (level === 'debug') return 'debug'
  if (level === 'error') return 'error'
  if (level === 'warn') return 'warn'
  return 'log'
}

function levelEnabled(level: EditorLogLevel, minLevel: EditorLogLevel): boolean {
  return levelPriority(level) >= levelPriority(minLevel)
}

function levelPriority(level: EditorLogLevel): number {
  if (level === 'debug') return 10
  if (level === 'info') return 20
  if (level === 'warn') return 30
  return 40
}

export type {
  EditorLogEditorContext,
  EditorLogError,
  EditorLogEvent,
  EditorLogInput,
  EditorLogger,
  EditorLogLevel,
} from '../plugins'

export function editorSessionChangeLog(
  change: DocumentSessionChange,
  timingName: string,
): EditorLogInput {
  return {
    action: 'editor.session.changed',
    level: sessionChangeLogLevel(change),
    change: {
      canRedo: change.canRedo,
      canUndo: change.canUndo,
      editCount: change.edits.length,
      edits: summarizeTextEdits(change.edits),
      isDirty: change.isDirty,
      kind: change.kind,
      selectionCount: change.selections.selections.length,
      textLength: change.snapshot.length,
      timingName,
      timings: change.timings,
      transaction: change.transaction
        ? {
            intent: change.transaction.metadata.intent,
            source: change.transaction.metadata.source,
          }
        : null,
    },
  }
}

function sessionChangeLogLevel(change: DocumentSessionChange): 'debug' | 'info' {
  if (
    change.kind === DocumentSessionChangeKind.selection ||
    change.kind === DocumentSessionChangeKind.synchronize ||
    change.kind === DocumentSessionChangeKind.none
  ) {
    return 'debug'
  }
  return 'info'
}

function summarizeTextEdits(edits: readonly TextEdit[]): readonly Record<string, number>[] {
  return edits.map((edit) => ({
    from: edit.from,
    insertedLength: edit.text.length,
    removedLength: edit.to - edit.from,
    to: edit.to,
  }))
}
