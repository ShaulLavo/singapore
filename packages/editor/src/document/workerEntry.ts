// The `internal/document-worker` entry: the worker-side reader, plus the operation helpers providers
// are built with. Those come from `syntaxOperations` so that a provider brings the syntax controller
// along; they are exported here rather than from the reader, which the analysis code imports.
export * from './analysis/workerReader'
export {
  defineHighlighterOperation,
  defineStructuralOperation,
} from '../editor/language/syntaxOperations'
export type { HighlighterOperationContext } from './analysis/operationDefinitions'
export type { EditorHighlighterRuntime } from '../syntax/highlighter'
