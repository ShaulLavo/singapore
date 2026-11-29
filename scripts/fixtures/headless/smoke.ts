import {
  createPieceTableSnapshot,
  insertIntoPieceTable,
  materializePieceTableFullText,
} from '@singapore-editor/textbuffer'
import { validatePieceTreeInvariants } from '@singapore-editor/textbuffer/debug'
import { setTextBufferDiagnosticSink } from '@singapore-editor/textbuffer/diagnostics'
import { documentTextRoundTripStatus } from '@singapore-editor/textbuffer/internal/lineEndings'
import { Host, Participant, TextbufferEngine } from '@singapore-editor/collab'

type AssertNever<T extends never> = T
export type UnexpectedAmbientGlobals = AssertNever<
  Extract<
    keyof typeof globalThis,
    'document' | 'WorkerGlobalScope' | 'RTCPeerConnection' | 'AbortSignal' | 'Bun' | 'process'
  >
>

if (Reflect.has(globalThis, 'document')) throw new Error('Run this probe without a DOM')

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
