import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Argon2 with 19 MiB is deliberately slow; several hashes in one test exceed the default.
    testTimeout: 30_000,
  },
});
