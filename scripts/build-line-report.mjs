import { build } from 'vite';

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
