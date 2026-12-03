export const browserPollTimeout = 30_000
export const browserTestTimeout = 120_000
export const browserTestTimeouts = {
  testTimeout: browserTestTimeout,
  hookTimeout: browserTestTimeout,
  expect: { poll: { timeout: browserPollTimeout } },
}
