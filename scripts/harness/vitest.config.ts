import { defineConfig } from 'vitest/config'

// The local pipeline harness (#1768, ADR-015 step 10): end-to-end mode runs
// against the gcloud shim. Its own partition, run by the path-filtered
// .github/workflows/pipeline-harness.yml job, not by `test:scripts` (the
// partition is asserted in scripts/lib/__tests__/pipelineHarness.test.ts).
// Each scenario's whole pipeline runs once in a beforeAll hook.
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
    include: ['scripts/harness/__tests__/**/*.e2e.test.ts'],
    testTimeout: 10000,
    hookTimeout: 60000,
  },
})
