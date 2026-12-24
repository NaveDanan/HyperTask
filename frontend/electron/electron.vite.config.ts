import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const shared = resolve(__dirname, 'src/shared');

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
    // Bundle the document parsers: loading them from hundreds of node_modules files can take 25 s when
    // on-access scanning slows each file open, and every document worker loads its parser again.
    build: { externalizeDeps: { exclude: ['exceljs', 'mammoth', 'jszip'] }, rollupOptions: {
      // unzipper loads this SDK lazily for S3 reads. The document worker reads local bytes only.
      external: ['@aws-sdk/client-s3'],
      input: {
        index: resolve(__dirname, 'src/main/index.ts'),
        HyperBotDocumentWorker: resolve(__dirname, 'src/main/HyperBotDocumentWorker.ts'),
        // App capability workers (docs/HYPER_CAPABILITIES.md); each capability fills in its own.
        HyperAppDatabaseWorker: resolve(__dirname, 'src/main/HyperAppCapabilities/HyperAppDatabaseWorker.ts'),
        HyperAppDocumentWorker: resolve(__dirname, 'src/main/HyperAppCapabilities/HyperAppDocumentWorker.ts'),
        HyperAppVisionWorker: resolve(__dirname, 'src/main/HyperAppCapabilities/HyperAppVisionWorker.ts'),
      },
    } },
  },
  preload: {
    resolve: { alias: { '@shared': shared } },
    build: { externalizeDeps: true },
  },
  renderer: {
    cacheDir: process.env.HYPER_DEV_JWT_VITE_CACHE,
    root: resolve(__dirname, 'src/renderer'),
    resolve: {
      alias: {
        '@shared': shared,
        '@': resolve(__dirname, 'src/renderer'),
        '@resources': resolve(__dirname, '../resources'),
        '@assets': resolve(__dirname, 'resources/assets'),
      },
      // Shared protocol files under hypercloud/server import zod, which is installed only here (tsconfig
      // `paths` maps it the same way). Main and preload keep zod external, so Node resolves it from this app.
      dedupe: ['zod'],
    },
    server: { fs: { allow: [resolve(__dirname, '..')] } },
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') },
    },
  },
});
