import { defineConfig } from 'vitest/config'

// The settings module reads window.location at import time. The unit tests run in node,
// so give it a minimal origin before anything is imported.
export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./src/test/setupLocation.ts'],
  },
})
