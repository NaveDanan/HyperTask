import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@': resolve(__dirname, 'src/renderer'),
      '@resources': resolve(__dirname, '../resources'),
      '@assets': resolve(__dirname, 'resources/assets'),
    },
    // Shared protocol files under hypercloud/server import zod, installed only in this app (as in electron.vite.config.ts).
    dedupe: ['zod'],
  },
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    testTimeout: 120_000,
    // The HyperTheatre runtime is generated, not committed: build it before any test imports it.
    globalSetup: ['./scripts/HyperTheatreVitestSetup.mjs'],
  },
});
