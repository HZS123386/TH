import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import postcss from 'postcss';
import { InitialHome as OriginalHome } from './backend/tarot_web/react/src/HomeWelcome';
import { InitialHome as CopyHome } from './backend/tarot_web_copy/react/src/HomeWelcome';
import autoprefixer from 'autoprefixer';
import tailwindcss from 'tailwindcss';
import loadConfig from 'tailwindcss/loadConfig';
import { defineConfig, transformWithEsbuild, type Plugin } from 'vite';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const tarotCopy = process.env.TAROT_WEB_COPY?.toLowerCase() === 'true';
const line = process.env.TAROT_LINE_WEB === 'true';
if (line && tarotCopy) throw new Error('Choose one Tarot entry');
const tarotRoot = path.join(projectRoot, 'backend', line ? 'tarot_web_line' : tarotCopy ? 'tarot_web_copy' : 'tarot_web');
const InitialHome = tarotCopy ? CopyHome : OriginalHome;
const reactRoot = path.join(tarotRoot, 'react');
const buildRoot = path.join(tarotRoot, 'dist');
const base = line ? '/' : '/tarot/';
const domainFiles = [
  'content.js',
  'card-images.js',
  'core.js',
  'line-handoff.js',
  'analytics.js',
  ...(line ? ['reading.js'] : []),
];
const adminFiles = ['content.js', 'core.js', 'reading.js'];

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

let homeCSS = '';
// Home-only rules already travel in the document. Shared rules stay in the app bundle.
const splitHomeCSS: postcss.Plugin = {
  postcssPlugin: 'tarot-home-css',
  OnceExit(root, { result }) {
    if (path.basename(result.opts.from || '') !== 'styles.css') return;
    homeCSS = root.toString();
    root.walkRules(rule => {
      if (rule.selectors.every(selector => selector.includes('body[data-view="home"]'))) rule.remove();
    });
  },
};

// Preserve the original cascade and breakpoints for both languages.
function homeStyles(css: string, markup: string, bodyClass: string) {
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const doc: Document = new JSDOM(`<body class="${bodyClass}" data-view="home"><div id="root">${markup}</div></body>`).window.document;
  const sheet = postcss.parse(css);
  const matches = (selector: string) => {
    const base = selector.replace(/::[\w-]+|:(?:before|after|hover|active|focus(?:-within|-visible)?|disabled|enabled)\b/g, '');
    try { return Boolean(doc.querySelector(base)); } catch { return false; }
  };
  sheet.walkRules(rule => {
    if (rule.parent?.type === 'atrule' && rule.parent.name.endsWith('keyframes')) return;
    const selectors = rule.selectors.filter(selector => {
      doc.documentElement.lang = 'th';
      if (matches(selector)) return true;
      doc.documentElement.lang = 'zh-CN';
      return matches(selector);
    });
    if (selectors.length) rule.selectors = selectors;
    else rule.remove();
  });
  sheet.walkAtRules(rule => {
    if (!rule.nodes?.length || rule.name.endsWith('keyframes')) rule.remove();
  });
  return sheet.toString();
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
        charset: line ? 'ascii' : 'utf8',
        target: 'es2020',
        legalComments: 'none',
      });
      this.emitFile({ type: 'asset', fileName: 'tarot-domain.js', source: compiled.code });
      // The admin page also loads the reporting scripts individually from /tarot/.
      for (const file of adminFiles) {
        this.emitFile({ type: 'asset', fileName: file, source: await readFile(path.join(tarotRoot, file), 'utf8') });
      }
    },
    async transformIndexHtml(html, { bundle, chunk }) {
      if (line) return html;
      const domain = bundle?.['tarot-domain.js'];
      if (!domain || domain.type !== 'asset' || !chunk) throw new Error('Missing tarot runtime or entry');
      // Preload and execute the same bytes, even when a cache ignores query parameters.
      const digest = createHash('sha256').update(domain.source);
      const version = digest.copy().update(chunk.fileName).digest('hex').slice(0, 16);
      const bodyClass = html.match(/<body class="([^"]+)"/)?.[1];
      if (!homeCSS || !bodyClass || !html.includes('<!--home-welcome-->')) {
        throw new Error('Missing tarot home assets');
      }
      const window = {} as { TAROT_CONTENT: { studioPrompts: {zh:string; th:string}[][] }; TarotCore: { initialVisitTotal: number } };
      for (const name of ['content.js', 'core.js']) {
        runInNewContext(await readFile(path.join(tarotRoot, name), 'utf8'), { window });
      }
      const portrait = 'data:image/webp;base64,' + (await readFile(path.join(tarotRoot, 'assets/mira-home-cutout.webp'))).toString('base64');
      const home = (language: 'zh' | 'th') => renderToString(createElement(InitialHome, {
        portrait, language, prompts: window.TAROT_CONTENT.studioPrompts, visitTotal: window.TarotCore.initialVisitTotal,
      }));
      const thai = home('th');
      const {code:styles} = await transformWithEsbuild(homeStyles(homeCSS, thai, bodyClass), 'home.css', {
        loader: 'css', minify: true, charset: 'utf8', legalComments: 'none',
      });
      // Minify the inline home scripts as well as the app bundle.
      for (const [tag, source] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        const {code} = await transformWithEsbuild(source, 'home.js', {
          loader: 'js', target: 'es2020', minify: true, charset: 'utf8', legalComments: 'none',
        });
        html = html.replace(tag, () => `<script>${code}</script>`);
      }
      const failed = "document.documentElement.dataset.startup='failed'";
      html = html.replace('<!--home-styles-->', () => `<style id="home-styles">${styles}</style>`)
        .replace('<!--home-welcome-->', () => `<template id="home-th">${thai}</template><template id="home-zh-CN">${home('zh')}</template>`)
        .replace('<link rel="stylesheet"', `<link rel="stylesheet" id="tarot-style" media="print" fetchpriority="high" onload="this.dataset.loaded=1" onerror="this.dataset.failed=1;${failed}"`)
        .replace('<script type="module"', `<script type="module" onerror="${failed}"`);
      if (!html.includes('id="tarot-style"') || !html.includes('<script type="module" onerror=')) {
        throw new Error('Missing tarot stylesheet or entry');
      }
      return {html, tags: [{
        tag: 'link', injectTo: 'head-prepend',
        attrs: {
          id: 'tarot-domain', rel: 'preload', as: 'script',
          href: `${base}tarot-domain.js?v=${version}`,
          integrity: `sha256-${digest.digest('base64')}`,
        },
      }]};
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
  esbuild: { charset: 'utf8' },
  css: {
    postcss: {
      plugins: [tailwindcss({
        ...loadConfig(path.join(projectRoot, 'tailwind.config.js')),
        content: [path.posix.join(reactRoot.replaceAll(path.sep, '/'), '**/*.{html,js,jsx,ts,tsx}')],
      }), autoprefixer(), ...(line ? [] : [splitHomeCSS])],
    },
  },
  build: {
    outDir: buildRoot,
    // The local services can keep serving the previous build during a rebuild.
    emptyOutDir: false,
    target: 'es2020',
    minify: 'esbuild',
    sourcemap: false,
    cssCodeSplit: !line,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/tarot-app-[hash].js',
        chunkFileNames: 'assets/tarot-report-[hash].js',
        assetFileNames: asset => asset.name?.endsWith('.css')
          ? (asset.name === 'reportStyles.css' ? 'assets/tarot-report-[hash][extname]' : 'assets/tarot-app-[hash][extname]')
          : 'assets/[name]-[hash][extname]',
      },
    },
  },
});
