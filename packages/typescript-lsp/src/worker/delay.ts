/** Worker-side wait. An input event can win the race with the command's clock. */
export function delay(milliseconds: number, onInput?: (wake: () => void) => void): Promise<void> {
  return new Promise((resolve) => {
    // @justification A worker diagnostic or WASI clock waits off the main thread. Input disarms the clock on early wake.
    const timer = setTimeout(resolve, milliseconds)
    onInput?.(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}
