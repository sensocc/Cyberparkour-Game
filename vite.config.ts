import { resolve } from 'node:path';

import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

import { resolveBuildSha, resolveGitDir } from './tools/buildSha.ts';

/** Re-resolve the build label when git's checkout advances during a dev session. */
function buildShaWatchPlugin(): Plugin {
  return {
    name: 'build-sha-watch',
    configureServer(server) {
      if (process.env['BUILD_SHA'] || process.env['GITHUB_SHA']) return;
      const gitDir = resolveGitDir();
      if (!gitDir) return;
      const head = resolve(gitDir, 'HEAD');
      const packed = resolve(gitDir, 'packed-refs');
      const refs = resolve(gitDir, 'refs');
      server.watcher.add(head);
      server.watcher.add(packed);
      server.watcher.add(refs);
      server.watcher.on('all', (_event, file) => {
        const path = resolve(file);
        if (path === head || path === packed || path.startsWith(`${refs}/`)) void server.restart();
      });
    },
  };
}

export default defineConfig({
  // Relative base so a production build can be served from any sub-path
  // (GitHub Pages, a file:// share, an itch.io zip, ...).
  base: './',
  define: {
    __BUILD_SHA__: JSON.stringify(resolveBuildSha()),
  },
  plugins: [buildShaWatchPlugin()],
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
