import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    conditions: ['browser'],
  },
  test: {
    environment: 'happy-dom',
    // Keep solid-js/web on the same browser runtime and owner as solid-js.
    server: { deps: { inline: ['solid-js'] } },
  },
})
