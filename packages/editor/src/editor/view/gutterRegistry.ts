import type { EditorDisposable } from '@singapore-editor/core'
import { disposableOnce, notifyRegistrationAdded } from '../../runtime/disposables'

/** Row plugins may recreate their contributions while other lanes stay registered. */
export class GutterRegistry<Lane extends { readonly id: string }> {
  private readonly lanes: Lane[] = []
  private suspendedOrder?: Map<string, number>

  constructor(private readonly changed: () => void) {}

  snapshot(): readonly Lane[] {
    return this.suspendedOrder ? [] : this.lanes.slice()
  }

  suspend(): void {
    this.suspendedOrder = new Map(this.lanes.map((lane, index) => [lane.id, index]))
    if (this.lanes.length) this.changed()
  }

  resume(): void {
    const order = this.suspendedOrder
    if (!order) return
    this.suspendedOrder = undefined
    const rank = (lane: Lane) => order.get(lane.id) ?? order.size
    this.lanes.sort((left, right) => rank(left) - rank(right))
    if (this.lanes.length) this.changed()
  }

  register(lane: Lane): EditorDisposable {
    if (this.lanes.some((existing) => existing.id === lane.id)) {
      throw new Error(`Editor gutter contribution already registered: ${lane.id}`)
    }
    this.lanes.push(lane)
    const registration = disposableOnce(() => this.remove(lane))
    if (!this.suspendedOrder) notifyRegistrationAdded(registration, this.changed)
    return registration
  }

  private remove(lane: Lane) {
    const index = this.lanes.indexOf(lane)
    if (index === -1) return
    this.lanes.splice(index, 1)
    if (!this.suspendedOrder) this.changed()
  }

  clear() {
    this.lanes.length = 0
    this.suspendedOrder = undefined
  }
}
