import {
  createEditorBufferSession,
  createEditorTextBuffer,
  importVscodeTheme,
  type PortableAbortSignal,
  type VscodeTheme,
} from '@singapore-editor/core'
import {
  commitPreparedDocumentTransaction,
  prepareDocumentTransaction,
  reverseDocumentTransaction,
  createPortableAbortController,
  waitForDocumentWork,
  isAbortError,
} from '@singapore-editor/core/internals'
import {
  createPieceTableSnapshot,
  insertIntoPieceTable,
  materializePieceTableFullText,
} from '@singapore-editor/textbuffer'
import { validatePieceTreeInvariants } from '@singapore-editor/textbuffer/debug'
import { setTextBufferDiagnosticSink } from '@singapore-editor/textbuffer/diagnostics'
import { documentTextRoundTripStatus } from '@singapore-editor/textbuffer/internal/lineEndings'
import { Host, Participant, TextbufferEngine } from '@singapore-editor/collab'
import './collaboration.ts'
import './diff.ts'
import './lsp.ts'

type AssertNever<T extends never> = T
export type UnexpectedAmbientGlobals = AssertNever<
  Extract<
    keyof typeof globalThis,
    | 'document'
    | 'HTMLElement'
    | 'WorkerGlobalScope'
    | 'RTCPeerConnection'
    | 'AbortSignal'
    | 'Bun'
    | 'process'
  >
>

if (Reflect.has(globalThis, 'document')) throw new Error('Run this probe without a DOM')

const vscodeTheme: VscodeTheme = {
  type: 'dark',
  fg: '#dedede',
  colors: {
    'editor.foreground': '#cccccc',
    'editor.background': '#101010',
    'editorGutter.background': '#181818',
    'editorLineNumber.foreground': '#606060',
    'editorCursor.foreground': '#ffffff',
  },
  tokenColors: [
    { scope: 'keyword', settings: { foreground: '#ff0000' } },
    { scope: [' keyword.declaration, storage.type '], settings: { foreground: '#0000ff' } },
    { scope: 'keyword.declaration', settings: { foreground: '#00ff00' } },
  ],
  settings: [{ scope: 'keyword', settings: { foreground: '#aa0000' } }],
}
const palette = importVscodeTheme(vscodeTheme)
if (
  palette.type !== 'dark' ||
  palette.foregroundColor !== '#dedede' ||
  palette.backgroundColor !== '#101010' ||
  palette.gutterBackgroundColor !== '#181818' ||
  palette.gutterForegroundColor !== '#606060' ||
  palette.caretColor !== '#ffffff' ||
  palette.minimapBackgroundColor !== '#101010' ||
  palette.syntax?.bracket !== '#dedede' ||
  palette.syntax.keyword !== '#ff0000' ||
  palette.syntax.keywordDeclaration !== '#00ff00'
) {
  throw new Error('The imported palette lost surface colours or scope precedence')
}
const fromSettings = importVscodeTheme({
  bg: '#202020',
  fg: '#e0e0e0',
  settings: vscodeTheme.settings,
})
if (
  fromSettings.gutterBackgroundColor !== '#202020' ||
  fromSettings.caretColor !== '#e0e0e0' ||
  fromSettings.syntax?.keyword !== '#aa0000'
) {
  throw new Error('The imported palette lost its fallback colours')
}

const original = createPieceTableSnapshot('a😀\nb')
const edited = insertIntoPieceTable(original, 1, 'x')
if (materializePieceTableFullText(original) !== 'a😀\nb')
  throw new Error('The original snapshot changed')
if (materializePieceTableFullText(edited) !== 'ax😀\nb')
  throw new Error('The edit did not appear in the new snapshot')
if (validatePieceTreeInvariants(edited).issues.length !== 0)
  throw new Error('The edited piece tree violates its invariants')
if (!documentTextRoundTripStatus('a\r\nb').ok)
  throw new Error('A consistent CRLF document cannot round-trip')
setTextBufferDiagnosticSink(undefined)

const host = new Host({ document: 'smoke', epoch: '1', engine: new TextbufferEngine() })
const participant = new Participant({
  actor: 'probe',
  document: 'smoke',
  epoch: '1',
  engine: new TextbufferEngine(),
})
const envelope = participant.local({ offset: 0, deleteCount: 0, text: 'portable 😀' })
if (!envelope) throw new Error('The participant did not author an edit')
const acknowledgement = host.submit(envelope, envelope.id.actor)
if (acknowledgement.status !== 'accepted') throw new Error('The host did not accept the edit')
participant.receive([acknowledgement])
if (host.text() !== 'portable 😀' || participant.text() !== host.text())
  throw new Error('The edit did not converge')
if (participant.state().pending.length !== 0) throw new Error('The edit was not confirmed')

const buffer = createEditorTextBuffer('one\ntwo')
const view = createEditorBufferSession(buffer)
const target = { buffer, sourceView: null }
const originalText = buffer.getTextSnapshot()
const transaction = prepareDocumentTransaction(buffer, [{ from: 4, to: 7, text: 'three' }], 1, null)
const committed = commitPreparedDocumentTransaction(target, transaction, {
  history: { kind: 'external-barrier', groupId: 'smoke' },
})
if (committed.status !== 'committed') throw new Error('The prepared edit did not commit')
if (buffer.getTextSnapshot().readRange(0, 9) !== 'one\nthree')
  throw new Error('The buffer did not publish the prepared edit')
if (originalText.readRange(0, 7) !== 'one\ntwo') throw new Error('The old snapshot changed')
if (reverseDocumentTransaction(target, committed.receipt).status !== 'reversed')
  throw new Error('The prepared edit did not reverse')
if (view.getTextSnapshot().readRange(0, 7) !== 'one\ntwo')
  throw new Error('The view did not see the reversal')

const cancellation = createPortableAbortController()
const signal: PortableAbortSignal = cancellation.signal
const work = waitForDocumentWork(new Promise<never>(() => {}), signal)
cancellation.abort()
await work.then(
  () => {
    throw new Error('Cancelled analysis work resolved')
  },
  (error: unknown) => {
    if (!isAbortError(error)) throw error
  },
)
