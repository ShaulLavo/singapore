import { hostRuntime } from './hostRuntime'
export function nowMs(): number {
  return hostRuntime.performance?.now() ?? Date.now()
}
