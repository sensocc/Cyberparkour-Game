import { execFileSync } from 'node:child_process';

import { defineConfig } from 'vitest/config';

/** Full 40-character git commit sha for this build (env override, then git HEAD). */
function resolveBuildSha(): string {
  for (const key of ['BUILD_SHA', 'GITHUB_SHA']) {
    const value = process.env[key];
    if (value && /^[0-9a-f]{40}$/i.test(value.trim())) return value.trim().toLowerCase();
  }
  try {
    const value = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    if (/^[0-9a-f]{40}$/i.test(value)) return value.toLowerCase();
  } catch {
    // Not a git checkout (for example a tarball build): use a deterministic placeholder.
  }
  return '0'.repeat(40);
}

export default defineConfig({
  define: {
    __BUILD_SHA__: JSON.stringify(resolveBuildSha()),
  },
  // Relative base so a production build can be served from any sub-path
  // (GitHub Pages, a file:// share, an itch.io zip, ...).
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        // three.js is five sixths of the bundle and changes only when it is upgraded, so it gets
        // its own chunk: a change to the game then invalidates forty kilobytes of cache rather
        // than the whole download.
        manualChunks: (id: string) => (id.includes('/node_modules/three/') ? 'three' : undefined),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: false,
    open: false,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // **The city is not a unit test.** Building it is sixteen thousand props and as many
    // colliders, and several suites build it more than once - the merge, the broadphase
    // equivalence, the frame budget, the generator's own invariants. On a fast machine that
    // is a second or two each; on a slower CI runner it is more than Vitest's five-second
    // default, which is a default for a unit test and not for this.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    setupFiles: ['tests/setup.ts'],
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      // `tools/` ships the texture generator, which is real (and tested) code.
      include: ['src/**/*.ts', 'tools/**/*.ts'],
      exclude: ['src/main.ts', 'src/**/index.ts'],
    },
  },
});
