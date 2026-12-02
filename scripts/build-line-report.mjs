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
