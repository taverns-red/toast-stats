import { defineConfig } from 'vitest/config'
import scripts from './scripts/vitest.config'

// `npx vitest --run scripts/...` from the repo root, with no --config, gets the
// script tests' setup too (#3593). Every workspace has a config of its own.
export default defineConfig({
  ...scripts,
  test: {
    ...scripts.test,
    // Stated in every config (#3541, vitestZeroTestsGuard.test.ts).
    passWithNoTests: false,
  },
})
