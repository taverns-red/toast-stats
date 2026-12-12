import { defineConfig } from 'vitest/config'

/**
 * `npm run test:audio` — generator tests that shell out to ffmpeg (#2336).
 * They are kept out of the default config because main CI and the pre-push
 * hook have no ffmpeg; videos.yml runs them after installing it.
 */
export default defineConfig({
  test: {
    // A run that collects zero tests must fail (#3541). Stated, not left to
    // the default, so no step can pass on an empty selection. Enforced by
    // scripts/lib/__tests__/vitestZeroTestsGuard.test.ts.
    passWithNoTests: false,
    environment: 'node',
    include: ['src/**/__tests__/**/*.audio.test.ts'],
  },
})
