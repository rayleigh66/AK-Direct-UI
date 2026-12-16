import { defineConfig } from 'vitest/config';

/**
 * Independent security test suite (task-31 / RC).
 * Kept separate from the shared unit/integration configs so the security
 * reviewer can add negative tests without touching implementers' test files.
 *
 * Run (isolated test DB required for DB-backed cases, e.g. port 55433):
 *   NODE_ENV=test TEST_DATABASE_DESTRUCTIVE=yes \
 *   TEST_DATABASE_URL=postgres://aoking_test:...@127.0.0.1:55433/aoking_direct_test \
 *   npx vitest run --config apps/api/tests/security/vitest.security.config.ts
 *
 * Cases without a safe test DB skip themselves; preflight/CSRF/413 cases run
 * without a database.
 */
export default defineConfig({
  test: {
    include: ['apps/api/tests/security/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
