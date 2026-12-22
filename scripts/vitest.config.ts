import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // A run that collects zero tests must fail (#3541). Stated, not left to
    // the default, so no step can pass on an empty selection. Enforced by
    // scripts/lib/__tests__/vitestZeroTestsGuard.test.ts.
    passWithNoTests: false,
    globals: true,
    environment: 'node',
    // No cloud sign-in in reach of a test or its child processes (#3593).
    setupFiles: ['scripts/test-setup/noCloudSignIns.ts'],
    include: [
      'scripts/lib/__tests__/**/*.test.ts',
      'scripts/manifests/__tests__/**/*.test.ts',
    ],
    testTimeout: 10000,
  },
})
