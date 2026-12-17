import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import react from '@vitejs/plugin-react';
import autoprefixer from 'autoprefixer';
import tailwindcss from 'tailwindcss';
import loadConfig from 'tailwindcss/loadConfig';
import { defineConfig, transformWithEsbuild, type Plugin } from 'vite';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const tarotRoot = path.join(projectRoot, 'backend', 'tarot_web');
const reactRoot = path.join(tarotRoot, 'react');
const buildRoot = path.join(tarotRoot, 'dist');
const base = '/tarot/';
const domainFiles = [
  'content.js',
  'card-images.js',
  'core.js',
  'line-handoff.js',
  'analytics.js',
  'reading.js',
];

const apiUpstream = process.env.FATE_API_UPSTREAM;
const apiProxy = apiUpstream ? {
  target: apiUpstream,
  changeOrigin: true,
  configure(proxy) {
    proxy.on('proxyReq', (outgoing, request) => {
      const localOrigin = `http://${request.headers.host}`;
      // Map this preview's own origin to the upstream, preserving foreign origins for server validation.
      if (request.headers.origin === localOrigin) outgoing.setHeader('Origin', new URL(apiUpstream).origin);
      if (request.headers.referer?.startsWith(localOrigin + '/')) {
        outgoing.setHeader('Referer', new URL(request.headers.referer.slice(localOrigin.length), apiUpstream).href);
      }
    });
  },
} satisfies import('vite').ProxyOptions : undefined;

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
    },
    transformIndexHtml(_, { bundle, chunk }) {
      const domain = bundle?.['tarot-domain.js'];
      if (!domain || domain.type !== 'asset' || !chunk) throw new Error('Missing tarot runtime or entry');
      // Preload and execute the same bytes, even when a cache ignores query parameters.
      const digest = createHash('sha256').update(domain.source);
      const version = digest.copy().update(chunk.fileName).digest('hex').slice(0, 16);
      return [{
        tag: 'link', injectTo: 'head-prepend',
        attrs: {
          id: 'tarot-domain', rel: 'preload', as: 'script',
          href: `${base}tarot-domain.js?v=${version}`,
          integrity: `sha256-${digest.digest('base64')}`,
        },
      }];
    },
    async writeBundle({ dir = buildRoot }, bundle) {
      const assets = await assetFiles(path.join(tarotRoot, 'assets'));
      for (const asset of assets) {
        const file = path.join(dir, asset.name);
        const existing = await readFile(file).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (existing?.equals(asset.source)) continue;
        await mkdir(path.dirname(file), { recursive: true });
        // Replace changed assets atomically so an open report never reads a partial image.
        const temporary = file + '.' + randomUUID() + '.tmp';
        try {
          await writeFile(temporary, asset.source, { flag: 'wx' });
          await rename(temporary, file);
        } finally {
          await rm(temporary, { force: true });
        }
      }
      const compressible = new Set(['.html', '.js', '.css', '.json', '.svg']);
      for (const relative of [...Object.keys(bundle), ...assets.map(asset => asset.name)]) {
        if (!compressible.has(path.extname(relative))) continue;
        const file = path.join(dir, relative);
        const source = await readFile(file);
        if (source.length < 1024) {
          await Promise.all(['.gz', '.br'].map(extension => rm(file + extension, { force: true })));
          continue;
        }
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
  base,
  preview: { proxy: apiProxy ? { '/api': apiProxy, '/health': apiProxy, '/ready': apiProxy } : undefined },
  plugins: [react(), tarotAssets()],
  css: {
    postcss: {
      plugins: [tailwindcss({
        ...loadConfig(path.join(projectRoot, 'tailwind.config.js')),
        content: [path.posix.join(reactRoot.replaceAll(path.sep, '/'), '**/*.{html,js,jsx,ts,tsx}')],
      }), autoprefixer()],
    },
  },
  build: {
    outDir: buildRoot,
    // The local services can keep serving the previous build during a rebuild.
    emptyOutDir: false,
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
