import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { defineConfig, transformWithEsbuild, type Plugin } from 'vite';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const tarotRoot = path.join(projectRoot, 'backend', 'tarot_web');
const reactRoot = path.join(tarotRoot, 'react');
const buildRoot = path.join(tarotRoot, 'dist');
const domainFiles = [
  'content.js',
  'card-images.js',
  'core.js',
  'line-handoff.js',
  'analytics.js',
  'reading.js',
];

async function assetFiles(directory: string, prefix = ''): Promise<Array<{ name: string; source: Buffer }>> {
  const result: Array<{ name: string; source: Buffer }> = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = path.posix.join(prefix, entry.name);
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await assetFiles(absolute, relative));
    else if (entry.isFile()) result.push({ name: path.posix.join('assets', relative), source: await readFile(absolute) });
  }
  return result;
}

function tarotAssets(): Plugin {
  return {
    name: 'fate-tarot-assets',
    buildStart() {
      if (this.meta.watchMode) {
        for (const file of domainFiles) this.addWatchFile(path.join(tarotRoot, file));
        this.addWatchFile(path.join(tarotRoot, 'assets'));
      }
    },
    async generateBundle() {
      const sources = await Promise.all(domainFiles.map(file => readFile(path.join(tarotRoot, file), 'utf8')));
      const source = sources.join('\n;\n');
      const compiled = await transformWithEsbuild(source, 'tarot-domain.js', {
        minify: true,
        target: 'es2020',
        legalComments: 'none',
      });
      this.emitFile({ type: 'asset', fileName: 'tarot-domain.js', source: compiled.code });
      // The admin page also loads the reporting scripts individually from /tarot/.
      for (const file of ['content.js', 'core.js', 'reading.js']) {
        this.emitFile({ type: 'asset', fileName: file, source: sources[domainFiles.indexOf(file)] });
      }
      for (const asset of await assetFiles(path.join(tarotRoot, 'assets'))) {
        this.emitFile({ type: 'asset', fileName: asset.name, source: asset.source });
      }
    },
    async writeBundle() {
      const compressible = new Set(['.html', '.js', '.css', '.json', '.svg']);
      for (const relative of await readdir(buildRoot, { recursive: true })) {
        const file = path.join(buildRoot, relative);
        if (!compressible.has(path.extname(relative)) || !(await stat(file)).isFile()) continue;
        const source = await readFile(file);
        if (source.length < 1024) continue;
        await Promise.all([
          writeFile(`${file}.gz`, gzipSync(source, { level: 9 })),
          writeFile(`${file}.br`, brotliCompressSync(source, {
            params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
          })),
        ]);
      }
    },
  };
}

export default defineConfig({
  root: reactRoot,
  base: '/tarot/',
  plugins: [react(), tarotAssets()],
  build: {
    outDir: buildRoot,
    emptyOutDir: true,
    target: 'es2020',
    minify: 'esbuild',
    sourcemap: false,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/tarot-app-[hash].js',
        assetFileNames: asset => asset.name?.endsWith('.css')
          ? 'assets/tarot-app-[hash][extname]'
          : 'assets/[name]-[hash][extname]',
      },
    },
  },
});
