import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

await build({
  configFile: false,
  publicDir: false,
  build: {
    outDir: 'dist-server',
    emptyOutDir: true,
    target: 'node20',
    ssr: 'integration/render-line.ts',
    rollupOptions: { external: ['node:fs'], output: { entryFileNames: 'lunamu-line.mjs', inlineDynamicImports: true } },
  },
  ssr: { noExternal: true },
});

// Loaded only by the staff PDF action. The public H5 never downloads this engine.
await build({
  configFile: false, publicDir: false, base: './',
  build: {
    outDir: 'dist', emptyOutDir: false, target: ['es2019', 'safari14'],
    rollupOptions: {
      input: 'src/pdf/exportBook.ts', preserveEntrySignatures: 'strict',
      output: {entryFileNames: 'report-export.js', chunkFileNames: 'assets/report-[hash].js'},
    },
  },
});

// Separate entry and assets. Opening a customer report never starts the staff application.
await build({
  configFile: false, root: 'studio', publicDir: false, base: './',
  plugins: [react(), tailwindcss()],
  build: { outDir: '../dist/studio', emptyOutDir: true, target: ['es2019', 'safari14'] },
});

// Served only by /admin/. The analytics UI shares the authenticated admin session.
await build({
  configFile: false, publicDir: false, plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist-server', emptyOutDir: false, target: ['es2020', 'safari15'],
    rollupOptions: {
      input: 'src/admin/Monitor.tsx', preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'monitor.js', assetFileNames: 'monitor[extname]', inlineDynamicImports: true },
    },
  },
});
