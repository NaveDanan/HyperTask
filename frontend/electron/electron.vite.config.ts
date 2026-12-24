import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const shared = resolve(__dirname, 'src/shared');

/**
 * The vision worker bundles onnxruntime-web (a dev dependency, so its 145 MB package is not shipped) and loads the
 * runtime's WebAssembly and its loader from `out/main/ort`, which only these two files are copied to.
 */
const onnxRuntime = (): Plugin => ({
  name: 'hyper-onnx-runtime',
  generateBundle() {
    const dist = resolve(__dirname, 'node_modules/onnxruntime-web/dist');
    for (const name of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
      this.emitFile({ type: 'asset', fileName: `ort/${name}`, source: readFileSync(resolve(dist, name)) });
    }
  },
});

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
    plugins: [onnxRuntime()],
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
        // The Office preview ships without the optional 35 MB CJK font add-on.
        '@betteroffice/fonts-cjk': resolve(__dirname, 'src/renderer/features/hyper-file-preview/office/HyperOfficeNoCjkFonts.ts'),
      },
      // Shared protocol files under hypercloud/server import zod, which is installed only here (tsconfig
      // `paths` maps it the same way). Main and preload keep zod external, so Node resolves it from this app.
      dedupe: ['zod'],
    },
    server: { fs: { allow: [resolve(__dirname, '..')] } },
    plugins: [react(), tailwindcss()],
    // The Office preview's engines run in module workers that load their WebAssembly and fonts in chunks.
    worker: { format: 'es' },
    build: {
      rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') },
    },
  },
});
