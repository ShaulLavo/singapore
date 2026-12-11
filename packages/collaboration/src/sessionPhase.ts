/** Session lifecycle phases. `Session.status` reports the current one. */
export const SessionPhase = {
  waiting: 'waiting',
  collecting: 'collecting',
  activating: 'activating',
  stable: 'stable',
  handoff: 'handoff',
  left: 'left',
} as const
export type SessionPhase = (typeof SessionPhase)[keyof typeof SessionPhase]
