export const browserPollTimeout = 30_000
export const browserTestTimeouts = {
  testTimeout: 120_000,
  expect: { poll: { timeout: browserPollTimeout } },
}
