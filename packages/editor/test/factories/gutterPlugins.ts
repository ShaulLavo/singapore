import {
  createFoldGutterContribution,
  createLineGutterContribution,
} from '../../../gutters/src/index.ts'
import type { EditorPlugin } from '../../src/plugins'

/*
 * The gutter package types itself against the published `@singapore-editor/core` facade, so the
 * plugin objects its own `create*Plugin` helpers build carry dist's `EditorPlugin`, a nominally
 * different type from the src one these editors take. The contributions are plain structural types
 * that do cross that line, so they are registered here through the same one-line wrapper the
 * package uses.
 */

export function lineGutterPlugin(): EditorPlugin {
  const contribution = createLineGutterContribution()
  return {
    name: 'line-gutter',
    activate: (context) => context.registerGutterContribution(contribution),
  }
}

export function foldGutterPlugin(): EditorPlugin {
  const contribution = createFoldGutterContribution()
  return {
    name: 'fold-gutter',
    activate: (context) => context.registerGutterContribution(contribution),
  }
}
