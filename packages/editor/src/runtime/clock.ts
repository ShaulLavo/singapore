export function nowMs(): number {
  return globalThis.performance?.now() ?? Date.now()
}
