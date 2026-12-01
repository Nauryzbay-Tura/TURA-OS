import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    env: { STORAGE_DIR: '/tmp/tura-test-storage', LOGIN_RATE_LIMIT: '1000', DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost/tura_test?host=/tmp' },
    fileParallelism: false, testTimeout: 30000, hookTimeout: 60000,
  },
});
